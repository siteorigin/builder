/** Part of BuilderApi's `project` namespace: review editions, previews, packages, conflicts and code. Part of `@shared/api`. */
import type { CodeIntelQuery, CodeIntelReply } from '../../code-intel';
import type {
  CodeFileChange,
  CodeFileList,
  CodeFileRead,
  CodeFileSave,
  EditorOpenResult,
  EditorTarget,
  PreviewLogLine,
  ProjectCheckRun,
  ProjectCheckTask
} from '../../code-workspace';
import type { PreparedComponentPreview } from '../../component-preview';
import type { ComponentThumb } from '../../component-thumbs';
import type { DraftCopy } from '../../draft-copies';
import type { ResponsiveCheckResult } from '../../responsive-check';
import type { ReviewDeleteResult, ReviewEditionManifest, ReviewEditionResult, ReviewSheetResult } from '../../review-edition';
import type { MissingThemeInstallResult, MissingThemeOffer } from '../outside';
import type {
  PackageAdvisoriesCheck,
  PackageChange,
  PackageChangeResult,
  PackageRegistryDetails,
  PackageReviewResult,
  PackageSearchHit,
  PackageUpdatesCheck,
  PackageUsage,
  ProjectPackages,
  RegistryResult
} from '../packages';
import type { ConflictChoice, DamagedProject, FileText, KeptDraft, LocalWorkspaceState, SavedCopy } from '../project';
import type { CodePropsTaken, SourceManifest } from '../sources';

/** `window.builder.project`: review editions, previews, packages, conflicts and code. */
export type BuilderProjectWorkspaceApi = {
  /** The project's review editions (#1133), newest first. */
  reviewEditions(): Promise<ReviewEditionManifest[]>;
  /**
   * Build the site for review and picture each page at `routes` at each of `widths` (a desktop and a phone width when
   * none are given), keeping the pictures as a new review edition in the project. Its `review:progress` events carry
   * `id` (#1413). `drafts` names, by their page IDs, the draft pages among `routes` the review shows (#1848), and
   * `draftEntries`, by their IDs, the draft collection entries among them (#2327). `round` and `note` are the round's
   * name and the note to the reviewer, kept with the edition.
   */
  captureReviewEdition(request: {
    routes: string[];
    widths?: Array<{ label: string; width: number }>;
    id?: string;
    drafts?: string[];
    draftEntries?: string[];
    round?: string;
    note?: string;
    /** The snapshot's designPuts as Capture was pressed (#5406). */
    designSeen?: number;
  }): Promise<ReviewEditionResult>;
  /** Stop the review edition being captured with `id`, if it is still being captured (#1413): nothing of it is kept, and its capture answers `stopped`. */
  stopReviewCapture(id: string): Promise<void>;
  /** Save review edition `editionId` as one HTML file that opens from disk with no SiteOrigin Studio, server or network (#1134); the chooser says where. */
  exportReviewSheet(editionId: string): Promise<ReviewSheetResult>;
  /** Delete review edition `editionId` from the project for good, if the project open is still the opening the author was asked in (`opening`, the snapshot's workspaceKey). */
  deleteReviewEdition(editionId: string, opening: string): Promise<ReviewDeleteResult>;
  /**
   * Start the preview again (Try again). With `attempt`, restart the start under way that it numbers at once (a slow
   * start's Restart, #3264), rather than after it; a click meant for a start since replaced changes nothing.
   */
  retryPreview(attempt?: number): Promise<void>;
  /**
   * Prepare an isolated preview of one component (a definition of the project, or a component of the theme's
   * catalogue) with chosen variants and sample property values, for the preview server running now. `path` is the
   * address it is shown at; release the key once nothing shows it.
   */
  prepareComponentPreview(spec: unknown): Promise<PreparedComponentPreview>;
  releaseComponentPreview(key: string): Promise<void>;
  /**
   * The thumbnail of a project component in the opening `workspaceKey`, for Insert: from the editor's cache, else
   * photographed from its isolated preview (which can take a few seconds). `have` is the key of the thumbnail shown
   * now: while it is still current, the answer leaves out the picture. `variants` chooses the option shown on each
   * axis, by axis ID: an axis left out (or set to its default) shows its default, and each look has its own picture.
   */
  componentThumb(definitionId: string, workspaceKey: string, have?: string, variants?: Record<string, string>): Promise<ComponentThumb>;
  repairDependencies(): Promise<void>;
  /** The open project's npm packages (#1480), as Project health lists them. */
  packages(): Promise<ProjectPackages>;
  /**
   * Work out a change to the npm packages of the project open as `opening` (its `workspaceKey`, #1480, #4634): add
   * or update (`{ add: 'zod@4.1.0' }`), remove (`{ remove: 'zod' }`) or update every package of the project's own to
   * the version chosen (`{ update: ['zod@4.1.0', 'svelte-check@4.3.1'] }`, #4632). npm works it out away from the project, which nothing changes; the
   * answer is the versions it would change, to show before applyPackageChange makes it. `id` names the work in
   * `packages:progress` events, and cancelPackageChange(opening, id) stops it.
   */
  reviewPackageChange(change: PackageChange, opening: string, id: string): Promise<PackageReviewResult>;
  /**
   * Make the change reviewed as `token` (#4634): its package files are written as reviewed, the website tools set up
   * for them and the code components' imports checked against them. A failed check, or a stop once the files are
   * written, puts the files as they were back. `id` names the work, as for reviewPackageChange.
   */
  applyPackageChange(opening: string, token: string, id: string): Promise<PackageChangeResult>;
  /** Put back the package files as they were before the change that answered with `undo` (#4634), and set the tools up for them. */
  rollbackPackageChange(opening: string, undo: string, id: string): Promise<PackageChangeResult>;
  /**
   * Stop the package work named `id` (#4634): before its files are written nothing changes; after, they are put back
   * as they were. With no `id`, a change waiting for review, or still being worked out, is let go.
   */
  cancelPackageChange(opening: string, id?: string): Promise<void>;
  /**
   * Let Packages ask the public npm registry about packages for the project open as `opening` (#4631), or stop it.
   * Kept in the app's own settings, never in the project. Settles with whether it is allowed now.
   */
  setPackageRegistryConsent(opening: string, allowed: boolean): Promise<{ ok: boolean; allowed: boolean; message?: string }>;
  /** Packages the public npm registry finds for `query`, for the project open as `opening`, once it is allowed (#4631). */
  searchPackages(opening: string, query: string): Promise<RegistryResult<PackageSearchHit[]>>;
  /**
   * What the public npm registry says of `name` (at `version`, else its latest), for the project open as `opening`,
   * once it is allowed (#4631).
   */
  packageDetails(opening: string, name: string, version?: string): Promise<RegistryResult<PackageRegistryDetails>>;
  /** Stop what Packages is asking the registry for the project open as `opening` (#4631): its answers are no longer wanted. */
  cancelPackageLookups(opening: string): Promise<void>;
  /**
   * Check the project open as `opening` for updates of its own packages on the public npm registry (#4632), once
   * looking packages up is allowed for it: at most 4 asked at once, within 90 seconds. A second ask while one runs
   * joins it.
   */
  checkPackageUpdates(opening: string): Promise<RegistryResult<PackageUpdatesCheck>>;
  /**
   * Check the project open as `opening` for security advisories (#4632), once its security check is allowed: only
   * the names and versions its package-lock.json resolves from the public registry are sent to npm, never `npm audit`.
   */
  checkPackageAdvisories(opening: string): Promise<RegistryResult<PackageAdvisoriesCheck>>;
  /** Let the security check run for the project open as `opening` (#4632), or stop it: kept in the app's own settings. */
  setPackageAdvisoryConsent(opening: string, allowed: boolean): Promise<{ ok: boolean; allowed: boolean; message?: string }>;
  /** Stop the checks running for the project open as `opening` (#4632): their answers are no longer wanted. */
  cancelPackageChecks(opening: string): Promise<void>;
  /**
   * Project health's responsive layout check (#5307): measure page `pageId` of the project open as `opening`, or the
   * page the preview shows for the entry with that ID (#6369), at phone, tablet and desktop widths, in hidden windows,
   * now. A second check for the project calls the first off.
   */
  checkResponsiveLayout(opening: string, pageId: string): Promise<ResponsiveCheckResult>;
  /** Call off the responsive layout check running for the project open as `opening` (#5307), its windows with it. */
  cancelResponsiveLayout(opening: string): Promise<void>;
  /**
   * Where the project open as `opening` uses the npm package `name` (#4633), found offline in its code components,
   * its own code files and package.json's scripts; or why it can't be told.
   */
  packageUsage(opening: string, name: string): Promise<{ ok: true; usage: PackageUsage } | { ok: false; message: string }>;
  readSource(definitionId: string): Promise<{ source: string; hash: string; path: string; editable: boolean }>;
  generatedSource(kind: 'component' | 'page', id: string): Promise<string>;
  restoreGenerated(path: string): Promise<void>;
  /**
   * Settle a file conflict. `convert` (a design's own file, `conflicts[].convert`) makes the edited file a code
   * component in the design's place; `merge` (a project document) writes `content`, the two versions merged difference
   * by difference (#4624). `expect` is the SHA-256 of the file's bytes as the author compared them (needed by `merge`),
   * and `opening` the snapshot's `workspaceKey` it was chosen in (needed by `merge`). `saved`: the sides settling it
   * kept under Saved copies; `changed`: refused because the file on disk is no longer the one compared.
   */
  resolveConflict(
    path: string,
    choice: ConflictChoice,
    opts?: { expect?: string; opening?: string; content?: string }
  ): Promise<{ ok: boolean; message?: string; definitionId?: string; saved?: SavedCopy['side'][]; changed?: true }>;
  /**
   * The versions of a file in conflict, to compare before choosing: SiteOrigin Studio's and the one on disk, and
   * for a conflict an AI request's rollback left (`aiRun`), the version that request tried to save.
   */
  compareConflict(path: string): Promise<{ ok: boolean; builder?: FileText; disk?: FileText; attempted?: FileText; message?: string }>;
  /**
   * A cloud drive's conflict copy (`cloudCopies[].path`) and its original, to compare before choosing (#3836): the
   * original as the project holds it, and the copy as it is on disk.
   */
  compareCloudCopy(path: string): Promise<{ ok: boolean; original?: FileText; copy?: FileText; token?: string; message?: string }>;
  /**
   * Keep the original (`original`) or the copy (`copy`, one step of History) of a cloud drive's conflict copy; either
   * way the copy then goes to the project's recovery folder, `movedTo`, and `saved` original documents it replaced went
   * to Saved copies. `expect` is the `token` of the comparison the author chose against (compareCloudCopy), and
   * `opening` the snapshot's `workspaceKey` it was chosen in.
   */
  resolveCloudCopy(
    path: string,
    choice: 'original' | 'copy',
    opts: { expect?: string; opening: string }
  ): Promise<{ ok: boolean; message?: string; movedTo?: string; saved?: number }>;
  /** What a saved copy (`SavedCopy.id`) holds. */
  readSavedCopy(id: string): Promise<{ ok: boolean; content?: FileText; message?: string }>;
  /** Take a saved copy off the list in Project health. The file itself stays in the project's recovery folder. */
  dismissSavedCopy(id: string): Promise<{ ok: boolean; message?: string }>;
  /** Put a saved copy taken off the list in this opening of the project back on it (Undo). */
  restoreSavedCopy(id: string): Promise<{ ok: boolean; message?: string }>;
  unlock(): Promise<{ ok: boolean; message?: string; damaged?: DamagedProject }>;
  /**
   * What the project `opening` names, open read-only for want of its theme (`readOnly.themeMissing`, #4993), can do
   * about it: the release the theme catalog offers to download for it, or why none; null for another project. Asked
   * again when `theme-catalog:changed` or `packs:changed` comes. `check` checks the catalog first (Check again).
   */
  missingTheme(opening: string, check?: boolean): Promise<MissingThemeOffer | null>;
  /**
   * Download the release `missingTheme` offered for the project `opening` names, then reopen the project to edit it,
   * its pin checked again. `packs:installProgress` says how far the download has got under `requestId`, and
   * `app.cancelCatalogueThemeInstall(requestId)` cancels it. With `update`, the installed release an `update` offer
   * named (#5350) is recorded in the project's theme lock as it reopens, and nothing is downloaded.
   */
  installMissingTheme(
    opening: string,
    request: { requestId: string; version: string; digest: string; update?: boolean }
  ): Promise<MissingThemeInstallResult>;
  /**
   * Turn Content mode (#2403) on (`content`) or off (`full`) for the project `opening` names (its snapshot's
   * workspaceKey): ProjectManifest.editingMode, saved outside History.
   */
  setEditingMode(opening: string, mode: 'full' | 'content'): Promise<{ ok: boolean; message?: string }>;
  /**
   * Turn on or off updating the live site when publishing posts (#3069) for the project `opening` names:
   * ProjectManifest.publishPostsLive, saved outside History.
   */
  setPublishPostsLive(opening: string, on: boolean): Promise<{ ok: boolean; message?: string }>;
  /**
   * Give the project `opening` names a name of its own (#4144), as Recent projects, the toolbar and the window title
   * show it, without renaming its site: ProjectManifest.workingCopyName, saved outside History. An empty name clears
   * it, and the project follows its site's name again.
   */
  setProjectName(opening: string, name: string): Promise<{ ok: boolean; message?: string }>;
  /**
   * `workspaceKey` is the opening of the project the state belongs to (from its snapshot); any other is dropped. The
   * startup brief is main's alone (#5341), so a save never carries it.
   */
  saveLocalState(state: Omit<LocalWorkspaceState, 'startupBrief'>, workspaceKey: string): Promise<void>;
  /**
   * Remove the startup brief (#5341) the project open in `opening` keeps for the author's first request to the
   * assistant, so it never goes with one. Whether there was one to remove: false once a request has taken it, and for
   * another opening or a read-only one.
   */
  dismissStartupBrief(opening: string): Promise<boolean>;
  /**
   * Text typed and not yet in the project, kept on this computer so a crash loses none of it (#3839): the drafts kept
   * for the project open in `opening` (its snapshot's workspaceKey), oldest first. None for another opening, a
   * read-only one, or a live session's guest.
   */
  keptDrafts(opening: string): Promise<KeptDraft[]>;
  /** Keep a draft for the project open in `opening`, replacing an older version of it: whether it was kept. */
  keepDraft(opening: string, draft: KeptDraft): Promise<boolean>;
  /** Drop a kept draft, up to version `upTo` (all when not given): a newer version kept since stays. */
  dropDraft(opening: string, id: string, upTo?: number): Promise<void>;
  /**
   * Checks a code component's source as saving it would. With `manifest`, the props the code takes are held to the
   * properties given (the editor's draft), or else those of the component `definitionId` names, and to its axes.
   */
  validateSource(
    source: string,
    manifest?: SourceManifest
  ): Promise<{
    ok: boolean;
    errors: string[];
    diagnostics: Array<{ message: string; line?: number; column?: number; severity: 'error' | 'warning' }>;
    props: CodePropsTaken | null;
  }>;
  /** Resolves once the writes queued for the project have finished: whether they all reached the disk, in the
   *  opening given (its snapshot's workspaceKey). */
  flush(opening?: string): Promise<boolean>;
  /**
   * Copies of text typed and not saved yet (#3838, @shared/draft-copies), kept for the project open in `opening` (its
   * snapshot's workspaceKey) in the app's own data folder: the set kept, read back as the editor opens the project, and a
   * token for the writes that follow. Null when `opening` is not the local project open now, or it is read-only.
   */
  draftCopies(opening: string): Promise<{ token: string; copies: DraftCopy[] } | null>;
  /** Replace the copies kept for `opening` with `copies`; false when refused (another opening, an older token or number). */
  keepDraftCopies(opening: string, token: string, seq: number, copies: DraftCopy[]): Promise<boolean>;
  /**
   * The code workspace (#1483), in Developer mode, in the opening `opening` (its snapshot's workspaceKey): the project's
   * own code files (see @shared/code-workspace), read and saved as an outside code editor would, never through the
   * project's documents, History or the AI.
   */
  codeFiles(opening: string): Promise<CodeFileList>;
  readCodeFile(opening: string, path: string): Promise<CodeFileRead>;
  /** Save over a file only while it still holds what was read (`expectedHash`, CodeFileRead.hash). */
  saveCodeFile(opening: string, path: string, text: string, expectedHash: string): Promise<CodeFileSave>;
  /** Create a code file of the project's own at `path`, never over anything there (src/hooks.server.ts and tests start with a starter). */
  createCodeFile(opening: string, path: string): Promise<CodeFileChange>;
  /** Move a file to `to`, never over anything there, only while it still holds what was read (`expectedHash`). */
  renameCodeFile(opening: string, from: string, to: string, expectedHash: string): Promise<CodeFileChange>;
  /** Move a file to the system's Trash, only while it still holds what was read (`expectedHash`). */
  deleteCodeFile(opening: string, path: string, expectedHash: string): Promise<CodeFileChange>;
  /** Hand a file, a code component's file or the project's folder to the code editor chosen in Settings. */
  openInEditor(opening: string, target: EditorTarget): Promise<EditorOpenResult>;
  /**
   * Start a check of the project: compile its Svelte files, or run its own `npm test`. Its progress comes as
   * `project-check:update` events; a check of the same kind already running is given back rather than started again.
   */
  runCheck(opening: string, task: ProjectCheckTask): Promise<{ ok: true; run: ProjectCheckRun } | { ok: false; message: string }>;
  /** Stop a check still running. */
  stopCheck(opening: string, runId: string): Promise<void>;
  /** The checks of this opening, as they last stood, newest first: what a workspace opened again shows. */
  checks(opening: string): Promise<ProjectCheckRun[]>;
  /** What the preview's server logged after line `since` (PreviewLogLine.seq; 0 for all it keeps), secrets masked. */
  previewLog(opening: string, since: number): Promise<PreviewLogLine[]>;
  /**
   * Ask code intelligence (#4627, @shared/code-intel) about one of the project's own JavaScript or TypeScript files, in
   * Developer mode: completions, hover, signature help or diagnostics, from a TypeScript language service the app runs
   * in a process of its own. Never rejects: a question it cannot answer in time is answered `unavailable`.
   */
  codeIntel(opening: string, query: CodeIntelQuery): Promise<CodeIntelReply>;
};

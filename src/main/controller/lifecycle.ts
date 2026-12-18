/**
 * The open project, from its attaching to its close, moved out of the Controller (#3716). Each step is ordered against
 * the others: an open waits for the close before it, and a close takes down the preview, the watches and the project's
 * helpers in a fixed order before its lock goes. What is kept for each opening is here too: its key, its workspace
 * state, the text typed and not yet saved, and the settings of the project itself.
 *
 * The work around it is in coordinators of its own (#5714), each held to the opening it began in:
 * - making a project: creation.ts;
 * - opening one: opening.ts, with chosen-project.ts, unpacking.ts (ZIP files and cloud drives) and damaged.ts;
 * - conflicts, saved copies and duplicates: conflicts.ts and duplication.ts;
 * - its preview: preview-runtime.ts, early-previews.ts, preview-stage.ts, page-previews.ts and page-pictures.ts;
 * - its website tools and packages: website-tools.ts, package-changes.ts and package-lookups.ts.
 */
import { pruneChatScreenshots } from '../chat-screenshots';
import { pinScreenshotIds } from '@shared/comment-pins';
import { readStartupBrief, type StartupBrief } from '@shared/startup-brief';
import { clearSampleReviews } from '../project/held-sample-reviews';
import type { LocalWorkspaceState, SavedAltReview, RuntimeState, SourceSyncStatus } from '@shared/api';
import type { ProjectManifest } from '@shared/types';
import { sameDocument } from '../project/session-shared';
import { lockPins } from '../packs/kept-releases';
import type { ExportHistory } from '../export-history';
import type { ProjectSession, AiTurnCommitted } from '../project/session';
import { MANIFEST_FILE } from '../project/documents';
import { frozen } from '@shared/frozen';
import { releaseMediaWorkers } from '../project/assets';
import { stopPostReads } from '../posts-import/process';
import { stopSourceSyncs } from '../sources/process';
import { repairsOpened } from '../project/repair';
import { atomicWrite } from '../project/fsutil';
import { PUBLISHED_FILE } from '@shared/published';
import { removeConflictCopies } from '../runtime/cloud-files';
import { rememberGetStartedHidden, renameRecent, setRecentThemeReleases } from '../settings';
import { projectDisplayName } from '@shared/project-name';
import { ENV_DECLARATIONS_FILE, ENV_NAMES_FILE } from '@shared/endpoint-env';
import { perf, timed } from '../perf';
import { trace } from '../trace';
import type { KeptDraftRecord, KeptDraftStore, KeptProject } from '../kept-drafts';
import type { ControllerContext, Coordinators } from './context';
import { previewUnavailable } from './preview-runtime';
import { friendlyError } from './website-tools';
import { workspaceUnread, reviewsTaken } from './opening-shared';

export { packageInUse } from './package-changes';
export { type HostToolsOptions, templateFiles, plainSetupLine, friendlyError } from './website-tools';
export { EARLY_FORK_LIMITS } from './early-previews';
export { NOTHING_FOUND_PARTIAL, projectNotFound, readManifestSummary } from './chosen-project';
export { linkedPage } from './opening';

/** Whether two manifests differ in nothing but Project health's rules (#4553). */
function onlyHealthRulesDiffer(a: ProjectManifest, b: ProjectManifest): boolean {
  const { healthRules: _a, ...restA } = a;
  const { healthRules: _b, ...restB } = b;
  void _a;
  void _b;
  return sameDocument(restA, restB);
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

  /** Set from a switch's close until its replacement is attached. */
  handingOver = false;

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
  closings = 0;

  localDirty = false;

  private localTimer: NodeJS.Timeout | null = null;

  private localWrites: Promise<void> = Promise.resolve();

  exportPaths = new Set<string>();

  /** Text typed in the editor and not yet in the project, kept on this computer (#3839, kept-drafts.ts). */
  keptDrafts: KeptDraftStore | null = null;

  closing: Promise<void> | null = null;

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

  /**
   * Make `session` the open project, with its own workspace state installed in the same step. With `runtimeError` the
   * preview is not started: the project opens showing that error, and Try again starts it.
   */
  async attach(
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
  async startAttached(session: ProjectSession, runtimeError: RuntimeState | null = null) {
    try {
      if (runtimeError) this.context.send('runtime:status', runtimeError);
      else await this.peers.runtime.startRuntime();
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

  /** attach, up to the editor's first snapshot of the project; answers the opening it made (its `workspaceKey`). */
  async attachShown(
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
    this.peers.pictures.keptPage = null;
    // In place before the first snapshot, so the editor opens with it.
    if (runtimeError) this.peers.runtime.pendingStatus = runtimeError;
    this.localState = workspace;
    this.locatedChecks.clear();
    this.localDirty = false;
    session.keepSamples(workspace.keptSampleContent, workspace.sampleFixtures);
    if (reviewsTaken.has(session)) this.saveTakenReviews(session);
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
    if (!runtimeError && !this.peers.runtime.forked.has(session)) this.peers.snapshots.holdAdvice(session, opening);
    // Its preview is its own: one the project before left at rest is never started for it.
    this.peers.runtime.previewRest = 'none';
    this.context.onOpeningChange?.();
    // Another app took the project over and edits its folder now: stop the preview running there at once (and any
    // install into it), then start it again from a private copy.
    session.on('lock-lost', () => {
      if (this.context.session !== session) return;
      // A review read with a backup's password can't be imported into another app's project: the password goes (#3709).
      this.peers.posts.dropBackupPasswords();
      // The project's tests ran in its folder, which is another app's now.
      void this.peers.code.stopProjectChecks();
      this.peers.tools.prepareAbort?.abort();
      // A new project's tools not yet moved in never will be.
      void this.peers.tools.dropCreatedTools(session);
      // Its publication is another app's to publish now.
      this.peers.git.gitPublishRun?.abort();
      this.peers.git.cancelGitChecks();
      // A private copy's preview goes on only where there is still a project to copy.
      if (!this.peers.previewStage.stage || previewUnavailable(session)) void this.context.dev?.stop();
      void this.peers.runtime.startRuntime().catch(() => undefined);
    });
    // A save's files reach the preview as one update (#735). A preview of a private copy holds while the copy is
    // brought up to date instead (syncStage). Until the server started while the project opened is taken over or
    // stopped, what lands counts against it, as the opening's own publication does (usableEarly).
    const opened = this.peers.earlyStarts.early?.session === session ? session.previewHold : null;
    // Every save is counted until its files have landed, whichever server holds its updates, or none (the preview at
    // rest, failed or stopped, or the one holding it stopped since): a server started meanwhile waits for it rather
    // than read it part way through (startRuntimeChecked).
    session.previewHold = async () => {
      this.peers.runtime.savesLanding++;
      let done = false;
      const landed = () => {
        if (done) return;
        done = true;
        if (--this.peers.runtime.savesLanding === 0) for (const wake of this.peers.runtime.landingIdle.splice(0)) wake();
      };
      let release: ((files: string[]) => void) | null;
      try {
        if (opened && this.peers.earlyStarts.early?.session === session) release = await opened();
        else {
          const dev = this.context.session === session && !this.peers.previewStage.stage ? this.context.dev : null;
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
      if (
        this.peers.pictures.keptPage &&
        (session.revision !== this.peers.pictures.keptRevision || ev.changedDocs.length || ev.changedFiles.length)
      )
        this.peers.pictures.keptPage = null;
      // A new project's page as its starter made it is not the page once the project changes, or a file it showed does.
      if (
        this.peers.pictures.starter?.session === session &&
        (ev.changedDocs.length || ev.changedFiles.some((f: string) => this.peers.pictures.starter!.standIn.reads(f)))
      )
        this.peers.pictures.dropStarter();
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
      this.peers.previewStage.filesChangedAt = Date.now();
      // Saved: an automatic backup follows once it is due (#5514).
      if (ev.changedDocs.length || ev.changedFiles.length) this.peers.backups.changed(session);
      if (this.peers.previewStage.stage) this.peers.previewStage.syncStage(session);
      else this.peers.previewStage.notifyPreview(ev.revision);
      this.peers.snapshots.broadcast();
      // Published another way now: the target that way is read (#6991).
      this.peers.exports.deploymentMaybeChanged(session);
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
    const kept = this.peers.pictures.kept
      ? await this.peers.pictures.kept.taken(session.dir, this.peers.pictures.hashesOf(session), session.heldDocs)
      : null;
    if (this.context.session === session) {
      // Nothing changed while it was taken (a document read in meanwhile): it is the page of the revision it was taken at.
      const still = session.revision === revision && (this.changeEpochs.get(session) ?? 0) === epoch;
      this.peers.pictures.keptPage = kept && still && !runtimeError && !session.readOnly && session.heldAsOnDisk ? kept : null;
      this.peers.pictures.keptRevision = revision;
      // Its files looked at once more, now the project is open: one changed since the check (a moment ago) takes the
      // picture away again before the page has a chance to arrive.
      const shown = this.peers.pictures.keptPage;
      if (shown && this.peers.pictures.kept)
        void this.peers.pictures.kept.confirm(session.dir, shown.token, session.settleMs).then((still) => {
          if (still || this.peers.pictures.keptPage !== shown || this.context.session !== session) return;
          this.peers.pictures.keptPage = null;
          this.peers.snapshots.broadcast();
        });
    }
    this.peers.snapshots.broadcast();
    // The editor has what a repair left to tell (#6383), so the next opening doesn't tell it again.
    if (!session.readOnly) void session.whileOwner(() => repairsOpened(session.dir, true)).catch(() => undefined);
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
    await this.peers.opener.publications.get(session);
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

  /**
   * The switch to a project opened or created beside the open one: what is being typed in the open project is saved,
   * then it closes. Not ok, with the open project still open, when the author keeps editing, when its close fails, or
   * when it was closed meanwhile by something else (quitting, say), which the replacement must not undo.
   */
  async makeWay(since: number, signal?: AbortSignal, committing?: () => void): Promise<{ ok: boolean; message?: string }> {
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
    for (const ask of this.peers.packageLookups.registryAsks) ask.abort.abort();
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
    this.peers.packageLookups.cancelPackageChecks(this.workspaceKey);
    // Nor anything sent to or asked of a media host (#4643); what discovery found for this opening goes with it.
    this.peers.media.closing(this.workspaceKey);
    // The opening a picture of its page under way belongs to (#1766), until the close lets it go below.
    this.peers.pictures.keptClosing = this.workspaceKey;
    // A new project's page standing in goes at once (#3832): its picture under way is called off before the hidden
    // windows close with the project.
    this.peers.pictures.dropStarter();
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
      await this.peers.earlyStarts.dropEarly();
      await this.peers.earlyStarts.dropWarm();
    }
    const s = this.context.session;
    if (!s) {
      this.peers.pictures.keptClosing = null;
      return this.context.endExports();
    }
    this.closings++;
    // A server started while it opened and not taken over yet goes with it; one still being checked is never forked.
    if (this.peers.earlyStarts.early?.session === s) void this.peers.earlyStarts.dropEarly(s).catch(() => undefined);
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
    if (this.peers.pictures.kept?.busy) await this.peers.pictures.kept.flush(s.dir);
    // From here preview work still under way finds the project gone and starts nothing; an install into the folder is
    // cancelled. Close waits for that work (a copy being made, a removal) before letting the lock go.
    if (this.context.session === s) this.context.session = null;
    // No backup is made of it from here, and one being made is called off (its copy of the files is already done).
    this.peers.backups.detach(s);
    this.peers.assets.autoAlt?.detach(s);
    if (this.peers.hosting.formerOffer?.s === s) this.peers.hosting.formerOffer = null;
    // Its notes go with it: a change to them still being made ends as it would, but tells nobody (noteChange).
    if (this.peers.notes.notesStore?.session === s) this.peers.notes.notesStore = null;
    // From here the project is gone, whatever fails while it is put away, so the editor is always told: a project
    // opened next must never be shown over what is left of this one.
    try {
      // The exported websites' previews belong to the project that exported them. A close that failed before this
      // point leaves the project open, and its previews with it.
      this.context.endExports();
      this.peers.tools.prepareAbort?.abort();
      // A new project's tools not yet taken by its preview stop with it, and are waited for below.
      const toolsDropped = this.peers.tools.dropCreatedTools(s);
      // Nothing the project kept running waits out its idle time at Welcome: the media workers end once the work
      // already asked of them is done, the thumbnails' hidden window closes (before the preview server it shows
      // stops), and the thumbnails kept in memory go. Each starts again when the next project needs it.
      releaseMediaWorkers();
      this.context.thumbs.forget();
      this.context.turnCaptures.forget();
      this.context.onSessionClosed?.();
      // The editor lets go of the preview before its server stops, so a page still loading there never finds it gone.
      this.context.send('runtime:status', { state: 'idle' });
      await this.peers.runtime.stopPreview();
      await this.peers.runtime.runtimeQueue;
      await toolsDropped;
      await this.peers.runtime.stopPreview();
      // Closed before its start took over the server started while it opened (Close Project during attach).
      await this.peers.earlyStarts.dropEarly(s);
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
      this.peers.pictures.keptPage = null;
      this.peers.pictures.keptClosing = null;
      this.peers.pictures.kept?.stop(s.dir);
      this.peers.pictures.dropStarter();
      // A preview at rest went with the project.
      this.peers.runtime.previewRest = 'none';
      this.peers.snapshots.shared = null;
      // The editor's copy is let go of before the editor is told, so a send that fails cannot keep it.
      this.peers.snapshots.forgetEditorCopy();
      this.context.send('project:closed');
    }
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

  /**
   * Save the workspace holding the sample content the project's sender kept (#6374), then remove the file it came in.
   * The file stays for the next opening until the workspace is surely on disk: in a project open read-only, when the
   * workspace's own file could not be read, or when the write fails.
   */
  private saveTakenReviews(s: ProjectSession) {
    if (s.readOnly || workspaceUnread.has(s)) return;
    this.localWrites = this.localWrites
      .then(async () => {
        if (!(await s.stillOwner()) || this.context.session !== s) return;
        // The lock is read again just before each: another app may take the project over meanwhile.
        const owned = () => s.stillOwner();
        const saved = await atomicWrite(s.local('workspace.json'), JSON.stringify(this.localState), { beforeReplace: owned });
        if (saved && (await owned())) await clearSampleReviews(s.dir);
      })
      .catch(() => undefined);
  }

  /** The open project in the opening `key`, while it is not closing; otherwise why not. */
  openedAs(key: string): ProjectSession | null {
    const s = this.context.session;
    return s && key && this.workspaceKey === key && !this.closing ? s : null;
  }
}

/**
 * What the editor and a live session's guests are shown of the open project, moved out of the Controller (#3716): the
 * snapshot and the change feed the editor is sent, the copy of the project guests are given, and the edits they make.
 */
import { shownSyncStatus } from '../sources/sync-status';
import type { BackupStatus } from '@shared/backup';
import type { WebContents } from 'electron';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ProjectSnapshot } from '@shared/api';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import type { AdviceValidation, Diagnostic } from '@pipeline/validate';
import { ProjectFeed, type ProjectChange } from '@shared/project-feed';
import { ProjectSession } from '../project/session';
import { missingFileDiagnostics } from '../project/asset-files';
import { LIVE_BATCH_LABEL_MAX, type LiveEditBatch } from '@shared/live/capabilities';
import { MAX_MESSAGE_LENGTH } from '@shared/live/limits';
import { COPY_EDITOR_ENTRY_FIELDS, COPY_EDITOR_PAGE_FIELDS } from '@shared/live/copy-editor';
import { normalizeDisplayName, RPC_ERROR_CODES, type RpcError } from '@shared/live/messages';
import {
  liveSnapshot,
  scrubHostPaths,
  type LiveApplyResult,
  type LiveProjectSnapshot,
  type LiveSnapshotSource
} from '@shared/live/snapshot';
import { guestEditProblem, guestStepProblem, reroutedForm } from '@engine/guest-edits';
import { frozen } from '@shared/frozen';
import { narrower, type GuestRole } from '@shared/live/limits';
import { NO_LIVE_HISTORY, type LiveHistoryOffer, type LiveHistoryState } from '@shared/live/messages';
import type { LiveHistoryStep } from '@shared/live/capabilities';
import { guestStepLabel, type GuestHistoryOffer } from '../project/session-guest-history';
import type { GuestAccess, HistoryEntry } from '../project/session-types';
import { copyEditableProps, copyEditorBatchProblem } from '@engine/copy-editor';
import { shippedForGuests } from '@engine/shipped-copy';
import type { LiveGuestEdit } from '../live/host';
import { perf } from '../perf';
import { packsGeneration } from '@catalogue/index';
import { outsideExportDay } from '../export-day';
import { todayDate } from '@shared/dates';
import { nextScheduledTime, scheduleClock } from '@shared/generation-day';
import type { ControllerContext, Coordinators } from './context';
import { VersionMatch } from './version-match';

/**
 * Project health's missing-file entries, the same list while the state, the missing files and the theme packs loaded
 * are the same (the first two are replaced whenever they change, never changed in place; what counts as a use of a
 * font can change with the packs), so the editor's feed turns them into text once (#4291).
 * Weakly by session, so they go with the project. A hand-edited project may not follow the shapes they are worked out
 * from.
 */
const missingShown = new WeakMap<ProjectSession, { state: ProjectState; missing: object; packs: number; list: Diagnostic[] }>();
function safeMissingDiagnostics(s: ProjectSession) {
  const shown = missingShown.get(s);
  const packs = packsGeneration();
  if (shown && shown.state === s.state && shown.missing === s.missingAssets && shown.packs === packs) return shown.list;
  let list: Diagnostic[];
  try {
    // The uses the snapshot shows, worked out once per state.
    list = missingFileDiagnostics(s.state, s.missingAssets, () => s.assetUsages());
  } catch {
    list = [];
  }
  missingShown.set(s, { state: s.state, missing: s.missingAssets, packs, list });
  return list;
}

/**
 * One operation's result as a live-session guest is given it: the IDs of what it made (`nodeId`, `pageId`,
 * `definitionIds`…), which the guest's next edit can name, and nothing else the engine reports.
 */
function sharedIds(result: Record<string, unknown>): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(result ?? {})) {
    if (!/^[a-z][A-Za-z]*Ids?$/.test(key)) continue;
    if (typeof value === 'string') out[key] = value;
    else if (Array.isArray(value) && value.every((v) => typeof v === 'string')) out[key] = value as string[];
  }
  return out;
}

/** Asset usage counts; a project open read-only may hold shapes that cannot be counted. */
function safeUsages(s: ProjectSession): Record<string, number> {
  try {
    return s.assetUsages();
  } catch (e) {
    if (s.readOnly) return {};
    throw e;
  }
}

/** `list` with each of its items frozen through and through (the list itself is left as it is). */
function frozenItems<T>(list: T[]): T[] {
  for (const item of list) frozen(item);
  return list;
}

/** No advice: what the editor is shown of a state's before any state of its opening has had its advice worked out. */
const NO_ADVICE: AdviceValidation = [[], []];

/**
 * A state whose advice the editor waits for (#4292), in the opening and under the theme packs it was asked for in, and
 * the turn that works it out (null once that turn has come). The sample content kept is not part of it: every snapshot
 * leaves out what is kept as it is when it is made, whatever advice it shows.
 */
interface AdviceWait {
  session: ProjectSession;
  opening: string;
  state: ProjectState;
  packs: number;
  /** The day it was asked for on (#4227): another lists entries by date otherwise. */
  day: string;
  turn: NodeJS.Immediate | null;
}

/**
 * The longest an opening's advice waits for its preview's server to be forked (#4397): a start that waits on something
 * else first (a new project's website tools being set up) has Project health's advice worked out without it.
 */
export const OPENING_ADVICE_HOLD_MS = 3000;

/** An opening whose advice waits for its preview's fork (holdAdvice), and whether the editor was sent anything meanwhile. */
interface AdviceHold {
  session: ProjectSession;
  opening: string;
  timer: NodeJS.Timeout;
  wanted: boolean;
}

const matching = (ids: string[] | undefined): Pick<ProjectSnapshot, 'matchingVersions'> => (ids ? { matchingVersions: ids } : {});

/** The longest a timer waits at once (#5504): one further off is armed again when it fires. */
const SCHEDULE_WAIT_MAX_MS = 24 * 60 * 60 * 1000;

/** The open project as the editor and a live session's guests see it. */
export class SnapshotFeed {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
    this.versionMatch = new VersionMatch(
      () => this.context.session,
      (s) => this.context.changeEpochs.get(s) ?? 0,
      () => {
        if (this.context.session) this.broadcast();
      }
    );
  }

  /** Which saved versions the site matches as it is now (#4216), worked out a moment after it last changed. */
  readonly versionMatch: VersionMatch;

  /** Files of the open project may have changed outside its documents: which versions it matches is worked out again. */
  filesChanged() {
    this.versionMatch.filesChanged();
  }

  /** The snapshot guests were last given, and what it was made from (guestSnapshot): a copy of the whole project, let
   *  go as soon as the live session ends and when the project closes (#1039). */
  shared: (LiveSnapshotSource & { kept: object; packs: number; day: string; snapshot: LiveProjectSnapshot }) | null = null;

  /**
   * Each open project's documents as of its last change that finished, with that change's revision. A save installs
   * its documents before its files have all landed and its revision moves on, so guests are given these instead:
   * never the documents of one revision under the number of the one before (#766). Keyed weakly by the session, so an
   * entry goes with its project once it is closed, and never keeps it (#1039).
   */
  settled = new WeakMap<ProjectSession, { state: ProjectState; revision: number }>();

  /** The editor is sent each change against the copy it was sent before (#967), while it is the same page's. */
  private feed = new ProjectFeed();

  private feedTo: WebContents | null = null;

  /**
   * The advice the editor was last shown worked out for its state, by session, with its opening: it stands in for that
   * of a state not worked out yet (healthOf). Weakly, so it goes with its project and never keeps it.
   */
  private advised = new WeakMap<ProjectSession, { opening: string; advice: AdviceValidation }>();

  /** The state whose advice the editor is to be sent once it is worked out (healthOf), if any. */
  private adviceWait: AdviceWait | null = null;

  /** The opening whose advice waits for its preview's server to be forked (holdAdvice), if any. */
  private adviceHold: AdviceHold | null = null;

  /**
   * The open project as it is now. Whole, its Project health worked out, unless `feed` (what the editor is sent): then
   * the advice is sent once it is worked out, on a later turn, so an edit never waits for it (healthOf).
   */
  snapshot(feed = false): ProjectSnapshot | null {
    const s = this.context.session;
    // Close keeps the session while it finishes writing, but has already ended the opening. A background check
    // finishing now must not send the editor a project with an empty workspace key. A failed close restores the
    // key before broadcasting again.
    if (!s || (feed && !this.peers.lifecycle.workspaceKey)) return null;
    const timing = perf.span('controller.snapshot', { revision: s.revision });
    const starter = this.peers.pictures.starter;
    const matchingIds = this.versionMatch.ids(s);
    const snap: ProjectSnapshot = {
      dir: s.dir,
      state: s.state,
      revision: s.revision,
      history: s.shownHistory(),
      versions: s.versionsInfo(),
      // The reminder to save a version (#4621) reads which versions the site matches: until that is known, it stands.
      unversioned: s.unversionedWork(matchingIds),
      // Missing image files are for the author, not the AI: it cannot bring them back, and its checks compare messages.
      // Each frozen, so the editor's feed turns one into text once, while the checks that found it keep it (#4291).
      diagnostics: frozenItems([...this.healthOf(s, feed), ...safeMissingDiagnostics(s), ...s.refusedSourceDiagnostics()]),
      runtime: this.peers.runtime.runtimeStatus(),
      recoveryNotes: s.openNotes.length ? [...s.recoveryNotes, ...s.openNotes] : s.recoveryNotes,
      aiBusy: this.context.aiBusy(),
      aiRunId: this.context.aiRunId(),
      canvasBranch: s.canvasBranch(),
      assetUsage: frozen(safeUsages(s)),
      missingAssets: s.missingAssets,
      // A file deleted outside the app is said so on its row from the start, not only once it is compared.
      conflicts: s.shownConflicts.map((c) => (!existsSync(join(s.dir, c.path)) ? { ...c, diskMissing: true } : c)),
      savedCopies: s.savedCopies,
      repairFolders: s.repairFolders,
      cloudCopies: s.cloudCopies,
      keptPageModules: s.keptPageModules,
      readOnly: s.readOnly,
      themeUpdates: s.readOnly ? undefined : frozen(s.themeUpdates()),
      localState: this.peers.lifecycle.localState,
      workspaceKey: this.peers.lifecycle.workspaceKey ?? '',
      // How the preview shows the shop (#6474): said only for visitors' view, the default being samples.
      ...(this.peers.previewStage.shopView === 'visitors' ? { shopView: 'visitors' as const } : {}),
      recentExports: this.peers.exports.recentExports,
      ...(this.peers.exports.websiteBaseline ? { unexported: frozen(this.peers.exports.unexported(s)) } : {}),
      ...(this.peers.exports.websiteBaseline ? { exportedForms: this.peers.exports.websiteBaseline.forms } : {}),
      ...(this.peers.exports.recentExports.length ? { outdatedExports: this.peers.exports.outdatedExports(s) } : {}),
      ...(this.peers.exports.websiteBaseline?.holding ? { heldExport: true as const } : {}),
      // Another app may be publishing a project open read-only, so nothing is said of its live site.
      ...this.peers.exports.shownPublishStatus(s),
      sourceSyncStatus: shownSyncStatus(this.peers.sources.sourceSyncStatus),
      performance: this.peers.exports.performanceStatus(),
      saveFailure: s.saveFailure,
      // Whether the project has a copy off this computer, and its automatic backups (#5514): this computer's alone.
      ...withBackup(this.peers.backups.status(s)),
      ...(this.peers.pictures.keptPage ? { keptPage: this.peers.pictures.keptPage } : {}),
      ...(starter?.session === s && starter.standIn.active
        ? { starterPage: { pageId: starter.standIn.pageId, route: starter.standIn.route } }
        : {}),
      // Whose design the site holds (#5406): the editor names a forked branch's, wherever it is published or exported.
      ...(s.designOwner ? { designOwner: s.designOwner } : {}),
      ...(s.designUnknown ? { designUnknown: true as const } : {}),
      designPuts: s.designPuts,
      // Last: it comes and goes a moment after an edit (#4216), and the editor's copy adds a field it gets later at its
      // end, so both hold the fields in one order.
      ...matching(matchingIds)
    };
    timing();
    return snap;
  }

  /**
   * Project health's problems in the open project (ProjectSession.diagnostics). For the editor (`feed`), an edit that
   * changes what every page is checked against (the site styles, the components, the collections, a page's title)
   * leaves the advice to work out across the whole site (#4292): its checks of this state are sent at once, with the
   * advice the editor was last shown, and the advice is worked out on the next turn and sent then. An edit of one
   * page's content has its advice at once, as only that page is checked again. The advice is only ever Project
   * health's: what a save gate checks is worked out as the edit is made. A project open read-only, or one closing, is
   * checked whole, as it is shown.
   */
  private healthOf(s: ProjectSession, feed: boolean): Diagnostic[] {
    const opening = this.peers.lifecycle.workspaceKey;
    if (!feed) return s.diagnostics();
    // An opening's first snapshots, while its preview's server is still to be forked (#4397): the save gate's checks,
    // and the advice once the fork is made, so the whole site's advice never holds up the editor or the preview.
    const hold = this.adviceHold;
    if (opening && hold && hold.session === s && hold.opening === opening) {
      hold.wanted = true;
      const shown = this.advised.get(s);
      return s.diagnosticsWith(shown?.opening === opening ? shown.advice : NO_ADVICE);
    }
    // Shown whole now: no advice is waited for.
    if (!opening || s.readOnly) {
      this.forgetAdvice();
      return s.diagnostics();
    }
    // A state whose advice its turn could not work out waits for the next change, never tried again on each send.
    const wait = this.adviceWait;
    const failed =
      !!wait && !wait.turn && wait.session === s && wait.state === s.state && wait.packs === packsGeneration() && wait.day === todayDate();
    let ready: AdviceValidation | undefined;
    try {
      if (!failed) ready = s.adviceReady();
    } catch {
      /* worked out again, and said, on the next turn (settleAdvice): the edit is made, and its snapshot is sent */
    }
    if (ready) {
      this.forgetAdvice();
      this.advised.set(s, { opening, advice: ready });
      return s.diagnostics();
    }
    this.awaitAdvice(s, opening);
    const shown = this.advised.get(s);
    return s.diagnosticsWith(shown?.opening === opening ? shown.advice : NO_ADVICE);
  }

  /**
   * Work out the advice of `s`'s state on the next turn and send the editor the project then. One turn for the newest
   * state the editor is waiting for, however many edits were sent before it came; never twice for the same state (one
   * whose advice could not be worked out waits for the next change).
   */
  private awaitAdvice(s: ProjectSession, opening: string) {
    const wait = this.adviceWait;
    const [state, packs, day] = [s.state, packsGeneration(), todayDate()];
    if (wait && wait.session === s && wait.opening === opening && wait.state === state && wait.packs === packs && wait.day === day) return;
    this.adviceWait = { session: s, opening, state, packs, day, turn: wait?.turn ?? setImmediate(() => this.settleAdvice()) };
  }

  /**
   * The advice the editor waits for, worked out (under the theme packs loaded now) and sent, while its state is still
   * the open project's in the same opening. One a later change replaced waits for that change's snapshot.
   */
  private settleAdvice() {
    const wait = this.adviceWait;
    if (!wait) return;
    wait.turn = null;
    if (this.context.session !== wait.session || this.peers.lifecycle.workspaceKey !== wait.opening || wait.session.state !== wait.state) {
      this.adviceWait = null;
      return;
    }
    try {
      wait.session.documentDiagnostics(wait.state);
    } catch (e) {
      // Kept as waited for, so the same state is not tried again: the next change is.
      console.warn(`Project health's advice could not be worked out: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    this.adviceWait = null;
    try {
      this.sendSnapshot();
    } catch (e) {
      // The editor asks for the whole project again (resyncEditor) when the next change does not fit its copy.
      console.warn(`Project health's advice could not be sent: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Stop waiting for advice: nobody holds the editor's copy it was for. */
  private forgetAdvice() {
    if (this.adviceWait?.turn) clearImmediate(this.adviceWait.turn);
    this.adviceWait = null;
  }

  /**
   * Hold `opening`'s Project health advice until its preview's server has been forked (releaseAdvice), or for
   * OPENING_ADVICE_HOLD_MS at most (#4397): the editor is sent the save gate's checks meanwhile. Working the whole site's
   * advice out holds the main process, and the server's start waits on reads the main process answers.
   */
  holdAdvice(session: ProjectSession, opening: string) {
    this.dropHold();
    const timer = setTimeout(() => this.releaseAdvice(session), OPENING_ADVICE_HOLD_MS);
    timer.unref?.();
    this.adviceHold = { session, opening, timer, wanted: false };
  }

  /**
   * `session`'s preview has been forked, or its start has given up: the advice its opening held is worked out on a later
   * turn (awaitAdvice) and sent, if the editor was sent anything meanwhile and the opening is still the open one.
   */
  releaseAdvice(session: ProjectSession) {
    const hold = this.adviceHold;
    if (!hold || hold.session !== session) return;
    this.dropHold();
    if (hold.wanted && this.context.session === session && this.peers.lifecycle.workspaceKey === hold.opening)
      this.awaitAdvice(session, hold.opening);
  }

  private dropHold() {
    if (this.adviceHold) clearTimeout(this.adviceHold.timer);
    this.adviceHold = null;
  }

  broadcast() {
    // What the editor is told of the project follows today, whatever export's work sent it (#4227).
    outsideExportDay(() => {
      this.sendSnapshot();
      this.context.live.editorChanged();
    });
  }

  /**
   * Send the editor the project as it is now, as a change from the copy it was sent before (shared/project-feed.ts):
   * whole to another window than the one last sent to, and after `forgetEditorCopy`.
   */
  sendSnapshot(): boolean {
    return outsideExportDay(() => this.sendSnapshotNow());
  }

  private sendSnapshotNow(): boolean {
    const snap = this.snapshot(true);
    if (!snap) return false;
    if (this.context.session) this.followSchedule(this.context.session);
    const w = this.context.getWindow();
    const to = w && !w.isDestroyed() ? w.webContents : null;
    if (this.feedTo !== to) {
      this.feed.reset();
      this.feedTo = to;
    }
    const change = this.feed.next(snap);
    try {
      this.context.send('project:changed', change);
    } catch (e) {
      // Never sent: the next one is whole, not a change from a copy the editor never had.
      this.feed.reset();
      throw e;
    }
    return true;
  }

  /** The editor's copy of the project is gone (its window closed, the project closed): the next one sent is whole. */
  forgetEditorCopy() {
    this.feed.reset();
    this.feedTo = null;
    // A late version match would send another snapshot and start Project health again with nobody to read it.
    this.versionMatch.forget();
    this.forgetAdvice();
    this.dropHold();
    this.dropSchedule();
  }

  /** The timer for the next scheduled entry's time while the project sits open (followSchedule), and that time. */
  private scheduleWait: { session: ProjectSession; at: number; timer: NodeJS.Timeout } | null = null;

  /**
   * Follow the time the next of `s`'s scheduled entries goes on the website (#5504), as the editor is sent the project:
   * once it comes, the working files are made again (the preview shows the entry, in its lists and feeds) and the editor
   * is sent the project, whose publish status and due notice then count it, with nothing edited meanwhile.
   */
  private followSchedule(s: ProjectSession) {
    const now = Date.now();
    // Its time come before its timer ran (this snapshot sent first, worked out as of before it): followed now, once.
    const expired = this.scheduleWait?.session === s && this.scheduleWait.at <= now;
    if (expired) {
      this.dropSchedule();
      this.catchUp(s, true);
    }
    // Or files made just before a time that has come since, whatever the timer waits for: made again, a change it
    // makes sent itself.
    else if (s.filesAt !== undefined && scheduleClock(s.state, s.filesAt) !== scheduleClock(s.state, now)) this.catchUp(s, false);
    const at = nextScheduledTime(s.state, now);
    if (this.scheduleWait?.session === s && this.scheduleWait.at === at) return;
    this.dropSchedule();
    if (at === undefined) return;
    const timer = setTimeout(
      () => {
        this.scheduleWait = null;
        if (this.context.session !== s) return;
        // Armed for at most a day at once: one further off waits again.
        if (Date.now() < at) return this.followSchedule(s);
        this.catchUp(s, true);
      },
      Math.min(Math.max(at - now, 0) + 1, SCHEDULE_WAIT_MAX_MS)
    );
    timer.unref?.();
    this.scheduleWait = { session: s, at, timer };
  }

  /** The session whose files are being made again for a time come (catchUp), so it is asked once at a time. */
  private catchingUp: ProjectSession | null = null;

  /**
   * Make `s`'s working files again for a scheduled time come (#5504), once at a time. `tell`: then send the editor the
   * project, whose publish status counts the entry, even when no file changed or none could be written (a change that
   * is written is sent itself). Only a timer's own time asks that, so a session that can't write never loops.
   */
  private catchUp(s: ProjectSession, tell: boolean) {
    if (this.catchingUp === s && !tell) return;
    this.catchingUp = s;
    void s
      .followToday()
      .catch(() => false)
      .then(() => {
        if (this.catchingUp === s) this.catchingUp = null;
        if (tell && this.context.session === s) this.broadcast();
      });
  }

  private dropSchedule() {
    if (this.scheduleWait) clearTimeout(this.scheduleWait.timer);
    this.scheduleWait = null;
  }

  /**
   * The editor holds a copy a change does not fit (it missed one): send it the whole project on project:changed. False
   * when there is none to send (no project is open).
   */
  resyncEditor(): boolean {
    this.feed.reset();
    return this.sendSnapshot();
  }

  /**
   * The project as it is now, whole, for an editor page that has just loaded: the changes sent from here on are made
   * against it. Null when no project is open.
   */
  editorFeed(): ProjectChange | null {
    const snap = this.snapshot(true);
    const w = this.context.getWindow();
    this.feed.reset();
    this.feedTo = w && !w.isDestroyed() ? w.webContents : null;
    return snap ? this.feed.next(snap) : null;
  }

  /**
   * The project as a live session's guests are given it, in the opening `opening` (shared/live/snapshot.ts): its
   * documents, with nothing of this computer in them, and whether it can be edited now. The same object while none of
   * that has changed, so guests are sent each change once.
   */
  guestSnapshot(opening: string): LiveProjectSnapshot | null {
    // Worked out for today, whatever export's work asked for it (#4227).
    return outsideExportDay(() => this.guestSnapshotNow(opening));
  }

  private guestSnapshotNow(opening: string): LiveProjectSnapshot | null {
    const s = this.context.session;
    if (!s || !this.peers.lifecycle.workspaceKey || opening !== this.peers.lifecycle.workspaceKey) return null;
    const settled = this.settled.get(s) ?? { state: s.state, revision: s.revision };
    const source = {
      state: settled.state,
      revision: settled.revision,
      readOnly: !!s.readOnly,
      aiBusy: this.context.aiBusy(),
      runtime: this.peers.runtime.runtimeStatus().state
    };
    // Sample content the author keeps as it is leaves the guests' Project health too, at the same revision.
    const kept = s.samplesKept;
    // What is worked out from the documents and the themes: the themes loaded again (#3781) change it at the same revision,
    // as another day does an index listing entries by date (#4227).
    const packs = packsGeneration();
    const day = todayDate();
    const last = this.shared;
    if (
      last &&
      last.packs === packs &&
      last.day === day &&
      last.state === source.state &&
      last.revision === source.revision &&
      last.readOnly === source.readOnly &&
      last.aiBusy === source.aiBusy &&
      last.runtime === source.runtime &&
      last.kept === kept
    )
      return last.snapshot;
    const same = !!last && last.state === source.state && last.packs === packs && last.day === day;
    // What a copy editor may change is worked out from the same documents the guests are sent, once for each.
    const copyEditable = same ? last.copyEditable : copyEditableProps(source.state);
    // Which of them are as the app bundles them, code and all: guests are sent no code to tell (#2184). With the exact
    // release each comes from, so a guest's app without it can be offered it (#4995).
    const vouched = same ? { hashes: last.shipped, releases: last.releases } : shippedForGuests(source.state);
    const { hashes: shipped, releases } = vouched;
    // Project health of the documents the guests are sent (#1797), which may be a revision behind this session's own.
    const diagnostics = same && last.kept === kept ? last.diagnostics : s.documentDiagnostics(source.state);
    const snapshot = liveSnapshot({ ...source, copyEditable, shipped, releases, diagnostics } satisfies LiveSnapshotSource, [
      s.dir,
      homedir()
    ]);
    this.shared = { ...source, copyEditable, shipped, releases, diagnostics, kept, packs, day, snapshot };
    return snapshot;
  }

  /**
   * A page's title as guests are given it in the opening `opening`: from the documents guestSnapshot sends, with this
   * computer's paths taken out, or '' when that page or that project is not open. Read from the documents alone, never
   * the whole project made over for guests (#4296).
   */
  guestPageTitle(opening: string, pageId: string): string {
    const s = this.context.session;
    if (!s || !this.peers.lifecycle.workspaceKey || opening !== this.peers.lifecycle.workspaceKey) return '';
    const pages = (this.settled.get(s)?.state ?? s.state).pages;
    const title = pages && Object.hasOwn(pages, pageId) ? pages[pageId]?.title : undefined;
    return typeof title === 'string' ? scrubHostPaths(title, [s.dir, homedir()]) : '';
  }

  /**
   * Make a live-session collaborator's edit (#765), already checked against what collaborators may do
   * (shared/live/capabilities.ts), in the opening `opening`: through the same pipeline as the editor's own edits, in
   * turn with them, as a History step of its own that names the guest. Never code, whatever Settings allow. Refused, as
   * local edits are, while the AI is making changes or the project is read-only; and refused whole if, by the time it
   * would be saved, the guest's access has changed or it would change where a contact form sends its messages. A copy
   * editor's edit is held, as it would be saved, to what a copy editor may change (engine/copy-editor.ts).
   */
  async applyGuest(opening: string, guest: LiveGuestEdit, batch: LiveEditBatch): Promise<LiveApplyResult> {
    const session = this.context.session;
    const refuse = (code: RpcError['code'], message: string, recoverable: boolean): LiveApplyResult => ({
      ok: false,
      error: { code, message, recoverable }
    });
    const gone = () => this.context.session !== session || this.peers.lifecycle.workspaceKey !== opening || !!this.peers.lifecycle.closing;
    if (!session || gone()) return refuse('UNAVAILABLE', 'The host’s project is not open.', true);
    if (session.readOnly) return refuse('READ_ONLY', 'The host’s project is open read-only, so it can’t be changed now.', false);
    if (this.context.aiBusy()) return refuse('BUSY', 'The host’s AI is making changes. Try again once it has finished.', true);
    // Whatever a guest is told, in the engine's words or the host's, names nothing of this computer.
    const shared = (error: RpcError): LiveApplyResult => ({
      ok: false,
      error: { ...error, message: scrubHostPaths(error.message, [session.dir, homedir()]).slice(0, MAX_MESSAGE_LENGTH) }
    });
    let refusal: RpcError | null = null;
    // The project as the batch would leave it is the same however often the guard asks: checked once.
    let checked: { next: ProjectState; problem: { message: string; operationIndex?: number } | null } | null = null;
    const problem = (next: ProjectState) => {
      const message = guestEditProblem(session.state, next);
      if (message) return { message };
      return guest.role === 'copy-editor' ? copyEditorBatchProblem(session.state, next, batch.operations) : null;
    };
    const guard = (next: ProjectState | null) => {
      refusal =
        guest.check() ??
        (gone() ? { code: 'UNAVAILABLE', message: 'The host’s project is not open.', recoverable: true } : null) ??
        (this.context.aiBusy()
          ? { code: 'BUSY', message: 'The host’s AI is making changes. Try again once it has finished.', recoverable: true }
          : null);
      if (!refusal && next) {
        if (checked?.next !== next) checked = { next, problem: problem(next) };
        if (checked.problem)
          refusal = {
            code: 'PERMISSION_DENIED',
            message: checked.problem.message,
            recoverable: false,
            ...(checked.problem.operationIndex !== undefined ? { operationIndex: checked.problem.operationIndex } : {})
          };
      }
      return refusal ? { code: 'CANCELLED' as const, message: refusal.message, recoverable: refusal.recoverable } : null;
    };
    const label = `${normalizeDisplayName(batch.label, LIVE_BATCH_LABEL_MAX) ?? 'Edit'} (${guest.displayName})`;
    const r = await session.apply(
      { operations: batch.operations, ...(batch.expectedRevision !== undefined ? { expectedRevision: batch.expectedRevision } : {}) },
      {
        label,
        source: 'user',
        guest: true,
        guestName: guest.displayName,
        ...(guest.grantId
          ? {
              guestGrant: guest.grantId,
              // A copy editor's edit itself too, for its Undo and Redo to be asked again as that edit (#4648).
              guestAccess: {
                role: guest.role,
                generation: guest.generation,
                ...(guest.role === 'copy-editor' ? { operations: batch.operations.map(editShape) } : {})
              }
            }
          : {}),
        codeAllowed: false,
        guard
      }
    );
    if (refusal) return shared(refusal);
    if (r.ok) return { ok: true, revision: r.revision, results: (r.results ?? []).map(sharedIds) };
    if (session.readOnly) return refuse('READ_ONLY', 'The host’s project is open read-only, so it can’t be changed now.', false);
    // A save of the host's that did not finish is the host's to retry, in their Project health (#3840): never the guest's.
    if (session.saveUnfinished)
      return refuse('CONFLICT', 'The host’s last save did not finish, so nothing more is saved until the host finishes it.', false);
    const error = r.error ?? { code: 'INTERNAL', message: 'The host could not make that edit.', recoverable: false };
    const code = (RPC_ERROR_CODES as readonly string[]).includes(error.code) ? (error.code as RpcError['code']) : 'INTERNAL';
    // The engine's words, never its details.
    return shared({ code, message: error.message, recoverable: error.recoverable });
  }

  /**
   * What the guest of admission `grantId`, holding `now`, would undo and redo of its own (#4648), in the opening named:
   * each with why it can't now when its access has narrowed since it made that edit (accessProblem), so its editor says
   * so at once rather than when it is pressed.
   */
  guestHistory(opening: string, grantId: string, now: { role: GuestRole; generation: number }): LiveHistoryState {
    const session = this.context.session;
    if (!session || this.peers.lifecycle.workspaceKey !== opening || this.peers.lifecycle.closing) return NO_LIVE_HISTORY;
    const offers = session.guestHistory(grantId);
    const offer = (o: GuestHistoryOffer | null, direction: 'undo' | 'redo'): LiveHistoryOffer | null => {
      if (!o) return null;
      const blocked = accessProblem(o.access, now, o.label, direction);
      return { entryId: o.entryId, label: o.label, ...(blocked ? { blocked: blocked[0].toUpperCase() + blocked.slice(1) } : {}) };
    };
    return { undo: offer(offers.undo, 'undo'), redo: offer(offers.redo, 'redo') };
  }

  /**
   * A live-session guest's own Undo or Redo (#4648) of the step it was offered, in the opening `opening`: that edit of
   * its own taken back, or put back, on its own, as a new History step that names the guest (session-guest-history.ts).
   * Refused as the guest's edits are (applyGuest): while the AI is making changes or the project is read-only, and
   * whole if, by the time it would be saved, the guest's access has changed. Refused too once the guest's access has
   * narrowed since it made that edit, and when the edit, made again over the project as it is now, would be one the
   * guest could not make.
   */
  async stepGuestHistory(
    opening: string,
    guest: LiveGuestEdit,
    direction: 'undo' | 'redo',
    step: LiveHistoryStep
  ): Promise<LiveApplyResult> {
    const session = this.context.session;
    const refuse = (code: RpcError['code'], message: string, recoverable: boolean): LiveApplyResult => ({
      ok: false,
      error: { code, message, recoverable }
    });
    const gone = () => this.context.session !== session || this.peers.lifecycle.workspaceKey !== opening || !!this.peers.lifecycle.closing;
    if (!session || gone()) return refuse('UNAVAILABLE', 'The host’s project is not open.', true);
    if (!guest.grantId) return refuse('INVALID_ARGUMENT', `Nothing of yours to ${direction}.`, true);
    if (session.readOnly) return refuse('READ_ONLY', 'The host’s project is open read-only, so it can’t be changed now.', false);
    if (this.context.aiBusy()) return refuse('BUSY', 'The host’s AI is making changes. Try again once it has finished.', true);
    const shared = (error: RpcError): LiveApplyResult => ({
      ok: false,
      error: { ...error, message: scrubHostPaths(error.message, [session.dir, homedir()]).slice(0, MAX_MESSAGE_LENGTH) }
    });
    let refusal: RpcError | null = null;
    // Asked about the step it would take, once that is known: the guest is told why in its own words.
    let denied: RpcError | null = null;
    const guard = (_next: ProjectState | null) => {
      refusal =
        guest.check() ??
        (gone() ? { code: 'UNAVAILABLE', message: 'The host’s project is not open.', recoverable: true } : null) ??
        (this.context.aiBusy()
          ? { code: 'BUSY', message: 'The host’s AI is making changes. Try again once it has finished.', recoverable: true }
          : null);
      return refusal ? { code: 'CANCELLED' as const, message: refusal.message, recoverable: refusal.recoverable } : null;
    };
    const r = await session.stepGuestHistory({
      grant: guest.grantId,
      name: guest.displayName,
      direction,
      entryId: step.entryId,
      refusal: (entry, edit, _next, then) => {
        denied = this.guestStepRefusal(guest, direction, entry, edit, then);
        return denied && { code: 'CANCELLED', message: denied.message, recoverable: false };
      },
      guard
    });
    if (refusal ?? denied) return shared((refusal ?? denied)!);
    if (r.ok) return { ok: true, revision: r.revision, results: [] };
    if (session.readOnly) return refuse('READ_ONLY', 'The host’s project is open read-only, so it can’t be changed now.', false);
    if (session.saveUnfinished)
      return refuse('CONFLICT', 'The host’s last save did not finish, so nothing more is saved until the host finishes it.', false);
    const error = r.error ?? { code: 'INTERNAL', message: 'The host could not make that change.', recoverable: false };
    const code = (RPC_ERROR_CODES as readonly string[]).includes(error.code) ? (error.code as RpcError['code']) : 'INTERNAL';
    return shared({ code, message: error.message, recoverable: error.recoverable });
  }

  /**
   * Why the guest may not take back or put back its edit `entry` now (#4648), or null: its access has narrowed since it
   * made it (made a copy editor or a viewer, even one given its role back since), or the edit, made again over the
   * project as it is now (`edit`: without it and with it), is one it could not make: what a guest may never do
   * (guestEditProblem), and for a copy editor, what it may change of the words and pictures (copyEditorBatchProblem).
   * An Undo that brings back a contact form the guest took away, once a design has changed since (`then`: the project
   * as the Undo would leave it, with its designs as they were), must send its messages as it did then (reroutedForm).
   */
  private guestStepRefusal(
    guest: LiveGuestEdit,
    direction: 'undo' | 'redo',
    entry: HistoryEntry,
    edit: { before: ProjectState; after: ProjectState },
    then: ProjectState | null
  ): RpcError | null {
    const label = guestStepLabel(entry);
    const verb = direction === 'undo' ? 'undone' : 'redone';
    const denied = (message: string): RpcError => ({ code: 'PERMISSION_DENIED', message, recoverable: false });
    // The reason as the rest of a sentence: “Nothing was undone: only the host can …”.
    const reason = (why: string) => `Nothing was ${verb}: ${why.charAt(0).toLowerCase()}${why.slice(1)}`;
    const access = accessProblem(entry.guestAccess, guest, label, direction);
    if (access) return denied(`Nothing was ${verb}: ${access}`);
    const problem = guestStepProblem(direction, edit);
    if (problem) return denied(reason(problem));
    const form = then && reroutedForm(edit.after, edit.before, then);
    if (form)
      return denied(
        reason(`the design of a contact form in “${form}” has changed since you removed it, so only the host can bring it back.`)
      );
    if (guest.role !== 'copy-editor') return null;
    const copy = copyEditorBatchProblem(edit.before, edit.after, entry.guestAccess!.operations!);
    return copy ? denied(reason(copy.message)) : null;
  }
}

/** What a copy editor's operation writes, as against what it names: the words and pictures themselves. */
const COPY_PAYLOAD: ReadonlySet<string> = new Set(['value', ...COPY_EDITOR_ENTRY_FIELDS, ...COPY_EDITOR_PAGE_FIELDS]);

/**
 * A copy editor's checked edit as History keeps it for that guest's own Undo and Redo (GuestAccess.operations): each
 * operation's kind, what it names (page, element, property, list item, table cell, entry) as it was, and which fields
 * it writes, which is what copyEditorBatchProblem asks of it again; of what it writes, only each value's kind and
 * keys, since History's documents already hold the words and pictures.
 */
function editShape(op: EditOperation): EditOperation {
  const bare = (v: unknown): unknown =>
    typeof v === 'string'
      ? ''
      : Array.isArray(v)
        ? []
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, bare(x)]))
          : v;
  return Object.fromEntries(Object.entries(op).map(([k, v]) => [k, COPY_PAYLOAD.has(k) ? bare(v) : v])) as EditOperation;
}

/**
 * Why a guest holding `now` may not undo or redo its edit `label` itself, made with `access`, or null (#4648): the
 * host has narrowed its role since (made it a copy editor or a viewer, even one given its role back since), or, for a
 * copy editor, the edit as the host checked it is not known (GuestAccess.operations).
 */
function accessProblem(
  access: GuestAccess | undefined,
  now: { role: GuestRole; generation: number },
  label: string,
  direction: 'undo' | 'redo'
): string | null {
  if (!access || access.generation !== now.generation || narrower(now.role, access.role))
    return `the host changed your access after “${label}”, so only the host can ${direction} it now.`;
  if (now.role === 'copy-editor' && !access.operations) return `only the host can ${direction} “${label}”.`;
  return null;
}

/** The snapshot's backup status, when there is one to say (a project followed by ProjectBackups). */
const withBackup = (backup: BackupStatus | undefined): { backup?: BackupStatus } => (backup ? { backup } : {});

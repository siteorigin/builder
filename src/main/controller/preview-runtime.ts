/**
 * The open project's preview server: its starts and stops, one at a time on one queue, its status, and its rest while
 * nobody can see it. Every start goes through the queue, so overlapping retries never leave a second server running,
 * and a close waits for the one under way.
 */
import type { RuntimeState } from '@shared/api';
import type { ProjectSession } from '../project/session';
import { DevServer, dependenciesReady, previewOutputReady, type RuntimeStatus } from '../runtime/manager';
import { removePreviewStage } from '../runtime/stage';
import { clearComponentPreviews } from '../runtime/component-preview';
import { workingDirectoryTooLong, unservableProject } from '../project-location';
import { isTrusted } from '../settings';
import { timed } from '../perf';
import { trace } from '../trace';
import type { ControllerContext, Coordinators } from './context';
import { TRUST_CHANGED, configHash } from './shared';
import { warmInputs, type EarlyRuntime } from './early-previews';
import type { ToolSetup } from './website-tools';

const PREVIEW_UNAVAILABLE = 'This project has no preview here.';

/** A project this app cannot generate (its theme is not here) has no preview: its kind of read-only cannot be unlocked. */
export function previewUnavailable(s: ProjectSession): boolean {
  return !!s.readOnly && !s.readOnly.canUnlock;
}

export class PreviewRuntime {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  /** The last preview status sent while no preview process runs (setting up, copying, or why it cannot start). */
  pendingStatus: RuntimeState | null = null;

  /** No editor window is open: macOS keeps the app, and the project with it, running without one (#1036). */
  private windowless = false;

  /**
   * The preview at rest because nobody can see it (settlePreview): `pending` once that is decided, until its stop has its
   * turn on the preview queue (a window back before then calls it off); `stopped` from that turn, or when a start was
   * refused for it, until a window or a guest needs it again and it starts.
   */
  previewRest: 'none' | 'pending' | 'stopped' = 'none';

  /** Starts of the preview after a rest, for whoever needs it now, not yet done. */
  private resuming = 0;

  /** The preview server stopPreview is stopping now. */
  private stoppingDev: DevServer | null = null;

  /** Saves of the open project landing their files now, and those waiting for none to be (startRuntimeChecked). */
  savesLanding = 0;

  landingIdle: Array<() => void> = [];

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
  status(s: RuntimeState) {
    this.pendingStatus = s;
    this.context.send('runtime:status', s);
    this.context.live.editorChanged();
  }

  /** The sessions a preview server has been forked for (previewForked): weakly, so each goes with its project. */
  forked = new WeakSet<ProjectSession>();

  /** A preview server has been forked for `session`: Project health's advice of its opening waits no longer (#4397). */
  previewForked(session: ProjectSession) {
    this.forked.add(session);
    this.peers.snapshots.releaseAdvice(session);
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
  enqueue(fn: () => Promise<void>): Promise<void> {
    const run = this.runtimeQueue.then(fn);
    this.runtimeQueue = run.catch(() => undefined);
    return run;
  }

  startRuntimeNow(): Promise<void> {
    const session = this.context.session;
    // A server started early for this opening that the start did not take over (a check failed, it was closed) goes.
    const start = timed(
      'controller.startRuntime',
      () => this.startRuntimeWork(),
      () => ({ state: this.context.dev?.status.state ?? 'none' })
    );
    // oxlint-disable-next-line typescript/no-misused-promises -- finally waits for the promise its callback returns
    return start().finally(() => (session ? this.peers.earlyStarts.dropEarly(session) : undefined));
  }

  private async startRuntimeWork() {
    const session = this.context.session;
    if (!session) return;
    // The server started while it opened is judged only once the opening's publication is done (usableEarly).
    if (this.peers.opener.publications.has(session)) trace('preview', "start waits for the opening's publication");
    await this.peers.opener.publications.get(session);
    if (this.context.session !== session) return void trace('preview', 'start dropped: another project is open now');
    await this.stopPreview();
    if (this.context.session !== session) return void trace('preview', 'start dropped: another project is open now');
    // Nobody can see it (a restart asked for with no window open, a takeover's copy): it starts, with every check
    // below, once a window shows the project again. At rest from now, before the wait below, so a window brought up
    // meanwhile starts it.
    if (this.previewUnseen()) {
      this.previewRest = 'stopped';
      await this.peers.earlyStarts.dropEarly(session);
      return;
    }
    // A server started while the project opened is looked at now, and stopped and waited for when it cannot be taken,
    // before the checks below: so they run, as always, with no wait between them and anything running in the folder.
    // One that can be is taken only after them (startRuntimeNow stops it if the start ends without it).
    const early = await this.peers.earlyStarts.usableEarly(session);
    trace('preview', early ? 'taking over the server started while the project opened' : 'starting a server of its own');
    if (!early) await this.peers.earlyStarts.earlyExits.get(session.dir);
    await this.startRuntimeChecked(session, early);
  }

  /** startRuntimeWork's checks and start, with the server started early for this opening to take over, if any. */
  private async startRuntimeChecked(session: ProjectSession, usable: EarlyRuntime | null) {
    // A new project's tools still being set up as its editor opened are this start's to finish, once (#3830). A start
    // that ends without them (the tools found set up, the project closed, taken over or not this app's to write) stops
    // them and removes what they left.
    const created = this.peers.tools.createdTools?.session === session ? this.peers.tools.createdTools : null;
    if (created) this.peers.tools.createdTools = null;
    // Stopped from the moment this start has them by a close or a takeover, as an install of its own is (prepareAbort).
    if (created) this.peers.tools.prepareAbort = created.abort;
    const held = { created };
    try {
      await this.startRuntimeSetUp(session, usable, held);
    } finally {
      if (held.created) await this.peers.tools.endCreatedTools(held.created);
      if (created && this.peers.tools.prepareAbort === created.abort) this.peers.tools.prepareAbort = null;
    }
  }

  /** startRuntimeChecked, with the new project's tools it may set up (`held.created`, taken from it once used). */
  private async startRuntimeSetUp(session: ProjectSession, usable: EarlyRuntime | null, held: { created: ToolSetup['createdTools'] }) {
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
    const longPath = workingDirectoryTooLong(session.dir);
    const unservableHere = session.readOnly || longPath ? null : unservableProject(session.dir);
    // Closed or taken over meanwhile: never start an install into a folder that may be someone else's.
    if (this.context.session !== session) return;
    // Found set up; tools that are not are looked at once the install below has ended, and until then are being set up.
    if (ready) this.peers.tools.toolsLooked.add(session);
    if (!ready && !(await this.peers.tools.setUpTools(session, unservableHere, undefined, held)).ok) return;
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
    // A project this app may not write to runs from a private copy. So does one too deep for Windows to start a
    // worker in: edits still land in the project's own folder and syncStage mirrors each save into the preview.
    // Decided with no wait before the fork: a takeover after this point stops the worker and queues a staged restart.
    const stage = session.readOnly || longPath ? await this.peers.previewStage.stagePreview(session) : null;
    if ((session.readOnly || longPath) && !stage) return;
    // Judged where it would run, after the tools are set up (an export copies them): a project in a folder whose path
    // the preview cannot run under is told how to move it, not offered a reinstall of tools that are fine (#1366).
    const unservable = unservableProject(stage ?? session.dir);
    if (unservable) {
      if (stage) await removePreviewStage(stage).catch(() => undefined);
      await this.peers.earlyStarts.dropEarly(session);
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
    if (usable && !stage && this.peers.earlyStarts.early !== usable) {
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
      await this.peers.earlyStarts.dropEarly(session);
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
    if (early) this.peers.earlyStarts.early = null;
    const dev: DevServer =
      early?.dev ??
      new DevServer(
        stage ?? session.dir,
        async (): Promise<boolean> => this.context.dev === dev && (!!stage || (await session.stillOwner())),
        session.dir
      );
    this.context.dev = dev;
    // A server started again for the same session shows the shop as its editor chose (setPreviewShopView).
    dev.setShopView(this.peers.previewStage.visitorShop === session ? 'visitors' : 'samples');
    // A new preview server has published nothing yet.
    this.peers.previewStage.publishedRevision = null;
    this.peers.previewStage.noticeTicket = 0;
    this.peers.previewStage.publishedTicket = 0;
    this.peers.previewStage.stage = stage;
    this.peers.previewStage.stagedRevision = -1;
    this.pendingStatus = null;
    if (stage) this.peers.previewStage.watchStageSources(session);
    const onStatus = (s: RuntimeStatus) => {
      // A preview that was stopped or replaced no longer speaks for the project, nor one being stopped while a window
      // waits for the server starting after it (it says it is idle as it goes: that window is told it is starting).
      if (this.context.dev !== dev || (dev === this.stoppingDev && this.resuming > 0)) return;
      // A server that has just come up serves the files as they are now: the project's own folder at the session's
      // revision, or the private copy at the revision it was brought to. Changes saved while none ran were published
      // to nothing, so this is the revision a page loaded from it shows (#766).
      if (s.state === 'ready' && this.context.session) {
        const serves = this.peers.previewStage.stage ? this.peers.previewStage.stagedRevision : this.context.session.revision;
        if (serves >= 0) this.peers.previewStage.publishedRevision = Math.max(this.peers.previewStage.publishedRevision ?? 0, serves);
        // Notified before it could publish anything: it serves the files as they are now.
        this.peers.previewStage.publishedTicket = this.peers.previewStage.noticeTicket;
      }
      this.peers.previewStage.publishMoved();
      this.context.send('runtime:status', s);
      this.context.live.previewChanged();
      this.peers.snapshots.broadcast();
    };
    dev.onStatus(onStatus);
    // A live session's guests reload once a change has reached the preview: its files are in Vite's hands, so what
    // they load is the new revision (the project's own folder, or the private copy once it has the change).
    dev.onPublished((revision, ticket) => {
      if (this.context.dev !== dev) return;
      this.peers.previewStage.publishedRevision = Math.max(this.peers.previewStage.publishedRevision ?? 0, revision);
      this.peers.previewStage.publishedTicket = Math.max(this.peers.previewStage.publishedTicket, ticket);
      this.peers.previewStage.publishMoved();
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
    // Anything written between the copy and the watches.
    if (stage) this.peers.previewStage.syncStage(session);
  }

  /**
   * Nobody can see or use the preview: no editor window is open, and no live session's guests are being shown it. (The
   * assistant's layout checks measure a running preview only: with it at rest, they say it is not running.) The project
   * stays open, its lock held and its folder watched.
   */
  previewUnseen(): boolean {
    return this.windowless && !this.context.live.running;
  }

  /** The last editor window closed with the project still open: its preview stops until a window shows it again. */
  windowClosed() {
    this.windowless = true;
    // A backup's password (#3709) went with the review or Import that held it.
    this.peers.posts.dropBackupPasswords();
    // Welcome went with it: a preview started for a project pointed at there stops.
    void this.peers.earlyStarts.dropWarm();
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
        await this.peers.earlyStarts.dropEarly(session);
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
  async stopPreview() {
    const dev = this.context.dev;
    const stage = this.peers.previewStage.stage;
    // Prepared for this preview server alone: a frame showing one fails to load once the server is gone anyway.
    await this.peers.pagePreviews.dropComponentPreviews();
    await this.peers.pagePreviews.dropBranchPreviews();
    for (const w of this.peers.previewStage.stageWatchers) w.close();
    this.peers.previewStage.stageWatchers = [];
    if (this.peers.previewStage.stageTimer) clearTimeout(this.peers.previewStage.stageTimer);
    this.peers.previewStage.stageTimer = null;
    this.pendingStatus = null;
    if (dev) this.stoppingDev = dev;
    await dev?.stop();
    if (this.stoppingDev === dev) this.stoppingDev = null;
    if (this.context.dev === dev) this.context.dev = null;
    if (this.peers.previewStage.stage === stage) this.peers.previewStage.stage = null;
    this.peers.previewStage.publishMoved();
    this.context.live.previewChanged();
    // One prepared while the server stopped is gone with it too.
    await this.peers.pagePreviews.dropComponentPreviews();
    // So is one prepared meanwhile. A branch preview's write under way finds its handle gone and removes what it wrote:
    // waited for, so nothing it writes lands after the project's lock goes, nor brings back a private copy removed below.
    await this.peers.pagePreviews.dropBranchPreviews();
    while (this.peers.pagePreviews.branchWrites.size) await Promise.allSettled([...this.peers.pagePreviews.branchWrites]);
    if (!stage) return;
    await this.peers.previewStage.stageSync;
    await removePreviewStage(stage).catch(() => undefined);
    if (dev) void dev.exited.then(() => removePreviewStage(stage)).catch(() => undefined);
  }
}

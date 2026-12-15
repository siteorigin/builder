/**
 * Preview servers started before their project is open: the one a recent project pointed at on Welcome is warmed with
 * (#1767), and the one started while a project's generated files are published (#960). The open that follows takes a
 * server over or lets it go, and a project's lock goes only once such a server has exited.
 */
import { existsSync, promises as fs } from 'node:fs';
import { join, relative } from 'node:path';
import { ProjectSession } from '../project/session';
import { KeptScan } from '../project/settled-scan';
import { cliChangeCutShort } from '../project-cli/transaction';
import { MANIFEST_FILE } from '../project/documents';
import { cloudFiles, madeFolderMarked } from '../runtime/cloud-files';
import { CLEAN_HASHES } from '../project/session-writes';
import { DevServer, dependenciesReady, nativeCheckStuck, previewOutputReady } from '../runtime/manager';
import { toolsLocation } from '../runtime/project-tools';
import { toolsViewCurrent } from '../runtime/tools-view';
import { clearComponentPreviews, componentPreviewsLeft } from '../runtime/component-preview';
import { earlyTakeable, warmForOpen, WARM_LIMIT_MS, WARM_WATCH_MS } from '../runtime/warm-preview';
import { canonicalDir, LOCAL_ENV } from '../../runtime/policy';
import { unservableProject } from '../project-location';
import { isTrusted, loadSettings } from '../settings';
import { trace, traced } from '../trace';
import type { ControllerContext, Coordinators } from './context';
import { configHash } from './shared';
import { INSTANCE_ID } from './opening-shared';

/**
 * What a preview server reads as it starts besides the project's files (#1767): its configuration's hash, and the
 * local environment files Vite loads then and never again (a change to one restarts the preview).
 */
export async function warmInputs(dir: string): Promise<string> {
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
export interface EarlyRuntime {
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
export interface WarmRuntime {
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

export class EarlyPreviews {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  /** The preview server started early for a project still opening, for its start to take over (see prepareRuntime). */
  early: EarlyRuntime | null = null;

  /** The checks made for that server while its project is read, before the start (see checkRuntime). */
  private checking: EarlyChecking | null = null;

  /** Early preview servers stopped and not yet exited, by folder: no other server starts there, and no lock goes, first. */
  earlyExits = new Map<string, Promise<void>>();

  /** The preview started for a recent project pointed at on Welcome, until it is opened or let go (see warm). */
  warmed: WarmRuntime | null = null;

  /** Every one of those still ending, so quitting waits until each process has exited and its lock has gone. */
  private warmEnds = new Set<Promise<void>>();

  /** Of those, the ones whose server is still stopping: a new one forks only once every one has exited. */
  private warmStops = new Set<Promise<void>>();

  /** Taken by an open of their project (takeWarm), until its preview takes the server over or they end. */
  private reserved = new Set<WarmRuntime>();

  /** Locks being taken for warm starts, by folder: an open of that folder waits for each to be taken or let go. */
  leasings = new Map<string, Promise<void>>();

  /**
   * Begin the checks a start makes that change nothing for a project still opening (#4396), once anything a crash
   * interrupted is recovered: the folder can be served, its configuration is the one trusted, its website tools are set
   * up, and what its start would have to write first. They run while the documents are read and found sound, so the
   * start that follows (prepareRuntime) waits on little before its fork. An opening that takes over the server started
   * when the project was pointed at (`warm`, #1767) has none: that server made them before it was forked.
   */
  checkRuntime(session: ProjectSession, warm?: WarmRuntime | null) {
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
  prepareRuntime(session: ProjectSession, warm?: WarmRuntime | null): (() => Promise<void>) | undefined {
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
      this.peers.runtime.previewForked(session);
      // Nobody to see it (the window closed while the project opened): it goes, and starts once a window shows the project.
      if (this.peers.runtime.previewUnseen()) void this.dropEarly(session);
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
        if (this.early !== early || this.peers.runtime.previewUnseen() || this.context.quitting)
          return void trace('preview', 'early start skipped: no window, or the project is closing');
        if (this.earlyExits.has(dir)) return void trace('preview', 'early start skipped: another server in its folder is still stopping');
        early.inputs = inputs;
        early.record = record;
        trace('preview', 'early start: forking the preview server while the project opens');
        const dev: DevServer = new DevServer(dir, async (): Promise<boolean> => this.context.dev === dev && (await session.stillOwner()));
        early.dev = dev;
        // Forked by the time start returns its promise: the publication waits no longer.
        const starting = dev.start();
        this.peers.runtime.previewForked(session);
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
  async dropEarly(session?: ProjectSession): Promise<void> {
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
  async usableEarly(session: ProjectSession): Promise<EarlyRuntime | null> {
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
      !this.peers.lifecycle.closing &&
      !this.peers.lifecycle.handingOver &&
      this.peers.opener.openAborts.size === 0 &&
      this.peers.creation.creations.size === 0 &&
      this.peers.duplication.duplicates.size === 0 &&
      !this.peers.runtime.previewUnseen()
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
  takeWarm(dirArg: string | undefined, opts: { folder?: boolean; replaces?: string }): WarmRuntime | null {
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
  endWarm(warm: WarmRuntime): Promise<void> {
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
}

/**
 * The editor window's health (#4570): what happens when its page crashes, stops responding, or fails to load.
 *
 * A failure is dealt with a turn after its own cleanup has run (the leave gate it settles may be about to close the
 * window), and only while the window is still meant to stay. The editor is then loaded again on its own, up to an
 * allowance (3 loads in 60 seconds): the project stays open in the main process, so the reloaded editor returns to it.
 * A failure past the allowance is a crash loop: nothing is loaded on its own any more, and the window shows the
 * recovery screen (recovery-page.ts) with Reload and what went wrong. Reload, or a File command, is the person asking
 * for the editor again: the allowance starts afresh.
 *
 * - A main-frame load that fails is a failure, but not Chromium's -3 (ERR_ABORTED), which is one load replacing another.
 * - A page that ends is a failure, but not a clean exit (the window closing).
 * - A page that stops responding and is still not responding after the hang threshold (30 s) is ended, and the end of
 *   it is the failure: one failure for the hang, however (and however late) its end is reported. The window says it
 *   stopped responding for a hung frame of another process too (the preview): the editor's own page is asked first.
 * - Another process of the app that ends (the GPU, a utility) is recorded and nothing more: the window is not touched.
 *
 * Every event goes to the crash log, with what was done about it. No electron import: the caller passes the window's
 * reload, kill and recovery screen, and the clock and timers, so this is tested with stand-ins.
 */

/** Chromium's net error for a load that another load replaced or the page stopped: never a failure. */
export const LOAD_ABORTED = -3;

/** How long a page may stop responding before it is ended and loaded again. */
export const HANG_MS = 30_000;
/** Loads the window makes on its own within RELOAD_WINDOW_MS before it stops and shows the recovery screen. */
export const MAX_RELOADS = 3;
export const RELOAD_WINDOW_MS = 60_000;
/** How long an ended hung page has to report its end before it is taken as ended anyway. */
export const KILL_WAIT_MS = 5_000;

export type HealthFailure =
  | { kind: 'load-failed'; code: number; description: string; url: string }
  | { kind: 'gone'; reason: string; exitCode: number }
  | { kind: 'hang'; ms: number };

export interface ChildGone {
  type: string;
  reason: string;
  exitCode: number;
  name?: string;
  serviceName?: string;
}

/** One line of the crash log: the event, what was done about it, and its details. */
export type HealthLogEntry = {
  event: 'load-failed' | 'gone' | 'unresponsive' | 'responsive' | 'hang' | 'child-gone' | 'loaded' | 'reload';
  /**
   * ignored: not a failure (an aborted load, a clean exit). logged: recorded, nothing to do. watching: a hang is timed.
   * coalesced: part of a failure already being dealt with. reload: the editor is loaded again on its own.
   * halted: past the allowance, the recovery screen shows. recovery: the recovery screen is shown again.
   * fallback: the recovery screen failed again, and the native question is asked.
   * skipped: the window is going, nothing is done. person: the person asked for the editor again. superseded: a new
   * editor page, or the person, dealt with it before its turn.
   */
  outcome:
    'ignored' | 'logged' | 'watching' | 'coalesced' | 'reload' | 'halted' | 'recovery' | 'fallback' | 'skipped' | 'person' | 'superseded';
  /** The automatic load this was, of the allowance (reload and halted). */
  attempt?: number;
  of?: number;
} & Record<string, string | number | boolean | undefined>;

export interface WindowHealthOptions {
  /** Whether the window is still meant to stay open: not destroyed or closing, and the app not quitting. */
  mayRecover: () => boolean;
  /** Load the editor again. */
  reload: () => void;
  /** End the window's page (it hung): its end is reported to `gone`. */
  kill: () => void;
  /**
   * Whether the editor's own page is what stopped responding (not a frame of another process in it). Default: it is.
   */
  confirmHang?: () => Promise<boolean>;
  /** Show the recovery screen, for the failure that stopped the automatic loads and the ones before it. */
  showRecovery: (failure: HealthFailure, recent: readonly HealthFailure[]) => void;
  /**
   * The recovery screen's own page failed twice: the last way back, a native question with Reload and Close Window
   * (renderers that cannot start at all leave no page to show anything in). Withdrawn when the editor comes back.
   */
  fallback: (failure: HealthFailure) => void;
  /** Append to the crash log. Never throws. */
  log: (entry: HealthLogEntry) => void;
  /** A monotonic clock in milliseconds. Default: performance.now. */
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  /** Run after the current turn. Default: setImmediate. */
  defer?: (fn: () => void) => void;
  hangMs?: number;
  maxReloads?: number;
  windowMs?: number;
  killWaitMs?: number;
}

/**
 * editor: the editor is loaded or loading. pending: a failure waits its turn to be dealt with. killing: a hung page is
 * being ended. recovery: the recovery screen shows, and nothing is loaded on its own. disposed: the window went.
 */
export type HealthPhase = 'editor' | 'pending' | 'killing' | 'recovery' | 'disposed';

/** A URL as the crash log keeps it: no query or fragment, which can carry a project's details. */
export function loggedUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol === 'data:') return 'data:';
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return url.split(/[?#]/)[0].slice(0, 200);
  }
}

const failureDetails = (f: HealthFailure) =>
  f.kind === 'load-failed'
    ? { code: f.code, description: f.description, url: loggedUrl(f.url) }
    : f.kind === 'gone'
      ? { reason: f.reason, exitCode: f.exitCode }
      : { ms: f.ms };

export function createWindowHealth(opts: WindowHealthOptions) {
  const now = opts.now ?? (() => performance.now());
  const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));
  const defer = opts.defer ?? ((fn: () => void) => void setImmediate(fn));
  const hangMs = opts.hangMs ?? HANG_MS;
  const maxReloads = opts.maxReloads ?? MAX_RELOADS;
  const windowMs = opts.windowMs ?? RELOAD_WINDOW_MS;
  const killWaitMs = opts.killWaitMs ?? KILL_WAIT_MS;
  const log = (entry: HealthLogEntry) => {
    try {
      opts.log(entry);
    } catch {
      // The log never stands in the way of getting the editor back.
    }
  };

  let phase: HealthPhase = 'editor';
  /** When each automatic load of the allowance was made. */
  let reloads: number[] = [];
  /** The failures the allowance was spent on, for the recovery screen. */
  let recent: HealthFailure[] = [];
  /** Counts failures, so a deferred one that something else dealt with meanwhile does nothing. */
  let failures = 0;
  /** A pending failure's turn is still to come (not skipped because the window was going). */
  let queued = false;
  let hangTimer: unknown = null;
  let killTimer: unknown = null;
  /** Counts the times a hang stopped mattering (the page responded, or a new one came), for a check still answering. */
  let hangEpoch = 0;
  /** Until when the late end of a hung page given up on is expected, and taken as part of that hang. */
  let lateKillUntil = -Infinity;
  /** The failure the recovery screen is for. */
  let halting: HealthFailure | null = null;
  /** The recovery screen is what the window shows: from its first load until an editor page commits again. */
  let screenUp = false;
  /** The person's load of the editor is under way (a second Reload does nothing meanwhile). */
  let personLoading = false;
  /** Each load of the recovery screen; the one whose failure was counted; and how many of them failed. */
  let recoveryLoads = 0;
  let recoveryLoadFailed = 0;
  let recoveryFailures = 0;

  const stopHangTimer = () => {
    if (hangTimer !== null) clearTimer(hangTimer);
    hangTimer = null;
  };
  const stopKillTimer = () => {
    if (killTimer !== null) clearTimer(killTimer);
    killTimer = null;
  };
  /** Leaving a hang whose end was not reported yet: its end, when it comes, is not a failure of its own. */
  const leaveKilling = () => {
    if (phase === 'killing') lateKillUntil = now() + windowMs;
  };
  const showRecovery = () => {
    if (!halting) return;
    recoveryLoads++;
    screenUp = true;
    opts.showRecovery(halting, recent);
  };

  /** A failure of the editor: dealt with a turn later, unless something else dealt with it first. */
  const fail = (failure: HealthFailure) => {
    const n = ++failures;
    phase = 'pending';
    queued = true;
    personLoading = false;
    stopHangTimer();
    stopKillTimer();
    defer(() => {
      if (n === failures) queued = false;
      if (phase !== 'pending' || n !== failures) {
        if (phase !== 'disposed') log({ event: failure.kind, outcome: 'superseded', ...failureDetails(failure) });
        return;
      }
      if (!opts.mayRecover()) {
        // The window is going. Left pending: a later failure or a File command can still load the editor if it stays.
        log({ event: failure.kind, outcome: 'skipped', ...failureDetails(failure) });
        return;
      }
      const at = now();
      reloads = reloads.filter((t) => at - t < windowMs);
      recent = [...recent, failure].slice(-(maxReloads + 1));
      if (reloads.length < maxReloads) {
        reloads.push(at);
        phase = 'editor';
        log({ event: failure.kind, outcome: 'reload', attempt: reloads.length, of: maxReloads, ...failureDetails(failure) });
        opts.reload();
        return;
      }
      phase = 'recovery';
      recoveryFailures = 0;
      halting = failure;
      log({ event: failure.kind, outcome: 'halted', attempt: reloads.length + 1, of: maxReloads, ...failureDetails(failure) });
      showRecovery();
    });
  };

  /** The recovery screen's own page failed: shown once more, then the native question, then left. */
  const recoveryFailed = (event: HealthLogEntry['event'], details: Record<string, string | number | undefined>) => {
    // A load that failed and the crash it failed in are one failure of that load.
    if (recoveryLoadFailed === recoveryLoads) return log({ event, outcome: 'coalesced', page: 'recovery', ...details });
    recoveryLoadFailed = recoveryLoads;
    const shown = halting;
    if (!shown || recoveryFailures >= 2 || !opts.mayRecover()) return log({ event, outcome: 'logged', page: 'recovery', ...details });
    const n = ++recoveryFailures;
    log({ event, outcome: n === 1 ? 'recovery' : 'fallback', page: 'recovery', ...details });
    defer(() => {
      if (phase !== 'recovery' || halting !== shown || !opts.mayRecover()) return;
      if (n === 1) showRecovery();
      else opts.fallback(shown);
    });
  };

  /** Whether a failure of the editor is already being dealt with. */
  const dealtWith = () => (phase === 'pending' && queued) || phase === 'killing';

  const onHangDeadline = () => {
    hangTimer = null;
    if (phase !== 'editor') return;
    if (!opts.mayRecover()) {
      // The window may be going (a close waiting on the person): watched again, in case it stays.
      log({ event: 'hang', outcome: 'skipped', ms: hangMs });
      hangTimer = setTimer(onHangDeadline, hangMs);
      return;
    }
    const epoch = hangEpoch;
    void (opts.confirmHang?.() ?? Promise.resolve(true)).then(
      (hung) => {
        if (phase !== 'editor' || epoch !== hangEpoch || hangTimer !== null) return;
        if (!hung) {
          // A frame of another process hung, not the editor: it is left, and watched again while the window says so.
          log({ event: 'hang', outcome: 'ignored', ms: hangMs, page: 'frame' });
          hangTimer = setTimer(onHangDeadline, hangMs);
          return;
        }
        phase = 'killing';
        log({ event: 'hang', outcome: 'logged', ms: hangMs });
        // Ended pages report it (`gone`); one that never does is taken as ended.
        killTimer = setTimer(() => {
          killTimer = null;
          if (phase !== 'killing') return;
          leaveKilling();
          fail({ kind: 'hang', ms: hangMs });
        }, killWaitMs);
        opts.kill();
      },
      () => undefined
    );
  };

  return {
    /**
     * A main-frame load failed. `editor`: it was the editor's page loading, not the recovery screen's. `crashed`: the
     * page crashed, which is reported (and dealt with) as its own event.
     */
    loadFailed(f: { code: number; description: string; url: string; editor: boolean; crashed?: boolean }) {
      if (phase === 'disposed') return;
      const failure: HealthFailure = { kind: 'load-failed', code: f.code, description: f.description, url: f.url };
      if (f.code === LOAD_ABORTED) {
        // A load called off (a redirect refused, or another load replacing it): a Reload can be pressed again.
        if (f.editor) personLoading = false;
        return log({ event: 'load-failed', outcome: 'ignored', ...failureDetails(failure) });
      }
      if (f.crashed) return log({ event: 'load-failed', outcome: 'coalesced', ...failureDetails(failure) });
      if (!f.editor) {
        if (phase === 'recovery') return recoveryFailed('load-failed', failureDetails(failure));
        return log({ event: 'load-failed', outcome: 'logged', ...failureDetails(failure) });
      }
      if (dealtWith() || phase === 'recovery') return log({ event: 'load-failed', outcome: 'coalesced', ...failureDetails(failure) });
      fail(failure);
    },
    /** The window's page ended. */
    gone(d: { reason: string; exitCode: number }) {
      if (phase === 'disposed') return;
      const failure: HealthFailure = { kind: 'gone', reason: d.reason, exitCode: d.exitCode };
      if (d.reason === 'clean-exit') return log({ event: 'gone', outcome: 'ignored', ...failureDetails(failure) });
      if (phase === 'killing') {
        // The end of the hung page it was asked for: the hang is the failure.
        log({ event: 'gone', outcome: 'coalesced', ...failureDetails(failure) });
        return fail({ kind: 'hang', ms: hangMs });
      }
      if (d.reason === 'killed' && now() < lateKillUntil) {
        // The late end of a hung page already given up on and loaded again.
        lateKillUntil = -Infinity;
        return log({ event: 'gone', outcome: 'coalesced', ...failureDetails(failure) });
      }
      if (phase === 'recovery') return recoveryFailed('gone', failureDetails(failure));
      if (dealtWith()) return log({ event: 'gone', outcome: 'coalesced', ...failureDetails(failure) });
      fail(failure);
    },
    /** The window's page stopped responding: timed, and ended if it has not come back by the threshold. */
    unresponsive() {
      if (phase === 'disposed') return;
      if (phase !== 'editor' || hangTimer !== null) return log({ event: 'unresponsive', outcome: 'logged' });
      log({ event: 'unresponsive', outcome: 'watching', ms: hangMs });
      hangTimer = setTimer(onHangDeadline, hangMs);
    },
    /** The window's page responds again. */
    responsive() {
      if (phase === 'disposed') return;
      const timed = hangTimer !== null;
      stopHangTimer();
      hangEpoch++;
      log({ event: 'responsive', outcome: timed ? 'ignored' : 'logged' });
    },
    /** Another process of the app ended: recorded, and the window is left as it is. */
    childGone(d: ChildGone) {
      if (phase === 'disposed') return;
      log({ event: 'child-gone', outcome: 'logged', ...d });
    },
    /** A new editor page committed (an automatic load, a person's, or the dev server's): any failure before it is over. */
    editorLoaded() {
      if (phase === 'disposed') return;
      leaveKilling();
      stopHangTimer();
      stopKillTimer();
      hangEpoch++;
      if (phase !== 'editor' || screenUp) log({ event: 'loaded', outcome: 'logged', was: phase });
      failures++;
      queued = false;
      phase = 'editor';
      halting = null;
      screenUp = false;
      personLoading = false;
    },
    /**
     * The person asked for the editor again (the recovery screen's Reload, or a File command while the editor is
     * crashed, being dealt with, or the recovery screen shows): the allowance starts afresh. Says whether it loaded the
     * editor; never while the editor is there, or while the person's last load of it is still under way.
     */
    manualReload(): boolean {
      if (phase === 'disposed' || personLoading) return false;
      if (phase === 'editor' && !screenUp) return false;
      leaveKilling();
      stopHangTimer();
      stopKillTimer();
      hangEpoch++;
      failures++;
      queued = false;
      phase = 'editor';
      reloads = [];
      recent = [];
      halting = null;
      personLoading = true;
      log({ event: 'reload', outcome: 'person' });
      opts.reload();
      return true;
    },
    /** Whether the recovery screen is what the window shows (until an editor page commits). */
    get halted() {
      return phase === 'recovery' || screenUp;
    },
    /** Whether the window has no working editor that a File command could reach: one is to be loaded. */
    get needsEditor() {
      return phase === 'pending' || phase === 'killing' || phase === 'recovery' || screenUp;
    },
    get phase() {
      return phase;
    },
    /** The window went: timers stop, and nothing more is done or logged for it. */
    dispose() {
      stopHangTimer();
      stopKillTimer();
      hangEpoch++;
      failures++;
      phase = 'disposed';
      screenUp = false;
    }
  };
}

export type WindowHealth = ReturnType<typeof createWindowHealth>;

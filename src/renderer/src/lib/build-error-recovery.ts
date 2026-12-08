/**
 * The canvas's way back from a build error (#4509): Vite's overlay over the page, or an update that failed to compile.
 * Vite mends most of them on its own once the file is fixed (its next update clears the overlay, or loads the page
 * again), but not all: an error raised before the page's modules loaded, or a fix its updates never reach, leaves the
 * overlay up. While the error stands, the canvas asks the preview whether the page can be served now, at first after a
 * second and then twice as long each time up to half a minute, and loads it again once it can. Two minutes without
 * success pause the asking until the next change is saved or the window comes back to the front. However the page
 * answers, it is loaded again at most three times a minute, so a page that is served but breaks again in the browser
 * never loads in a loop.
 *
 * Pure apart from the clock and timers it is given, so its timing is tested without a page
 * (tests/unit/build-error-recovery.test.ts).
 */

/** How long after the error the preview is first asked, and after a change saved or the window coming back. */
export const RECOVERY_FIRST_MS = 1000;
/** The longest wait between two questions. */
export const RECOVERY_MAX_MS = 30_000;
/** How long the error may stand, asked about all the while, before the asking pauses. */
export const RECOVERY_PAUSE_AFTER_MS = 2 * 60_000;
/** How long the preview has to answer: one that says nothing by then is taken as unable to serve the page yet. */
export const RECOVERY_PROBE_TIMEOUT_MS = 15_000;
/** A page loaded again takes a while to say whether it works: nothing more is asked of the preview meanwhile. */
export const RECOVERY_RELOAD_GRACE_MS = 10_000;
/** Loads made within RECOVERY_RELOAD_WINDOW_MS, at most. */
export const RECOVERY_RELOADS = 3;
export const RECOVERY_RELOAD_WINDOW_MS = 60_000;

export interface RecoveryClock {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (t: unknown) => void;
}

export interface RecoveryHooks {
  /** Whether the page can be served without its error now. False when it cannot be asked (no page, no preview). */
  probe: () => Promise<boolean>;
  /** The page can be served: load it again. */
  reload: () => void;
}

export type RecoveryState = 'idle' | 'polling' | 'paused';
/**
 * Where the page with a build error is, as far as the canvas knows: an address it named itself (the head script's, or
 * an error page's ready), the frame's (the address its page last said it was ready at), or nowhere known (an error
 * heard as a page was left for another, which may be the next page's).
 */
export type BuildErrorWhere = { address: string } | 'frame' | 'unknown';

export interface BuildErrorRecovery {
  /**
   * A build error was reported: asking starts, unless it is already under way (or paused) for an error still standing.
   * An error within a minute of a load made for the last one is that error back (the page loaded again, said it was
   * ready, then broke the same way): its asking goes on where it was, so it still pauses two minutes from its start.
   */
  start: () => void;
  /** The page works again, or another took its place: the asking ends. The loads made still count against the cap. */
  stop: () => void;
  /** A change was saved or the window came back to the front: a paused or waiting recovery asks again soon, from the start. */
  nudge: () => void;
  readonly state: RecoveryState;
}

// A clock that the computer's own clock changing never moves (the reload cap counts real time).
const browserClock: RecoveryClock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>)
};

export function createBuildErrorRecovery(hooks: RecoveryHooks, clock: RecoveryClock = browserClock): BuildErrorRecovery {
  let state: RecoveryState = 'idle';
  /** When the asking started, or last started again (a change saved, the window back): the pause counts from here. */
  let since = 0;
  /** The wait before the next question. */
  let delay = RECOVERY_FIRST_MS;
  let timer: unknown = null;
  /** Counts each start, stop and nudge: an answer to a question asked before the last of them is not acted on. */
  let run = 0;
  /** When each load was made, within the window. */
  let reloads: number[] = [];
  /** When the last load was made. */
  let lastReload = -Infinity;

  const clear = () => {
    if (timer !== null) clock.clearTimeout(timer);
    timer = null;
  };
  const schedule = (ms: number) => {
    clear();
    timer = clock.setTimeout(() => {
      timer = null;
      void ask();
    }, ms);
  };
  const begin = (fresh: boolean) => {
    state = 'polling';
    run++;
    if (fresh) {
      since = clock.now();
      delay = RECOVERY_FIRST_MS;
    }
    // Past its two minutes, an error back after a load pauses at once, at the first question.
    schedule(fresh ? RECOVERY_FIRST_MS : delay);
  };
  async function ask() {
    if (state !== 'polling') return;
    if (clock.now() - since >= RECOVERY_PAUSE_AFTER_MS) {
      state = 'paused';
      return;
    }
    const asked = run;
    const served = await new Promise<boolean>((resolve) => {
      const late = clock.setTimeout(() => resolve(false), RECOVERY_PROBE_TIMEOUT_MS);
      const settle = (v: boolean) => {
        clock.clearTimeout(late);
        resolve(v);
      };
      Promise.resolve()
        .then(() => hooks.probe())
        .then(
          (v) => settle(v === true),
          () => settle(false)
        );
    });
    if (asked !== run || state !== 'polling') return;
    // An answer that came past the two minutes pauses as one asked then would have: no load after the pause is due.
    if (clock.now() - since >= RECOVERY_PAUSE_AFTER_MS) {
      state = 'paused';
      return;
    }
    const wait = delay;
    delay = Math.min(delay * 2, RECOVERY_MAX_MS);
    if (!served) return schedule(wait);
    const now = clock.now();
    reloads = reloads.filter((t) => now - t < RECOVERY_RELOAD_WINDOW_MS);
    // As many loads as a minute allows: the next is asked about once the oldest is a minute old.
    if (reloads.length >= RECOVERY_RELOADS) return schedule(Math.max(wait, reloads[0] + RECOVERY_RELOAD_WINDOW_MS - now));
    reloads.push(now);
    lastReload = now;
    hooks.reload();
    // Still asking, in case the page loaded again never says how it went: a page that works stops this first.
    if (state === 'polling' && asked === run) schedule(Math.max(wait, RECOVERY_RELOAD_GRACE_MS));
  }
  return {
    start() {
      if (state !== 'idle') return;
      begin(clock.now() - lastReload >= RECOVERY_RELOAD_WINDOW_MS);
    },
    stop() {
      state = 'idle';
      run++;
      clear();
    },
    nudge() {
      if (state === 'idle') return;
      begin(true);
    },
    get state() {
      return state;
    }
  };
}

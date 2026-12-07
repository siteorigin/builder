/**
 * Whether the canvas's page still answers (#4510). A page whose renderer crashed (a flat grey box) or that is stuck in a
 * loop of its own script reports no load failure and sends nothing: the canvas would show it frozen for ever. While the
 * editor is in view, the canvas asks the page every few seconds whether it is there, and at once when the window comes
 * back to the front; two answers missed in a row load it again, at most twice in five minutes, after which the canvas
 * says the preview stopped responding and leaves the restart to the author.
 *
 * Pure apart from the clock and timers it is given, so its timing is tested without a page (tests/unit/preview-liveness).
 */

/** How long after an answer the page is asked again. */
export const LIVENESS_INTERVAL = 5000;
/** How long the page has to answer. */
export const LIVENESS_DEADLINE = 4000;
/** Answers missed in a row before the page is loaded again. */
export const LIVENESS_MISSES = 2;
/** Loads made for the canvas within LIVENESS_WINDOW before it stops trying and says so. */
export const LIVENESS_RELOADS = 2;
export const LIVENESS_WINDOW = 5 * 60_000;
/** What the canvas, the status bar and Project health say once it has stopped loading the page again. */
export const PREVIEW_STALLED = 'The preview stopped responding.';

export interface LivenessClock {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (t: unknown) => void;
}

export interface LivenessHooks {
  /** Asks the page to answer `seq`. False when it cannot be asked (no page to ask): nothing is counted then. */
  ping: (seq: number) => boolean;
  /** Two answers missed in a row, within the cap: load the page again. */
  reload: () => void;
  /** Two answers missed in a row with the cap spent: say the preview stopped responding. */
  giveUp: () => void;
}

export interface LivenessSupervisor {
  /** Starts asking (the page is ready and the editor in view). Asking again restarts nothing that is running. */
  start: () => void;
  /** Stops asking, forgetting any question on its way and the answers missed (the page left, or the editor is hidden). */
  stop: () => void;
  /** Asks now, if no question is on its way (the window came back to the front). */
  check: () => void;
  /** The page answered `seq`. */
  answered: (seq: number) => void;
  /** The last load counted was never made (the canvas held off): it no longer counts against the cap. */
  refund: () => void;
  readonly running: boolean;
}

const browserClock: LivenessClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>)
};

export function createLivenessSupervisor(hooks: LivenessHooks, clock: LivenessClock = browserClock): LivenessSupervisor {
  let running = false;
  let seq = 0;
  /** The last question asked before this run started: an answer to it or one before is another page's. */
  let runFrom = 0;
  /** The question on its way: its number, when it was asked, and its deadline's timer. */
  let asked: { seq: number; at: number; timer: unknown } | null = null;
  let next: unknown = null;
  let misses = 0;
  /** When each load this supervisor asked for was made, within the window. */
  let reloads: number[] = [];

  const clearNext = () => {
    if (next !== null) clock.clearTimeout(next);
    next = null;
  };
  const clearAsked = () => {
    if (asked) clock.clearTimeout(asked.timer);
    asked = null;
  };
  const schedule = (ms: number) => {
    clearNext();
    next = clock.setTimeout(() => {
      next = null;
      ask();
    }, ms);
  };
  function ask() {
    if (!running || asked) return;
    clearNext();
    const n = ++seq;
    if (!hooks.ping(n)) return schedule(LIVENESS_INTERVAL);
    const at = clock.now();
    asked = { seq: n, at, timer: clock.setTimeout(() => missed(n, at), LIVENESS_DEADLINE) };
  }
  function missed(n: number, at: number) {
    if (!running || asked?.seq !== n) return;
    asked = null;
    // The deadline came far later than it was set for: the editor itself was held up (the computer slept, a long task
    // here), and an answer may be waiting behind it. That is no miss of the page's: ask again.
    if (clock.now() - at > LIVENESS_DEADLINE * 2) return ask();
    misses++;
    if (misses < LIVENESS_MISSES) return ask();
    misses = 0;
    const now = clock.now();
    reloads = reloads.filter((t) => now - t < LIVENESS_WINDOW);
    // Either way nothing more is asked of this page: a page loaded again is asked once it says it is ready.
    running = false;
    clearNext();
    if (reloads.length < LIVENESS_RELOADS) {
      reloads.push(now);
      hooks.reload();
    } else hooks.giveUp();
  }
  return {
    start() {
      if (running) return;
      running = true;
      runFrom = seq;
      misses = 0;
      schedule(LIVENESS_INTERVAL);
    },
    stop() {
      running = false;
      misses = 0;
      clearNext();
      clearAsked();
    },
    check() {
      if (running && !asked) ask();
    },
    answered(n) {
      if (!running || n <= runFrom || n > seq) return;
      // A late answer to a question already counted missed still shows the page is there: the misses start again, and
      // the question on its way keeps its deadline.
      misses = 0;
      if (asked?.seq !== n) return;
      clearAsked();
      schedule(LIVENESS_INTERVAL);
    },
    refund() {
      reloads.pop();
    },
    get running() {
      return running;
    }
  };
}

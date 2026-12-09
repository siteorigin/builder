/**
 * Openings and installs of themes, kept apart (#4987). A project being opened or made checks its theme pin against the
 * registered themes, then generates its files from them, and only once it is the open project does the guard against
 * replacing a theme in use see it. An install or a removal landing in between would leave it generating from another
 * release than the one its pin was checked against. So an opening holds the themes from just before its pin is checked
 * until it is attached, a change to them waits for the openings under way, and an opening waits for a change under way.
 *
 * No Electron import: the controller holds the themes, the main process changes them, and a test drives both.
 */
export interface ThemeHolds {
  /** Hold the registered themes as they are until the release returned is called (once: later calls do nothing). */
  hold(): Promise<() => void>;
  /**
   * Run `change` once no opening holds the themes, keeping new openings waiting until it has ended. Aborting `signal`
   * while it waits rejects with the signal's reason, and lets the openings waiting behind it go on.
   */
  change<T>(change: () => Promise<T>, signal?: AbortSignal): Promise<T>;
  /** How many openings hold the themes now. */
  readonly held: number;
}

/** `wait`, or the signal's reason once it is aborted, whichever comes first. */
function untilAborted(wait: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return wait;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<void>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    void wait.then(() => (signal.removeEventListener('abort', stop), resolve()));
  });
}

export function createThemeHolds(): ThemeHolds {
  let held = 0;
  let drained: Array<() => void> = [];
  /** The change under way, until it ends. */
  let changing: Promise<void> | null = null;
  return {
    get held() {
      return held;
    },
    async hold() {
      while (changing) await changing;
      held++;
      let holding = true;
      return () => {
        if (!holding) return;
        holding = false;
        if (--held === 0) {
          const wake = drained;
          drained = [];
          for (const w of wake) w();
        }
      };
    },
    async change(change, signal) {
      // One change at a time, and none while another waits for openings to end.
      while (changing) await untilAborted(changing, signal);
      signal?.throwIfAborted();
      let done!: () => void;
      changing = new Promise<void>((resolve) => (done = resolve));
      try {
        while (held > 0) await untilAborted(new Promise<void>((resolve) => drained.push(resolve)), signal);
        return await change();
      } finally {
        changing = null;
        done();
      }
    }
  };
}

/** The app's own: what openings and creations in the controller hold, and installs and removals change. */
export const themeHolds: ThemeHolds = createThemeHolds();

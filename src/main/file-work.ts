/**
 * How a list of files is worked on, file by file, off or on the main process: a few at once on the task threads, the
 * answers in the order of the list (a website handed to a host, hosting/publish.ts, #4285; a Git publication,
 * publication.ts, #4288); and one at a time on the main process when the threads would not take a file, so a few large
 * ones never sit in memory together.
 */
import { addAbortListener } from 'node:events';

/**
 * `work` for each of `items`, at most `window` at once, its results in the order of `items`. The first to fail in that
 * order fails the whole, as one at a time would have: those after it are called off. `signal` cancels it, rejecting
 * with `cancelled()`.
 */
export async function eachInOrder<T, R>(
  items: readonly T[],
  signal: AbortSignal | undefined,
  work: (item: T, signal: AbortSignal) => Promise<R>,
  opts: { window: number; cancelled: () => Error }
): Promise<R[]> {
  if (signal?.aborted) throw opts.cancelled();
  const out: R[] = [];
  const stop = new AbortController();
  // A cancel is heard at once, whatever work is still to answer.
  let cancelled: Promise<never> | null = null;
  let listening: Disposable | null = null;
  if (signal) {
    cancelled = new Promise<never>((_, reject) => {
      listening = addAbortListener(signal, () => {
        stop.abort(signal.reason);
        reject(opts.cancelled());
      });
    });
    cancelled.catch(() => undefined);
  }
  const running: (Promise<R> | undefined)[] = [];
  let next = 0;
  try {
    for (let i = 0; i < items.length; i++) {
      for (; next < items.length && next < i + opts.window; next++) {
        const p = work(items[next], stop.signal);
        // Heard in its turn: a failure after one still running waits for it.
        p.catch(() => undefined);
        running[next] = p;
      }
      out.push(await (cancelled ? Promise.race([running[i]!, cancelled]) : running[i]!));
      running[i] = undefined;
      if (signal?.aborted) throw opts.cancelled();
    }
    return out;
  } catch (e) {
    throw signal?.aborted ? opts.cancelled() : e;
  } finally {
    stop.abort();
    (listening as Disposable | null)?.[Symbol.dispose]();
  }
}

/** Work done on the main process one piece at a time: `work` runs once those before it have ended or been called off. */
export type MainLane = <R>(signal: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<R>) => Promise<R>;

/**
 * A lane for a file's work done on the main process: where there are no task threads (a test), or when they would not
 * take it (too much for their memory, or a thread that failed). One file at a time, whatever asks, so a few large files
 * never sit in memory together. `work` does not run at all when `signal` was aborted by the time its turn came. Each
 * kind of work has a lane of its own, so one never waits on another's read.
 */
export function createMainLane(): MainLane {
  let lane: Promise<unknown> = Promise.resolve();
  return <R>(signal: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<R>): Promise<R> => {
    const s = signal ?? new AbortController().signal;
    const run = async () => {
      if (s.aborted) throw s.reason;
      return work(s);
    };
    const before = lane;
    const done = before.then(run, run);
    // The next file waits for those before it, then for this one to end or be called off: a read that hangs never holds
    // up a later publish, and a file called off while it waits never lets the next past one still being read.
    lane = before.then(
      () =>
        new Promise<void>((free) => {
          if (s.aborted) return free();
          const listening = addAbortListener(s, () => free());
          const end = () => {
            listening[Symbol.dispose]();
            free();
          };
          done.then(end, end);
        })
    );
    return done;
  };
}

/**
 * `work` for each of `items`, at most `window` at once, started in the order of `items`, its answers in that order.
 * Unlike eachInOrder, neither a failure nor a cancel settles it while work it started is still going: each may be
 * writing a file (a website's cleaned photos, export.ts, #4284), and nothing may still be writing once it has. A failure
 * starts nothing more, and the first in the order of `items` fails the whole once the rest have ended. `signal` starts
 * nothing more either, and the answers given so far are returned, undefined for those never started or answered.
 */
export async function eachSettled<T, R>(
  items: readonly T[],
  window: number,
  work: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal
): Promise<Array<R | undefined>> {
  const out: Array<R | undefined> = Array.from({ length: items.length }, () => undefined);
  let next = 0;
  const failed: { first: { index: number; error: unknown } | null } = { first: null };
  const fail = (index: number, error: unknown) => {
    if (!failed.first || index < failed.first.index) failed.first = { index, error };
  };
  const lane = async () => {
    while (next < items.length && !failed.first && !signal?.aborted) {
      const i = next++;
      try {
        out[i] = await work(items[i], i);
      } catch (error) {
        fail(i, error);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(window, items.length)) }, lane));
  if (failed.first) throw failed.first.error;
  return out;
}

/** Bytes taken from an allowance (createAllowance). */
export interface Grant {
  /**
   * Charge `bytes` more to it at once, past the budget if need be, since they are already held (work whose answer
   * outgrew it): nothing else is given bytes until the allowance is back within its budget.
   */
  grow(bytes: number): void;
  /** Give back everything it holds; once, however often it is called. */
  release(): void;
}

/**
 * Memory the main process gives work in turn: `take(bytes)` waits until `bytes` fit beside what is held, or until
 * nothing is held, so a piece larger than the whole runs alone rather than never. First come, first served: a large
 * piece is never passed over by smaller ones after it. A piece whose `signal` is aborted while it waits leaves the line,
 * with null.
 */
export function createAllowance(budget: number): { take(bytes: number, signal?: AbortSignal): Promise<Grant | null>; held(): number } {
  let held = 0;
  const waiting: Array<{ bytes: number; grant: () => void }> = [];
  const pump = () => {
    while (waiting.length && (held === 0 || held + waiting[0].bytes <= budget)) {
      const next = waiting.shift()!;
      held += next.bytes;
      next.grant();
    }
  };
  return {
    take(bytes: number, signal?: AbortSignal): Promise<Grant | null> {
      if (signal?.aborted) return Promise.resolve(null);
      return new Promise((resolve) => {
        let listening: Disposable | null = null;
        const entry = {
          bytes,
          grant: () => {
            listening?.[Symbol.dispose]();
            let holding = bytes;
            let given = false;
            resolve({
              grow(more: number) {
                if (given || !(more > 0)) return;
                holding += more;
                held += more;
              },
              release() {
                if (given) return;
                given = true;
                held -= holding;
                pump();
              }
            });
          }
        };
        waiting.push(entry);
        if (signal)
          listening = addAbortListener(signal, () => {
            const i = waiting.indexOf(entry);
            if (i < 0) return;
            waiting.splice(i, 1);
            resolve(null);
            // Those behind it may fit now.
            pump();
          });
        pump();
      });
    },
    held: () => held
  };
}

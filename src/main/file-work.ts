/**
 * How a list of files is worked on, file by file, off or on the main process: a few at once on the task threads, the
 * answers in the order of the list (a website handed to a host, hosting/publish.ts, #4285; a Git publication,
 * publication.ts, #4288); and one at a time on the main process when the threads would not take a file, shared by
 * everything that works on files there, so a few large ones never sit in memory together.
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

let mainLane: Promise<unknown> = Promise.resolve();

/**
 * A file's work done on the main process: where there are no task threads (a test), or when they would not take it (too
 * much for their memory, or a thread that failed). One file at a time, whatever asks, so a few large files never sit in
 * memory together. `work` runs only once those before it have ended or been called off, and not at all when `signal`
 * was aborted by then.
 */
export function onMainLane<R>(signal: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<R>): Promise<R> {
  const s = signal ?? new AbortController().signal;
  const run = async () => {
    if (s.aborted) throw s.reason;
    return work(s);
  };
  const before = mainLane;
  const done = before.then(run, run);
  // The next file waits for those before it, then for this one to end or be called off: a read that hangs never holds
  // up a later publish, and a file called off while it waits never lets the next past one still being read.
  mainLane = before.then(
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
}

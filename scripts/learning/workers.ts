/** Parallelism is opt-in. Each slot owns a full headless app, its project and its recording. */
export function workerCount(raw: string | undefined) {
  if (raw === undefined) return 1;
  if (!/^[1-4]$/.test(raw)) throw new Error('--workers takes a whole number from 1 to 4.');
  return Number(raw);
}

const GIB = 1024 ** 3;

export function freeSpaceLimit(raw: string | undefined) {
  if (raw === undefined) return;
  const bytes = Math.round(Number(raw) * GIB);
  if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new Error('--min-free-gib takes a positive number of GiB.');
  return bytes;
}

/** Soft floor for starting paid work. Active sessions and the staged exports still need room. */
export function pauseForSpace(limit: number | undefined, available: () => number): string | undefined {
  if (limit === undefined) return;
  const bytes = available();
  if (!Number.isFinite(bytes) || bytes < 0) return 'Cannot measure available space for the collection.';
  if (bytes < limit) return `Free space is ${(bytes / GIB).toFixed(2)} GiB, below the ${limit / GIB} GiB threshold.`;
}

/** Work is claimed synchronously, in plan order. Wait for every opened session before exporting or unlocking. */
export async function driveQueue<T>(tasks: readonly T[], count: number, paused: () => boolean, attempt: (task: T) => Promise<void>) {
  let next = 0;
  let failed = false;
  const worker = async () => {
    try {
      while (!failed && next < tasks.length && !paused()) await attempt(tasks[next++]);
    } catch (error) {
      failed = true;
      throw error;
    }
  };
  const results = await Promise.allSettled(Array.from({ length: Math.min(count, tasks.length) }, worker));
  for (const result of results) if (result.status === 'rejected') throw result.reason;
}

/**
 * The editor's walks over the whole project, counted and timed for the performance harness (scripts/perf/README.md) from
 * modules that also run outside the editor (the main process's and the tests' copies of lib/find-content and friends),
 * so they cannot reach the editor's marks (lib/perf.ts) themselves. While marks are on, lib/perf-panels.tsx hands its
 * counter and timer here; otherwise a walk runs as it is and a count is one look at an empty variable.
 */

/** The walks `walkTimed` times, each counted as `walk.<name>` with its time in `walk.<name>Ms`, from zero. */
export const PERF_WALKS = ['sampleContacts', 'headerNotices', 'assetLabels', 'tokenUses', 'seoDocuments'] as const;
export type PerfWalk = (typeof PERF_WALKS)[number];

let timer: (<T>(name: PerfWalk, work: () => T) => T) | null = null;
let counter: ((name: string, by?: number) => void) | null = null;

/** Set by lib/perf-panels.tsx while marks are on. */
export function countWalks(time: typeof timer, count: typeof counter): void {
  timer = time;
  counter = count;
}

/** `work()`, timed as the walk `name` while marks are on. */
export function walkTimed<T>(name: PerfWalk, work: () => T): T {
  return timer ? timer(name, work) : work();
}

/** Add to one of the editor's counters while marks are on. */
export function walkCount(name: string, by?: number): void {
  counter?.(name, by);
}

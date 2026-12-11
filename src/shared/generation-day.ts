/**
 * The day a website is generated on (#4227), kept apart from the generator so the engine can read it too: an index
 * listing entries by date lists others on another day, so what validation keeps is made again once the day changes.
 * Nothing here reads the generator.
 */
import type { ProjectState } from './types';
import { todayDate } from './dates';

/** The day the generator run in progress lists entries on (inGenerationDay); null outside one. */
let runDay: string | null = null;
/** The moment (ms) the generator run in progress publishes scheduled entries as of (#5504); null outside one. */
let runAt: number | null = null;

/**
 * Runs `generate` as a generator run listing entries on `day`, and publishing the entries scheduled by `at` (#5504,
 * scheduleNow), unless it is inside one already, which keeps its own.
 */
export function inGenerationDay<T>(day: string, generate: () => T, at: number = scheduleNow()): T {
  if (runDay !== null) return generate();
  runDay = day;
  runAt = at;
  try {
    return generate();
  } finally {
    runDay = null;
    runAt = null;
  }
}

/** Where the day comes from outside a generator run while the process pins one (readDaysFrom). */
let pinnedDay: (() => string | undefined) | null = null;

/**
 * Have the day outside a generator run come from `read` when it names one: the main process names the day of the
 * export in progress (main/export-day.ts), so what an export checks and records of its archives is what it built.
 */
export function readDaysFrom(read: (() => string | undefined) | null): void {
  pinnedDay = read;
}

/** The day now: the run's, else the export's in progress, else this computer's. */
export const thisDay = (): string => runDay ?? pinnedDay?.() ?? todayDate();

/** Where the moment comes from outside a generator run while the process pins one (readMomentsFrom). */
let pinnedAt: (() => number | undefined) | null = null;

/** Have the moment outside a generator run come from `read` when it names one: the export's in progress (main/export-day.ts). */
export function readMomentsFrom(read: (() => number | undefined) | null): void {
  pinnedAt = read;
}

/**
 * The moment scheduled entries are published as of (#5504, isDraftEntry): the generator run's, so every file of one run
 * agrees on which entries are on the website even as a time passes during it; else the export's in progress, so what
 * it stages, checks and records agree; else now.
 */
export const scheduleNow = (): number => runAt ?? pinnedAt?.() ?? Date.now();

/** How a state's day is worked out: the generator sets one that records it as a derived value (installDayReader). */
let readDay: (state: ProjectState) => string = () => thisDay();

/** Have `read` work out the day of a state, in place of reading it plainly: the generator's, so its files depend on the day. */
export function installDayReader(read: (state: ProjectState) => string): void {
  readDay = read;
}

/**
 * The date a generator run lists entries on, where a query compares a date with `today` or an index lists entries by
 * date (#4227): the run's (GenerateOptions.today, else this computer's as it starts), worked out once for each state,
 * so a file reading it is made again for a state on a later day. Outside a run, the day of the export in progress
 * (readDaysFrom), else this computer's.
 */
export function generationDay(state: ProjectState): string {
  return readDay(state);
}

/**
 * One value for each state, worked out once for the day it is listed on (generationDay) and again on another, when an
 * index listing entries by date (#4227) lists other entries: for what reads a state's archive pages or lists.
 */
export function eachStateDay<V>(): (state: ProjectState, compute: () => V) => V {
  const known = new WeakMap<ProjectState, { day: string; value: V }>();
  return (state, compute) => {
    const day = generationDay(state);
    let hit = known.get(state);
    if (hit?.day !== day) known.set(state, (hit = { day, value: compute() }));
    return hit.value;
  };
}

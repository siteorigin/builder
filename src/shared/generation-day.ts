/**
 * The day a website is generated on (#4227), kept apart from the generator so the engine can read it too: an index
 * listing entries by date lists others on another day, so what validation keeps is made again once the day changes.
 * Nothing here reads the generator.
 */
import type { EntryDoc, ProjectState } from './types';
import { instantMs, todayDate } from './dates';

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
  const outer = runAt;
  runDay = day;
  runAt = at;
  try {
    return generate();
  } finally {
    runDay = null;
    runAt = outer;
  }
}

/**
 * Runs `read` with scheduled entries published as of `at` (#5504), unless a moment is pinned already, which it keeps:
 * so a value kept for a set of entries on the website (eachStateDay, eachStateClock) is worked out for that set, even
 * as a time passes while it is.
 */
export function atScheduleMoment<T>(at: number, read: () => T): T {
  if (runAt !== null) return read();
  runAt = at;
  try {
    return read();
  } finally {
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
 * index listing entries by date (#4227) lists other entries, or once a scheduled entry's time has come (#5504): for
 * what reads a state's archive pages or lists.
 */
export function eachStateDay<V>(): (state: ProjectState, compute: () => V) => V {
  const known = new WeakMap<ProjectState, { day: string; clock: string; value: V }>();
  return (state, compute) => {
    // And for the scheduled entries on the website (#5504): a list shows one once its time has come. Compared apart,
    // so a lookup within the clock's span compares the very string it was kept with, however many entries it names.
    const now = scheduleNow();
    const day = generationDay(state);
    const clock = scheduleClock(state, now);
    let hit = known.get(state);
    if (hit?.day !== day || hit.clock !== clock) known.set(state, (hit = { day, clock, value: atScheduleMoment(now, compute) }));
    return hit.value;
  };
}

/**
 * Is the entry out of drafts but scheduled for later than `now` (#5504)? One whose stored time names no moment is held
 * back too, until it is scheduled again: a time that can't be read never arrives. Kept here, beside the moment it is
 * read at, so what is kept for a day is kept for a moment too (eachStateDay).
 */
export function isScheduledEntry(entry: Pick<EntryDoc, 'draft' | 'publishAt'>, now: number = scheduleNow()): boolean {
  if (entry.draft !== false || entry.publishAt === undefined) return false;
  const at = instantMs(entry.publishAt);
  return at === undefined || at > now;
}

/** The project's entries out of drafts with a scheduled time, come or not (#5504). */
function scheduled(state: ProjectState): EntryDoc[] {
  const out: EntryDoc[] = [];
  for (const c of Object.values(state.collections ?? {})) {
    const entries = c && typeof c === 'object' && c.entries && typeof c.entries === 'object' ? c.entries : {};
    for (const e of Object.values(entries)) if (e && typeof e === 'object' && e.draft === false && e.publishAt !== undefined) out.push(e);
  }
  return out;
}

/** Whether any of the project's entries out of drafts is scheduled (#5504), so what the website is depends on the moment. */
export function schedulesEntries(state: ProjectState): boolean {
  return scheduled(state).length > 0;
}

/**
 * The time (ms) the next of the project's scheduled entries goes on the website after `now` (#5504), or undefined while
 * none is waiting: for what follows it while the project is open.
 */
export function nextScheduledTime(state: ProjectState, now: number = Date.now()): number | undefined {
  let next: number | undefined;
  for (const e of scheduled(state)) {
    const at = instantMs(e.publishAt!);
    if (at !== undefined && at > now && (next === undefined || at < next)) next = at;
  }
  return next;
}

/**
 * Which of the project's scheduled entries are on the website as of `now` (#5504), in one string: the entries out of
 * drafts whose time has come, by ID. What is made from the project for a moment is made again once it changes, as
 * for a new day (generator/cache.ts, the files the session last wrote, the record a reopening takes them from). Empty
 * while no entry out of drafts is scheduled, so a project that schedules nothing never sees it change.
 */
export function scheduleClock(state: ProjectState, now: number = scheduleNow()): string {
  const collections = state.collections;
  const kept = collections && typeof collections === 'object' ? clocks.get(collections) : undefined;
  if (kept && kept.from <= now && now < kept.until) return kept.clock;
  // Worked out with the span it holds for, from the last time passed to the next one ahead, so a memo asking at every
  // lookup (eachStateDay, eachStateClock) never walks the entries again until a time comes.
  let from = -Infinity;
  let until = Infinity;
  const come: string[] = [];
  for (const e of scheduled(state)) {
    const at = instantMs(e.publishAt!);
    if (at === undefined) continue;
    if (at > now) until = Math.min(until, at);
    else {
      from = Math.max(from, at);
      come.push(e.id);
    }
  }
  const clock = come.sort().join(',');
  if (collections && typeof collections === 'object') clocks.set(collections, { from, until, clock });
  return clock;
}

/**
 * Each project's clock (scheduleClock) with the span of moments it holds for, by its collections, as what is worked out
 * for a state is kept while the state is the same object: a run's copy for a moment (generator/moment.ts) shares it.
 */
const clocks = new WeakMap<object, { from: number; until: number; clock: string }>();

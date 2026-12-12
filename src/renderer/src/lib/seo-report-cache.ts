/**
 * The site's search and AI readiness (lib/seo-report.ts) as the editor's surfaces read it (#4300): one answer for each
 * saved state of the open project, worked out once in the editor's project worker however many surfaces ask for it,
 * and only while one of them is shown: the chat's starters, Project health, the export dialog and the SEO view.
 *
 * A report is the project's while it was worked out from the state the editor holds now, in the opening shown, with the
 * themes loaded now, on today's date (an index listing entries by date lists others on another, #4227), with the same
 * scheduled entries on the website (#5504): one whose time comes puts it there with nothing edited. Anything else
 * is a report of before: a surface that has been showing one goes on showing it until the next is ready, so nothing it
 * shows blinks away at each change, but a surface that shows a report for the first time (opened, or shown again after
 * being put away) waits for the project's own and never shows one of before (useSeoReport).
 *
 * When the worker can't answer (it could not start, or failed), the report is worked out in the editor's own thread,
 * as before there was a worker, so no surface goes without it.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { packsGeneration } from '@catalogue/index';
import { nextScheduledTime, scheduleClock, thisDay } from '@shared/generation-day';
import type { ProjectState } from '@shared/types';
import { getState, useStore } from '../store';
import { projectWorker, ProjectQueryError } from './project-worker';
import { seoReport } from './project-worker/queries/seo-report';
import { seoReportSteps, type SeoReport } from './seo-report';

/** A report and the saved state it was worked out from. */
export interface SeoReportShown {
  state: ProjectState;
  report: SeoReport;
}

/**
 * What a report is of: the opening of the project, its saved state, the themes loaded, the day, and which of its
 * scheduled entries are on the website by now (scheduleClock).
 */
interface Key {
  opening: string;
  state: ProjectState;
  packs: number;
  day: string;
  clock: string;
}

const sameKey = (a: Key, b: Key) =>
  a.opening === b.opening && a.state === b.state && a.packs === b.packs && a.day === b.day && a.clock === b.clock;

/** The longest the clock waits at once for a scheduled time: one further off is waited for again. */
const WAIT_MAX_MS = 24 * 60 * 60 * 1000;

/** What the cache says now: the opening it follows, the report of the project as it is (null until it is ready). */
export interface SeoReportSnapshot {
  opening: string | null;
  current: SeoReportShown | null;
  /** A report of the project as it is now is wanted and not ready yet. */
  pending: boolean;
}

/** What the cache reads of the editor, apart from it so the cache is tested on its own. */
export interface SeoReportSource {
  /** The project the editor holds: the opening it belongs to and its saved state; null with none open. */
  project(): { opening: string; state: ProjectState } | null;
  /** `listener` called after every change to the editor's store, until what this returns is called. */
  subscribe(listener: () => void): () => void;
  /** How many theme catalogues the editor has loaded. */
  packs(): number;
  /** Today, as the website lists entries on it. */
  day(): string;
  /** The report of the project the editor holds now, from its project worker. */
  ask(input: { day: string }): Promise<SeoReport>;
  /** The report worked out here, a part at a time, when the worker can't answer. */
  compute(state: ProjectState, day: string): Generator<void, SeoReport, void>;
  /** `fn` in a task of its own, never in the middle of a render. */
  later(fn: () => void): void;
  /** `fn` once `ms` have passed; the returned function cancels it. */
  timer(fn: () => void, ms: number): () => void;
  /** How long until today is another day. */
  untilTomorrow(): number;
}

export interface SeoReportCache {
  subscribe(listener: () => void): () => void;
  snapshot(): SeoReportSnapshot;
  /** Want the project's report from now on, following its changes, until what this returns is called. */
  want(): () => void;
  /** The report of the project as it is now, or as it next is once ready; null if the project closes first. */
  settled(): Promise<SeoReportShown | null>;
  /** Whether `shown` is the report of the project as the editor holds it now, with today's date and the themes loaded now. */
  live(shown: SeoReportShown): boolean;
  /** Told of every report worked out, for the editor's timing marks (lib/perf-panels.tsx). */
  count(fn: (() => void) | null): void;
}

/** How often a report is asked for again when the project changes under it before the worker answers. */
const STALE_RETRIES = 3;
/** How long the editor's thread works on a report before it lets other work in, when the worker can't answer. */
const SLICE_MS = 8;

export function createSeoReportCache(source: SeoReportSource): SeoReportCache {
  let key: Key | null = null;
  /** The report of `key`, once ready. */
  let current: SeoReportShown | null = null;
  /** The key a report is being worked out for. */
  let asking: Key | null = null;
  let retries = 0;
  let wanted = 0;
  let waiters: Array<(shown: SeoReportShown | null) => void> = [];
  let counter: (() => void) | null = null;
  let snapshot: SeoReportSnapshot = { opening: null, current: null, pending: false };
  const listeners = new Set<() => void>();
  let unsubscribe: (() => void) | null = null;
  let cancelTimer: (() => void) | null = null;

  const demanded = () => wanted > 0 || waiters.length > 0;

  /** The key the editor's project has now, read afresh: today's date, its scheduled entries come by now and the themes loaded now included. */
  const liveKey = (): Key | null => {
    const project = source.project();
    return project
      ? { opening: project.opening, state: project.state, packs: source.packs(), day: source.day(), clock: scheduleClock(project.state) }
      : null;
  };
  const isLive = (k: Key) => {
    const now = liveKey();
    return !!now && sameKey(k, now);
  };

  const emit = () => {
    const next: SeoReportSnapshot = { opening: key?.opening ?? null, current, pending: !!key && !current && demanded() };
    if (next.opening === snapshot.opening && next.current === snapshot.current && next.pending === snapshot.pending) return;
    snapshot = next;
    for (const l of [...listeners]) l();
  };

  const release = (shown: SeoReportShown | null) => {
    const waiting = waiters;
    waiters = [];
    for (const w of waiting) w(shown);
  };

  const settle = (k: Key, report: SeoReport) => {
    // The first answer for a key is the one every surface reads.
    if (!key || !sameKey(k, key) || current) return;
    // Worked out for a day that has since ended, or before a scheduled time since come (answered after it, before the
    // clock's own check): asked again.
    if (source.day() !== k.day || scheduleClock(k.state) !== k.clock) return void refresh();
    current = { state: k.state, report };
    retries = 0;
    release(current);
    emit();
  };

  /**
   * Worked out here: the worker could not answer, and the project is still as it was asked of. A part at a time, in tasks
   * of its own that let the editor's other work in between, and given up as soon as no surface wants it or the project
   * is no longer as it was asked of (closed, changed, or another day). Never for one already answered.
   */
  const fallback = (k: Key) => {
    asking = k;
    let steps: Generator<void, SeoReport, void> | null = null;
    const slice = () => {
      // Another question took its place.
      if (asking !== k) return;
      if (!key || !sameKey(k, key) || current || !demanded()) return void (asking = null);
      if (!isLive(k)) {
        asking = null;
        return void refresh();
      }
      let report: SeoReport;
      try {
        steps ??= source.compute(k.state, k.day);
        const until = performance.now() + SLICE_MS;
        for (;;) {
          const step = steps.next();
          if (step.done) {
            report = step.value;
            break;
          }
          if (performance.now() >= until) return void source.later(slice);
        }
      } catch (e) {
        // A project too damaged to read is Project health's to report, never a reason a surface cannot show.
        report = { audit: { ok: false, message: (e as Error)?.message || String(e) }, documents: [], overview: [] };
      }
      asking = null;
      settle(k, report);
    };
    source.later(slice);
  };

  const ask = () => {
    if (!key || current || !demanded() || (asking && sameKey(asking, key))) return;
    const k = key;
    asking = k;
    counter?.();
    let pending: Promise<SeoReport>;
    try {
      pending = source.ask({ day: k.day });
    } catch {
      pending = Promise.reject(new ProjectQueryError('failed', 'The project worker could not be asked.'));
    }
    pending.then(
      (report) => {
        if (asking === k) asking = null;
        settle(k, report);
      },
      (error) => {
        if (asking === k) asking = null;
        // A newer state asks for its own report; a project since closed asks nothing.
        if (!key || !sameKey(k, key)) return;
        if (!isLive(k)) {
          refresh();
          return;
        }
        if (error instanceof ProjectQueryError && error.reason === 'stale' && retries < STALE_RETRIES) {
          retries++;
          // The themes may have changed with no change to the store: the key is read again before asking again.
          refresh();
          ask();
          return;
        }
        fallback(k);
      }
    );
  };

  /** The key read again from the editor; a new one lets the report of the old go, and is asked for when wanted. */
  function refresh() {
    const next = liveKey();
    if (key && next && sameKey(key, next)) return;
    const closed = !next || (key !== null && next.opening !== key.opening);
    // A state that schedules another time, or none, waits for its own next one.
    const rearm = !!cancelTimer && (!next || !key || next.state !== key.state);
    key = next;
    current = null;
    retries = 0;
    if (closed) release(null);
    if (rearm) armClock();
    emit();
    ask();
  }

  /** Waits for midnight, or the next scheduled entry's time (#5504) when it comes first, and reads the key again then. */
  const armClock = () => {
    cancelTimer?.();
    const next = key ? nextScheduledTime(key.state) : undefined;
    const tomorrow = source.untilTomorrow();
    const wait = next === undefined ? tomorrow : Math.min(tomorrow, Math.max(next - Date.now(), 0) + 1, WAIT_MAX_MS);
    cancelTimer = demanded()
      ? source.timer(() => {
          cancelTimer = null;
          refresh();
          armClock();
        }, wait)
      : null;
  };

  /**
   * Following the editor's store from the first time a report is wanted (so a report of a project since closed or
   * changed is let go at once), and the clock while anything wants one.
   */
  const follow = () => {
    unsubscribe ??= source.subscribe(refresh);
    if (demanded()) {
      if (!cancelTimer) armClock();
      refresh();
      ask();
    } else {
      cancelTimer?.();
      cancelTimer = null;
    }
    emit();
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => snapshot,
    want() {
      wanted++;
      follow();
      let done = false;
      return () => {
        if (done) return;
        done = true;
        wanted--;
        follow();
      };
    },
    settled() {
      refresh();
      if (current) return Promise.resolve(current);
      if (!key) return Promise.resolve(null);
      return new Promise<SeoReportShown | null>((resolve) => {
        waiters.push(resolve);
        follow();
      }).finally(() => follow());
    },
    live: (shown) => !!key && shown === current && isLive(key),
    count(fn) {
      counter = fn;
    }
  };
}

const untilTomorrow = (now = new Date()) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime() + 1000;

/** The editor's one cache of the open project's report. */
export const seoReports = createSeoReportCache({
  project: () => {
    const snap = getState().snapshot;
    return snap ? { opening: snap.workspaceKey ?? '', state: snap.state } : null;
  },
  subscribe: (listener) => useStore.subscribe(listener),
  packs: packsGeneration,
  day: thisDay,
  ask: (input) => projectWorker.ask(seoReport, input),
  compute: seoReportSteps,
  later: (fn) => void setTimeout(fn, 0),
  timer: (fn, ms) => {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  },
  untilTomorrow: () => untilTomorrow()
});

/** Told of every report worked out (in the worker or here), for the editor's timing marks (lib/perf-panels.tsx). */
export function countSeoReports(count: (() => void) | null): void {
  seoReports.count(count);
}

/**
 * The open project's report for a surface, asked for while `shown`. A surface shows the report of the project as it is
 * now; while the next one is worked out it goes on showing the one it showed, so nothing blinks away at each change,
 * but it never shows one it hadn't shown already: opened, or shown again after being put away, it shows none (null)
 * until the project's own is ready. Put away (`shown` false), it holds what it last showed and asks for nothing.
 */
export function useSeoReport(shown = true): SeoReportShown | null {
  // The same snapshot drawn to a string (renderToStaticMarkup) as in the editor.
  const snap = useSyncExternalStore(seoReports.subscribe, seoReports.snapshot, seoReports.snapshot);
  // Drawn again as the editor's project changes, so a report taken up is always the project's as it is now (with
  // today's date and the themes loaded now): one the cache had before is never shown for the first time.
  const opening = useStore((s) => (s.snapshot ? (s.snapshot.workspaceKey ?? '') : null));
  useStore((s) => s.snapshot?.state);
  useEffect(() => (shown ? seoReports.want() : undefined), [shown]);
  const held = useRef<{ opening: string | null; shown: SeoReportShown } | null>(null);
  const wasShown = useRef(shown);
  if (shown && !wasShown.current) held.current = null;
  wasShown.current = shown;
  if (shown) {
    if (snap.current && snap.opening === opening && seoReports.live(snap.current)) held.current = { opening, shown: snap.current };
    else if (held.current && held.current.opening !== opening) held.current = null;
  }
  return held.current?.shown ?? null;
}

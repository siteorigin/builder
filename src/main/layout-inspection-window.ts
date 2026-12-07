/**
 * The AI's layout checks (#4279) in windows of their own that are never shown or focused (main/hidden-page), rather
 * than in frames of the editor's window: the editor's page does none of their work, and a check runs while the
 * project's preview does, with or without an editor window. At most LANES pages are loaded at once (as many as a run
 * asks for at once, MEASURE_AT_ONCE), the rest wait their turn in the order asked, a second look at a page that looked
 * behind first; each lane keeps its window between loads that went as they should (HiddenPageHolder) until it has been
 * idle a while. Each load is main/layout-inspection-page's, in the app's own session, as the editor's frames are.
 */
import { session as electronSession, type BrowserWindow, type WebContents } from 'electron';
import { HiddenPageHolder, inHiddenPage } from './hidden-page';
import { measureLayoutPage } from './layout-inspection-page';
import { inspectLayoutPage, type LayoutDeps, type LayoutLoad, type LayoutRequest } from './layout-inspection';
import { MEASURE_AT_ONCE } from '@agent/preview-check';
import { MEASURING_SESSION_PREFIX } from '@shared/measuring-frame';
import { newSessionId } from '@shared/bridge';

/** How many pages are measured at once. */
export const LANES = MEASURE_AT_ONCE;
/** The height every page is measured at, as the editor's measuring frames had it. */
const HEIGHT = 900;
const STOPPED = { error: 'The page could not be measured: the check was stopped.' };

export interface LayoutInspectorOptions extends Omit<LayoutDeps, 'load' | 'pause'> {
  /** The empty page on the editor's origin a page is measured in a frame of (renderer/public/measure.html). */
  host(): string;
  /** Whether the editor shows its previews with reduced motion (#3491): pages are measured so too. */
  reduceMotion(): boolean;
  /** The rules for where each window's frames may go, set once on each new window (the editor's own frames keep them). */
  guard(wc: WebContents): void;
  /** Timing marks of each load (scripts/perf), with what the page reported. */
  mark?(name: 'inspect.load' | 'inspect.ready' | 'inspect.done', load: LayoutLoad, report?: unknown): void;
}

export interface LayoutInspector {
  /**
   * Measure the page `req` names, once a lane is free; `signal` calls the check off, its window with it. `admitted`, once
   * the first load has its lane and before it starts: undefined to go on, or the answer instead (the preview had not
   * caught up), so what the preview published is read as late as the page is loaded.
   */
  inspect(req: LayoutRequest, signal: AbortSignal, admitted?: () => Promise<unknown>): Promise<unknown>;
  /** Call off every check under way or waiting, and destroy every window, held ones included. */
  dispose(): void;
}

interface Lane {
  holder: HiddenPageHolder;
  busy: boolean;
}

export function createLayoutInspector(opts: LayoutInspectorOptions): LayoutInspector {
  const open = new Set<BrowserWindow>();
  const lanes: Lane[] = Array.from({ length: LANES }, () => ({ holder: new HiddenPageHolder(), busy: false }));
  /** Loads waiting for a lane, in the order asked (a second look first): each takes one, or null once called off. */
  const queue: Array<(lane: Lane | null) => void> = [];
  /** Ends with dispose: every check under way or waiting then. */
  let ending = new AbortController();

  const take = (signal: AbortSignal, first: boolean): Promise<Lane | null> => {
    if (signal.aborted) return Promise.resolve(null);
    const free = lanes.find((l) => !l.busy);
    if (free) {
      free.busy = true;
      return Promise.resolve(free);
    }
    return new Promise((resolve) => {
      const given = (lane: Lane | null) => {
        signal.removeEventListener('abort', off);
        resolve(lane);
      };
      const off = () => {
        const at = queue.indexOf(given);
        if (at >= 0) queue.splice(at, 1);
        given(null);
      };
      signal.addEventListener('abort', off, { once: true });
      // A second look is at a page already measured once: it goes before the checks that have not started.
      if (first) queue.push(given);
      else queue.unshift(given);
    });
  };
  /** The lane goes to the check that has waited longest, or is free. */
  const release = (lane: Lane) => {
    const next = queue.shift();
    if (next) next(lane);
    else lane.busy = false;
  };

  const load = async (lane: Lane, l: LayoutLoad, signal: AbortSignal): Promise<unknown> => {
    if (signal.aborted) return STOPPED;
    // Marked as the report comes, as the editor marked it, before its window is put away; else once the load ends.
    let marked = false;
    const done = await inHiddenPage(
      { session: electronSession.defaultSession, width: l.width, height: HEIGHT, signal, open, guard: opts.guard },
      (page, gone) =>
        measureLayoutPage(
          page,
          {
            host: opts.host(),
            url: l.url,
            width: l.width,
            scheme: l.scheme,
            reduceMotion: opts.reduceMotion(),
            // New for each load, so nothing a load before it said is taken for this one's.
            sessionId: MEASURING_SESSION_PREFIX + newSessionId(),
            requestId: l.requestId,
            command: l.command,
            onLoad: () => opts.mark?.('inspect.load', l),
            onReady: () => opts.mark?.('inspect.ready', l),
            onDone: (report) => {
              marked = true;
              opts.mark?.('inspect.done', l, report);
            }
          },
          gone
        ),
      // A window whose page answered is kept for the lane's next load; one that never did is not.
      { holder: lane.holder, reuse: (r) => r.answered }
    );
    const report = done.ok
      ? done.value.report
      : done.why === 'not-opened'
        ? signal.aborted
          ? STOPPED
          : { error: 'The page could not be measured: its window did not open.' }
        : { error: `The page could not be measured: ${done.error instanceof Error ? done.error.message : String(done.error)}` };
    if (!marked) opts.mark?.('inspect.done', l, report);
    return report;
  };

  const pause = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) return resolve();
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      }
      signal.addEventListener('abort', done, { once: true });
    });

  /** What `p` answers, or null once `signal` ends first. */
  const until = <T>(p: Promise<T>, signal: AbortSignal): Promise<T | null> =>
    signal.aborted
      ? Promise.resolve(null)
      : new Promise<T | null>((resolve, reject) => {
          const off = () => resolve(null);
          signal.addEventListener('abort', off, { once: true });
          p.then(
            (v) => (signal.removeEventListener('abort', off), resolve(v)),
            (e: unknown) => (signal.removeEventListener('abort', off), reject(e))
          );
        });

  return {
    async inspect(req, signal, admitted) {
      const stop = AbortSignal.any([signal, ending.signal]);
      let first = true;
      // A check called off part way answers as one, whatever it had measured.
      const report = await inspectLayoutPage(req, {
        state: opts.state,
        preview: opts.preview,
        scheme: opts.scheme,
        timing: opts.timing,
        // Each load has a lane of its own, given back while the page is given time before a second look.
        load: async (l) => {
          const lane = await take(stop, l.attempt === 1);
          if (!lane) return STOPPED;
          try {
            if (first && admitted) {
              first = false;
              const instead = await until(admitted(), stop);
              if (instead === null) return STOPPED;
              if (instead !== undefined) return instead;
            }
            return await load(lane, l, stop);
          } finally {
            release(lane);
          }
        },
        pause: (ms) => pause(ms, stop)
      });
      return stop.aborted ? STOPPED : report;
    },
    dispose() {
      ending.abort();
      ending = new AbortController();
      for (const given of queue.splice(0)) given(null);
      for (const w of open) if (!w.isDestroyed()) w.destroy();
      open.clear();
      for (const lane of lanes) lane.holder.dispose();
    }
  };
}

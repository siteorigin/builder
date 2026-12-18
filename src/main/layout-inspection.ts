/**
 * The AI's check of a page's layout (inspect_layout, and the checks a run makes before and after its changes), measured
 * by the main process (#4279): a load of the page measured by its bridge (main/layout-inspection-page, in a hidden
 * window of main/layout-inspection-window), checked against the project as it is now, loaded once more when it looked
 * behind, and its findings named as operations address them. Only structural and geometric evidence is collected; no
 * pixels leave the app. Pure but for what `deps` gives, so it is tested without Electron.
 */
import type { InspectLayoutOptions } from '@shared/api';
import type { ProjectState } from '@shared/types';
import type { PaletteScheme } from '@shared/color-scheme';
import { descOf } from '@shared/model';
import {
  attributeFindings,
  elsewhere,
  failedImages,
  measuredTree,
  missingImages,
  missingSections,
  indexMismatch,
  staleImages
} from '@shared/inspect-check';

/**
 * `pageId`: a page's or an entry's ID, or a published entry's or a collection index's address (see measuredTree).
 * `targets`: only these elements are measured; `focus`: only findings on these elements are listed.
 */
export type LayoutRequest = { requestId: string; pageId: string; width: number } & InspectLayoutOptions;

/**
 * What a page is measured as when it is not the open project's page in the preview (#5176): a variation's draft, its
 * site (`state`, what the page is checked against and its findings named by) and where its page is loaded (`pageUrl`).
 */
export interface InspectTarget {
  state(): ProjectState | undefined;
  pageUrl(route: string): string | null;
}

/** One load of the page to measure (main/layout-inspection-page). `attempt`: the first, or the second after it looked behind. */
export interface LayoutLoad {
  url: string;
  width: number;
  scheme?: PaletteScheme;
  requestId: string;
  attempt: number;
  /** The inspect command's payload, made once the page is ready. */
  command: () => Record<string, unknown>;
}

export interface LayoutDeps {
  /** The project as it is now: what the page is checked against. */
  state(): ProjectState | undefined;
  /** The preview's address while it is ready to serve pages, else null. */
  preview(): string | null;
  /**
   * Where a page at `route` is loaded, when not at that route of the preview (a variation's draft, #5176, is measured
   * at a page of its own, InspectTarget): null when it can't be now.
   */
  pageUrl?(route: string): string | null;
  /** The palette a page is measured in (measuringScheme): the one asked for, else the canvas's; none with one palette. */
  scheme(requested: unknown): PaletteScheme | undefined;
  /**
   * Measure one load of the page: the bridge's report, or why there is none. `prepare`, called once the load may start
   * (it has a window), says what to load against the project and preview as they are then, or the answer instead.
   */
  load(attempt: number, prepare: () => LayoutLoad | { answer: unknown }): Promise<unknown>;
  /** Wait `ms`, or less once the check is called off. */
  pause(ms: number): Promise<void>;
  /** Ask the page for how long it waited for its images and fonts, and the pictures it held (scripts/perf). */
  timing?: boolean;
}

/** How long a page that looked behind is given before it is loaded again. */
export const RETRY_MS = 1500;
export const NOT_CAUGHT_UP = 'The preview has not caught up with the latest changes to this page.';
export const NO_SUCH_PAGE = 'There is no such page on the site.';
/** How long a check may take, from the request: a page may be loaded twice (two 20s attempts plus a pause). */
export const INSPECT_DEADLINE_MS = 50000;
/** What a check called off by its asker answers (measureWhenPublished's `cancel`). */
export const STOPPED_ERROR = 'The check was stopped.';

/**
 * Measure a page once the preview has published what it is measured at, so its report says which project revision the
 * preview served (`previewRevision`, on a report that is not an error). `measure` calls `admitted` as the page is about
 * to be loaded (its window open, just before its frame is given the page): it waits for `published` (at once when
 * nothing was just written, else as soon as the change's files are in the preview's hands; `caughtUp` false when they
 * were not in time) and answers undefined to go on, or the answer to give instead. So the revision said is the one
 * published as the page was loaded, not before it waited its turn or its window opened. Past `deadlineMs` from the
 * request, the check is called off (`measure`'s signal) and the answer is an error thrown, as it is when the request
 * could not be made. `cancel`, the asker's own: once it aborts, the check is called off the same way, its window with
 * it, and the answer is STOPPED_ERROR thrown.
 */
export function measureWhenPublished(
  published: () => Promise<{ previewRevision: number | null; caughtUp: boolean }>,
  measure: (signal: AbortSignal, admitted: () => Promise<unknown>) => Promise<unknown>,
  deadlineMs = INSPECT_DEADLINE_MS,
  cancel?: AbortSignal
): Promise<unknown> {
  if (cancel?.aborted) return Promise.reject(new Error(STOPPED_ERROR));
  const stop = new AbortController();
  /** The revision the preview had published as the page was loaded; unknown until then. */
  let served: number | null = null;
  /** Why the request could not be made, when it could not: thrown, whatever the measurement made of it. */
  let refused: Error | null = null;
  const admitted = async (): Promise<unknown> => {
    try {
      const { previewRevision, caughtUp } = await published();
      if (!caughtUp) return { error: NOT_CAUGHT_UP };
      served = previewRevision;
      return undefined;
    } catch (e) {
      refused = e instanceof Error ? e : new Error(String(e));
      throw refused;
    }
  };
  return new Promise<unknown>((resolve, reject) => {
    let done = false;
    const end = () => {
      done = true;
      clearTimeout(timer);
      cancel?.removeEventListener('abort', cancelled);
    };
    const timer = setTimeout(() => {
      end();
      // Its window goes with it: a check past its deadline is measured for no one.
      stop.abort();
      reject(new Error('The preview did not respond in time.'));
    }, deadlineMs);
    const cancelled = () => {
      if (done) return;
      end();
      stop.abort();
      reject(new Error(STOPPED_ERROR));
    };
    cancel?.addEventListener('abort', cancelled, { once: true });
    measure(stop.signal, admitted)
      .then((r) => {
        if (done) return;
        if (refused) throw refused;
        end();
        resolve(r && typeof r === 'object' && !(r as { error?: unknown }).error && served !== null ? { ...r, previewRevision: served } : r);
      })
      .catch((e: unknown) => {
        const was = done;
        end();
        if (!was) reject(e instanceof Error ? e : new Error(String(e)));
      });
  });
}

/**
 * Measure a page for the AI at `req.width` CSS px. With `targets`, only those elements and what is inside them are
 * measured (the report's `targets` lists each one's boxes, in order), beside what belongs to the page as a whole: its
 * width, its runtime errors.
 */
export async function inspectLayoutPage(req: LayoutRequest, deps: LayoutDeps): Promise<unknown> {
  const state = () => deps.state();
  // The address the first load was asked at, once the preview had published it: a page moved since is measured by a later
  // check, not by a second load of an address where the preview may still serve another page (an entry's old one).
  let routeAt: string | undefined;
  // Prepared again as the preview publishes, the load is asked at the address it was last given.
  let report = await measure(req, 1, deps, (route) => (routeAt = route));
  // A second look shows the same palette as the first, whatever the canvas switched to meanwhile.
  const measuredIn = (report as { scheme?: unknown } | null)?.scheme;
  if (measuredIn === 'light' || measuredIn === 'dark') req = { ...req, scheme: measuredIn };
  // A page the dev server has not caught up with (a route created moments ago, sections just added, an image
  // just changed) is missing some of its sections or images, or shows an image it no longer uses, and a file the
  // server has not picked up yet fails to load; give it one more chance before reporting.
  // An element asked for that rendered nowhere may be one the server has not shown yet, rather than one this width hides.
  const unfound = (r: unknown) =>
    Array.isArray((r as { targets?: unknown } | null)?.targets) &&
    (r as { targets: Array<{ elements?: unknown[] } | null> }).targets.some((t) => !t?.elements?.length);
  const behind = (r: unknown) =>
    elsewhere(state(), req.pageId, r) ||
    indexMismatch(state(), req.pageId, r) ||
    missingSections(state(), req.pageId, r).length ||
    missingImages(state(), req.pageId, r).length ||
    staleImages(state(), req.pageId, r).length ||
    unfound(r);
  if (behind(report) || failedImages(report)) {
    const first = report;
    const absentOnly =
      !failedImages(report) &&
      !elsewhere(state(), req.pageId, report) &&
      !indexMismatch(state(), req.pageId, report) &&
      missingSections(state(), req.pageId, report).length === 0 &&
      missingImages(state(), req.pageId, report).length === 0 &&
      staleImages(state(), req.pageId, report).length === 0;
    await deps.pause(RETRY_MS);
    report = await measure(req, 2, deps);
    // Asked again only because an element rendered nowhere: a second load that fails leaves the first one's answer.
    if (absentOnly && (!report || typeof report !== 'object' || (report as { error?: unknown }).error)) report = first;
  }
  const missing = missingSections(state(), req.pageId, report);
  const now = measuredTree(state(), req.pageId);
  const page = now?.tree;
  // A load still showing the page from before an image change measured that old page, layout included: it is a
  // check that could not run, not a result.
  if (
    (now && routeAt !== undefined && now.route !== routeAt) ||
    (page && missing.length && missing.length === page.rootIds.length) ||
    elsewhere(state(), req.pageId, report) ||
    indexMismatch(state(), req.pageId, report) ||
    missingImages(state(), req.pageId, report).length ||
    staleImages(state(), req.pageId, report).length
  )
    report = { error: NOT_CAUGHT_UP };
  // Deleted, or left without a page, while it was measured: nothing could tell whose page the load showed.
  if (state() && !page && !(report as { error?: unknown } | null)?.error) report = { error: NO_SUCH_PAGE };
  if (report && typeof report === 'object') {
    // The section and image address lists are only for these checks; they are not evidence for the AI.
    delete (report as { sections?: unknown }).sections;
    delete (report as { archive?: unknown }).archive;
    delete (report as { settled?: unknown }).settled;
    delete (report as { pictures?: unknown }).pictures;
    delete (report as { images?: { sources?: unknown } }).images?.sources;
    // Each finding names the element to change as operations address it, against the project measured.
    attributeFindings(state(), report);
  }
  return report;
}

/** One load of the page, against the project and preview as they are once it may start. */
function measure(req: LayoutRequest, attempt: number, deps: LayoutDeps, at?: (route: string) => void): Promise<unknown> {
  return deps.load(attempt, () => {
    const preview = deps.preview();
    const page = measuredTree(deps.state(), req.pageId);
    if (!preview) return { answer: { error: 'The preview is not running.' } };
    if (!page) return { answer: { error: NO_SUCH_PAGE } };
    const url = deps.pageUrl ? deps.pageUrl(page.route) : preview + page.route;
    if (url === null) return { answer: { error: 'The preview is not running.' } };
    at?.(page.route);
    return {
      url,
      width: req.width,
      // The palette the page is measured in, set on the frame before the page loads (#2001).
      scheme: deps.scheme(req.scheme),
      requestId: req.requestId,
      attempt,
      command: () => {
        // Elements asked for are found as the canvas finds a selection, against the project as it is now.
        const now = deps.state();
        const targets = Array.isArray(req.targets) && now ? req.targets.map((t) => descOf(now, t)) : undefined;
        // `focus`: only findings on these elements are listed (validate_project narrowed to them).
        const focus = Array.isArray(req.focus) ? req.focus : undefined;
        // `animations`: an entrance under way is let end, so a box part way in is not measured as overflow.
        return {
          requestId: req.requestId,
          ctx: page.ctx,
          rootIds: [...page.tree.rootIds],
          animations: true,
          ...(deps.timing ? { timing: true } : {}),
          ...(targets ? { targets } : {}),
          ...(req.markup && targets ? { markup: true } : {}),
          ...(focus ? { focus } : {})
        };
      }
    };
  });
}

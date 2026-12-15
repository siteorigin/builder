/**
 * Project health's responsive layout check (#5307, shared/responsive-check): one page of the project open, or one
 * entry's page (#6369), measured at phone, tablet and desktop widths in the layout inspection's hidden windows, only when the author asks. One check runs
 * for a project at a time: a second asked for calls the first off, and so do the author (Cancel, or closing Project
 * health) and the project closing, its windows with it. Pure but for what `deps` gives, so it is tested without Electron.
 */
import { RESPONSIVE_VIEWPORTS, responsiveWidth, responsiveWidthResult, type ResponsiveCheckResult } from '@shared/responsive-check';

export interface ResponsiveCheckDeps {
  /** The opening of the project open now, ready to be measured; null while none is, or it is closing. */
  opening(): string | null;
  /** Whether the project open now has a page `pageId`, or an entry of that ID with a page in the preview. */
  hasPage(pageId: string): boolean;
  /**
   * Measure the page at `width` (main's inspectLayout): the inspection's report, an error thrown when it could not be
   * asked for. `live` says whether the project it was asked of is still the one open; `signal` calls it off.
   */
  inspect(pageId: string, width: number, live: () => boolean, signal: AbortSignal): Promise<unknown>;
}

export interface ResponsiveChecks {
  /** Check page `pageId`, or the page of the entry with that ID, of the project open as `opening` at every width. */
  check(opening: unknown, pageId: unknown): Promise<ResponsiveCheckResult>;
  /** Call off the check running for the project open as `opening`, if any. */
  cancel(opening: unknown): void;
  /** Call off every check: the project is closing. */
  cancelAll(): void;
}

export const NOT_OPEN = 'The project this check was asked of is no longer open.';
export const NO_PAGE = 'There is no such page on the site.';
export const STOPPED = 'The check was stopped.';

export function createResponsiveChecks(deps: ResponsiveCheckDeps): ResponsiveChecks {
  /** The check running for each opening (only the open project's, in practice). */
  const running = new Map<string, AbortController>();
  return {
    async check(opening, pageId) {
      if (typeof opening !== 'string' || typeof pageId !== 'string' || deps.opening() !== opening) return { ok: false, message: NOT_OPEN };
      if (!deps.hasPage(pageId)) return { ok: false, message: NO_PAGE };
      running.get(opening)?.abort();
      const stop = new AbortController();
      running.set(opening, stop);
      const live = () => !stop.signal.aborted && deps.opening() === opening;
      try {
        const widths = await Promise.all(
          RESPONSIVE_VIEWPORTS.map((v) =>
            deps.inspect(pageId, responsiveWidth(v), live, stop.signal).then(
              (report) => responsiveWidthResult(v, report),
              (e: unknown) => responsiveWidthResult(v, { error: e instanceof Error ? e.message : String(e) })
            )
          )
        );
        // Called off meanwhile, its answer is no one's: what it measured may be of a project, or a check, since replaced.
        if (stop.signal.aborted) return { ok: false, message: STOPPED, stopped: true };
        if (deps.opening() !== opening) return { ok: false, message: NOT_OPEN, stopped: true };
        return { ok: true, pageId, widths };
      } finally {
        if (running.get(opening) === stop) running.delete(opening);
      }
    },
    cancel(opening) {
      if (typeof opening !== 'string') return;
      running.get(opening)?.abort();
      running.delete(opening);
    },
    cancelAll() {
      for (const stop of running.values()) stop.abort();
      running.clear();
    }
  };
}

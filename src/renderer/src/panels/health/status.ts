import { useRef } from 'react';
import type { RuntimeState } from '@shared/api';
import { isSampleFinding } from '@pipeline/sample-content';
import { useStore } from '../../store';
import { healthDiagnostics, splitWarnings, statusTallies } from '../../lib/sample-review';
import { useTransitionAnnouncement } from '../../lib/announce';

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** "2 problems and 1 warning", or whichever of them there are. */
const countsText = (problems: number, warnings: number) =>
  [problems && plural(problems, 'problem'), warnings && plural(warnings, 'warning')].filter(Boolean).join(' and ');

/** Where the preview is: `broken` (it failed), `starting` (the website tools), `opening` (the page), `ready`, `unavailable` or `stopped`. */
type PreviewPhase = 'broken' | 'starting' | 'opening' | 'ready' | 'unavailable' | 'stopped';

export function runtimeInfo(runtime: RuntimeState, pageIssue: string | null, frameReady: boolean) {
  const broken = runtime.state === 'error' || (runtime.state === 'ready' && !!pageIssue);
  // "Ready" means the page itself has loaded, not only that the website tools are running.
  const opening = runtime.state === 'ready' && !frameReady && !broken;
  const dot = broken
    ? 'error'
    : opening
      ? 'busy'
      : runtime.state === 'ready'
        ? 'ready'
        : runtime.state === 'preparing' || runtime.state === 'starting'
          ? 'busy'
          : 'stopped';
  const label = broken
    ? 'Preview problem'
    : opening
      ? 'Opening page'
      : runtime.state === 'ready'
        ? 'Preview ready'
        : runtime.state === 'preparing'
          ? 'Setting up website tools'
          : runtime.state === 'starting'
            ? 'Starting preview'
            : runtime.state === 'unavailable'
              ? 'Preview unavailable'
              : 'Preview paused';
  const phase: PreviewPhase = broken
    ? 'broken'
    : opening
      ? 'opening'
      : dot === 'busy'
        ? 'starting'
        : dot === 'ready'
          ? 'ready'
          : runtime.state === 'unavailable'
            ? 'unavailable'
            : 'stopped';
  return { dot, label, broken, phase };
}

/**
 * What screen readers hear as Project health changes: the counts (never on a page switch), and the preview's own
 * turns. A failure is said at once; a restart after it is "Restarting the preview", and it is "working again" only once
 * its page has loaded. A first start is quiet until "Preview ready"; a pause or an unavailable preview is said; an
 * ordinary page switch (ready, opening, ready) stays quiet. The toolbar announces a conflict appearing or clearing, so
 * a change in conflicts alone is quiet here, but every count spoken includes them: this never says "No problems" while
 * a conflict remains. Used by the status bar, and by Project health while it is open (the editor behind a dialog is
 * inert, so the status bar and toolbar can't be heard then): there a conflict appearing is said too, unless it is one the
 * person just settled, which the dialog confirms itself. Sample content is counted apart from the problems and warnings:
 * a change in its count is said as what is left ("104 sample items left to replace or keep"), alone or after the counts
 * it changed with, and an all-clear says what is left of it. `quietSamples` is asked, with the new count, whether that
 * change is exactly what one of Project health's own keeps already said, so it is not said twice. The status bar
 * (`bar`) counts the warnings it shows, none of what it sets apart as review before publishing (#3763): that review is
 * said as it appears or clears, and while it remains an all-clear says it rather than "No problems".
 */
export function useHealthAnnouncement(quietConflicts: () => boolean, quietSamples?: (count: number) => boolean, bar = false): string {
  const health = useStore((s) => {
    const d = healthDiagnostics(s.snapshot?.state, s.snapshot?.diagnostics, s.keptSamples);
    const tallies = bar ? statusTallies(d, s.snapshot) : null;
    const conflicts = s.snapshot?.conflicts.length ?? 0;
    const info = runtimeInfo(s.runtime, s.previewIssue, s.frameReady);
    const broken = info.broken;
    // A project's first page is outlined on the canvas, which says it is opening: to the status bar that is a start,
    // quiet until the page is ready, never "paused" for the moment before the preview begins.
    const phase = s.openingPage ? 'starting' : info.phase;
    // Sample content is counted apart from the warnings.
    return [
      d.filter((x) => x.severity === 'error' && x.code !== 'CONFLICT').length +
        conflicts +
        (broken ? 1 : 0) +
        (s.snapshot?.saveFailure ? 1 : 0),
      (tallies
        ? tallies.warnings
        : splitWarnings(
            d.filter((x) => !isSampleFinding(x)),
            s.snapshot
          ).warnings.length) + (s.snapshot?.cloudCopies?.length ?? 0),
      conflicts,
      phase,
      d.filter(isSampleFinding).length,
      tallies?.review ? 1 : 0
    ].join(',');
  });
  const opened = health.split(',')[3];
  const recovering = useRef(opened === 'broken');
  const starting = useRef(opened === 'starting');
  return useTransitionAnnouncement(health, (prev, next) => {
    const [pe, pw, pc, pp, ps, pr] = prev.split(',');
    const [e, w, c, p, samples, r] = next.split(',');
    const review = r === '1';
    const counts = countsText(Number(e), Number(w));
    const left = Number(samples) ? `${plural(Number(samples), 'sample item')} left to replace or keep` : '';
    const quiet = samples !== ps && !!quietSamples?.(Number(samples));
    const sampleNews = samples !== ps && !quiet ? left || 'No sample content left' : '';
    // A turn of the preview that comes with a change in sample content says both.
    const andSamples = (said: string) => (sampleNews ? `${said}. ${sampleNews}` : said);
    if (p !== pp) {
      if (p === 'broken') {
        recovering.current = true;
        starting.current = false;
        return andSamples(`Preview problem. ${counts} in this project`);
      }
      if (p === 'starting') {
        starting.current = true;
        if (recovering.current) return andSamples('Restarting the preview');
      }
      // Recovering, the page is reloading: nothing is settled until it has loaded, so only a change in the project's
      // own counts (leaving out the preview's problem) is said meanwhile.
      if (p === 'opening' && recovering.current && Number(e) === Number(pe) - (pp === 'broken' ? 1 : 0) && w === pw && c === pc)
        return null;
      if (p === 'ready' && (recovering.current || starting.current)) {
        const again = recovering.current;
        recovering.current = starting.current = false;
        return andSamples(again ? `Preview working again${counts ? `. ${counts} in this project` : ''}` : 'Preview ready');
      }
      if (p === 'unavailable' || p === 'stopped') {
        recovering.current = starting.current = false;
        return andSamples(p === 'unavailable' ? 'Preview unavailable' : 'Preview paused');
      }
    }
    if (e === pe && w === pw && c === pc) {
      if (recovering.current) return null;
      // The status bar's review appearing or clearing, with nothing else changed.
      if (r !== pr && !sampleNews) return review ? 'Review before publishing' : counts ? `${counts} in this project` : 'No problems';
      return sampleNews || null;
    }
    if (c !== pc && Number(e) - Number(c) === Number(pe) - Number(pc) && w === pw && quietConflicts()) return null;
    // While a failed preview restarts, an all-clear waits for "Preview working again".
    if (!counts && recovering.current) return null;
    return counts
      ? `${counts} in this project${sampleNews ? `. ${sampleNews}` : ''}`
      : `${review ? 'Review before publishing' : 'No problems'}${left && !quiet ? `. ${left}` : ''}`;
  });
}

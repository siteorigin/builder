import type { RuntimeState } from '@shared/api';
import { keptPageFits, keptPlaceFits, type KeptFrame, type KeptPageInfo } from '@shared/kept-page';
import { PREVIEW_START_STEPS, type PreviewStartMark } from '@shared/preview-start';

/** What the canvas knows about a project's first page while it waits for it (Canvas). */
export interface FirstPageWait {
  /** This opening's first page has not been shown yet, and nothing has gone wrong with it: no page problem, no retry. */
  pending: boolean;
  runtime: RuntimeState['state'];
  /** The start, or the wait for it to begin, has run past what it usually takes (useSlowWait). */
  slow: boolean;
  /** The frame is given a page to load: a ready server and a route to show. */
  frameShown: boolean;
  frameReady: boolean;
  /** Editing, as a project opens: not Preview, nor a layout or a component shown in the page's place. */
  onPage: boolean;
  /**
   * A new project's page as its starter made it stands in for the first page (#3832): its website tools being set up
   * is part of the same wait, from the editor showing, rather than a card of its own.
   */
  standIn?: boolean;
}

/**
 * Whether the canvas outlines the project's first page: from the editor showing, through the preview starting, to the
 * page ready to edit, as one wait that continues the outline the window showed from the click (EditorSkeleton). A wait
 * with something to say keeps its card instead: the website tools being set up, a start running long, a stop, a page
 * that failed; so does one the author has moved on from, to Preview, a layout or Component Studio. A new project whose
 * starter's page stands in (#3832) is outlined through the setup of its website tools too, which then has no card.
 */
export function outlinesFirstPage(w: FirstPageWait): boolean {
  if (!w.pending || !w.onPage) return false;
  if (w.runtime === 'idle' || w.runtime === 'starting' || (w.standIn && w.runtime === 'preparing')) return !w.slow;
  return w.runtime === 'ready' && w.frameShown && !w.frameReady;
}

/**
 * Whether the canvas draws the picture kept of the first page from the project's last opening in the outline's place
 * (#1766): for exactly the wait the outline is drawn for, while the picture is decoded and the opening's snapshot names
 * it (made from the files the project holds now), while it fits the frame as the canvas draws it now, and while the
 * element the opening selects (`place`, its key, '' for none) is the one the page had when the project closed, shown
 * on its first screen: bringing it into view then moves nothing. Anything else (a first opening, nothing kept, a
 * guest's view, a frame of another size, zoom or scheme, a place below the first screen) keeps the outline, and any
 * wait with something to say keeps its card.
 */
export function showsKeptPage(
  w: FirstPageWait,
  kept: KeptPageInfo | null | undefined,
  now: KeptFrame | null,
  decoded: boolean,
  place: string
): boolean {
  return !!kept && !!now && decoded && outlinesFirstPage(w) && keptPageFits(kept, now) && keptPlaceFits(kept, place);
}

/**
 * Where the first page's wait has got to, as the canvas's progress shows it (#4403): setting up a new project's website
 * tools, the preview starting before its process speaks for it, each step its process reports (PREVIEW_START_STEPS),
 * then the page opening in the frame, which under the picture kept of it includes drawing its first screen (Canvas
 * `holdForFirstScreen`). In the order a wait passes through them; a start that skips a step passes over its place.
 */
export const STARTUP_PHASES = ['setup', 'starting', ...PREVIEW_START_STEPS, 'opening'] as const;
export type StartupPhase = (typeof STARTUP_PHASES)[number];

/** The progress shown for a first page's wait: its phase, in a few words, and how far along it is (short of 1, which
 *  is the page ready, when the progress has gone). */
export interface StartupProgress {
  phase: StartupPhase;
  label: string;
  done: number;
}

/**
 * How far along the bar is at the start of each phase: the share of a usual wait that has passed by then, from the
 * phases' measured lengths (a new project's on a warm machine: the website tools' setup and the native binaries most
 * of a second each, the home page's first compile and the page opening about half a second each, the rest a few dozen
 * to 150 ms). So the bar neither races through the quick steps nor sits still through the ones that take the time; on
 * a cold launch, loading the binaries and Vite can take far longer, and the sheen says it is still moving. Always
 * rising in the order a wait passes through them, never reaching the end: the page ready is the end.
 */
const PHASE_DONE: Record<StartupPhase, number> = {
  setup: 0.12,
  starting: 0.22,
  process: 0.27,
  natives: 0.33,
  loading: 0.46,
  creating: 0.51,
  listening: 0.56,
  'first-page': 0.62,
  opening: 0.85
};
/** A preview not asked for yet: before a new project's website tools are set up, so short of setting them up. */
const WAITING_DONE = 0.06;

/**
 * Each phase in the words the status bar uses for the same wait (StatusBar): the website tools being set up, the
 * preview starting through all its steps, and the page opening. The steps themselves pass too quickly to read (most
 * in well under half a second) and name the preview's machinery; the bar says they are moving, and a start that runs
 * long hands over to its card, which lists them (PreviewStatus).
 */
function phaseLabel(phase: StartupPhase, keptShown: boolean): string {
  if (phase === 'setup') return 'Setting up website tools';
  // Under the picture kept of the page, the page opening is part of the preview starting until the page takes over,
  // as the status bar says it (#1766).
  return phase === 'opening' && !keptShown ? 'Opening page' : 'Starting preview';
}

/**
 * The progress of the first page's wait, for exactly the wait the outline (or the picture standing in for it) is drawn
 * for, and null for any other: the page ready, a wait with something to say (its card), a later page. `steps` are the
 * start's own (RuntimeState `starting`): a start whose process has not reported one yet (started early, before the
 * opening took it over) is the start as a whole, never a step it may not have reached. `keptShown`: the picture kept
 * of the page stands in for it, so its opening is said as the preview starting.
 */
export function startupProgress(w: FirstPageWait, steps?: readonly PreviewStartMark[], keptShown = false): StartupProgress | null {
  if (!outlinesFirstPage(w)) return null;
  const last = w.runtime === 'starting' ? steps?.at(-1)?.step : undefined;
  const phase: StartupPhase =
    w.runtime === 'preparing'
      ? 'setup'
      : w.runtime === 'ready'
        ? 'opening'
        : last && PREVIEW_START_STEPS.includes(last)
          ? last
          : 'starting';
  return { phase, label: phaseLabel(phase, keptShown), done: w.runtime === 'idle' ? WAITING_DONE : PHASE_DONE[phase] };
}

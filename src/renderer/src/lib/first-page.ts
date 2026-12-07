import type { RuntimeState } from '@shared/api';
import { keptPageFits, keptPlaceFits, type KeptFrame, type KeptPageInfo } from '@shared/kept-page';
import { PREVIEW_START_LABELS, PREVIEW_START_STEPS, type PreviewStartMark } from '@shared/preview-start';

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
 * then the page opening in the frame, and, under the picture kept of it, the page drawing its first screen before it
 * takes the picture's place (Canvas `keptHolding`). In the order a wait passes through them.
 */
export const STARTUP_PHASES = ['setup', 'starting', ...PREVIEW_START_STEPS, 'opening', 'drawing'] as const;
export type StartupPhase = (typeof STARTUP_PHASES)[number];

/** The progress shown for a first page's wait: its phase, in a few words, and how far along it is (0 to 1). */
export interface StartupProgress {
  phase: StartupPhase;
  label: string;
  done: number;
}

/** What the wait's progress reads beyond the wait itself: the start's steps so far, and the kept picture's hold. */
export interface StartupDetail {
  /** The steps the start under way has begun (RuntimeState `starting`), none before its process speaks for it. */
  steps?: readonly PreviewStartMark[];
  /** The page said it is ready under the picture kept of it, which waits for its first screen to be drawn. */
  holding?: boolean;
}

/** Each phase in a few words: a step as the start's card lists it (PREVIEW_START_LABELS), the rest as the status bar says them. */
const PHASE_LABELS: Record<StartupPhase, string> = {
  setup: 'Setting up website tools',
  starting: 'Starting preview',
  ...PREVIEW_START_LABELS,
  opening: 'Opening page',
  drawing: 'Opening page'
};

/**
 * The progress of the first page's wait, for exactly the wait the outline (or the picture standing in for it) is drawn
 * for, and null for any other: the page ready, a wait with something to say (its card), a later page. A start whose
 * process has not reported a step yet (one started early, before the project opened, or not spoken for yet) is the
 * start as a whole, never a step it may not have reached.
 */
export function startupProgress(w: FirstPageWait, detail: StartupDetail = {}): StartupProgress | null {
  if (!outlinesFirstPage(w)) return null;
  const last = w.runtime === 'starting' ? detail.steps?.at(-1)?.step : undefined;
  const phase: StartupPhase =
    w.runtime === 'preparing'
      ? 'setup'
      : w.runtime === 'ready'
        ? detail.holding
          ? 'drawing'
          : 'opening'
        : last && PREVIEW_START_STEPS.includes(last)
          ? last
          : 'starting';
  return { phase, label: PHASE_LABELS[phase], done: (STARTUP_PHASES.indexOf(phase) + 1) / (STARTUP_PHASES.length + 1) };
}

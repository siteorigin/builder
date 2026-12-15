/**
 * The steps a preview start goes through (#3264), in order: the main process forks the preview's process, which then
 * loads the native binaries Vite loads (#3439: on macOS each one's first load waits on the system's security check),
 * loads the project's Vite, creates the dev server, starts it listening, and waits for the home page to answer
 * (src/runtime/worker.ts). Each step is reported as it begins, so the canvas can say which one a slow start is on and
 * that it is still moving, and a start that stops can say where.
 */
export const PREVIEW_START_STEPS = ['process', 'natives', 'loading', 'creating', 'listening', 'first-page'] as const;
export type PreviewStartStep = (typeof PREVIEW_START_STEPS)[number];

/** Each step as the canvas lists it. */
export const PREVIEW_START_LABELS: Record<PreviewStartStep, string> = {
  process: 'Starting the preview process',
  natives: 'Loading native binaries',
  loading: 'Loading Vite',
  creating: 'Creating the dev server',
  listening: 'Starting the dev server',
  'first-page': 'Waiting for the home page'
};

/** A step inside a sentence: “while loading Vite”. */
export function previewStepPhrase(step: PreviewStartStep): string {
  const label = PREVIEW_START_LABELS[step];
  return label.charAt(0).toLowerCase() + label.slice(1);
}

/** A step a start has begun, and when (epoch ms). */
export interface PreviewStartMark {
  step: PreviewStartStep;
  at: number;
}

/**
 * How long a start may stay on one step before it is taken as stuck. Only a step ending counts as progress (and, on
 * macOS, each native binary loaded): what the server prints does not, so a start that keeps printing but gets nowhere
 * still ends, and one that moves on is never given up on for its total time. A cold first launch can spend most of a
 * minute loading Vite alone, printing nothing (its native modules are scanned as they load). With one limit per step,
 * a start ends within that many limits.
 */
export const PREVIEW_STEP_LIMIT_MS = 120_000;

/**
 * How the start waits for the home page (src/runtime/preview-ready.ts): each request up to `requestMs`, so a slow first
 * compile is not cut off and asked for again and again; while the server has not answered at all, until `timeoutMs`;
 * and once it has answered, `answeredMs` to serve the page, so a page that answers with an error says so soon. The
 * last request may run `requestMs` past `timeoutMs`, and its check of the browser's routes a few seconds more: all of
 * it inside the step's own limit, so what it last got arrives before the start is taken as stuck.
 */
export const PREVIEW_FIRST_PAGE = { timeoutMs: PREVIEW_STEP_LIMIT_MS - 40_000, requestMs: 30_000, answeredMs: 20_000 };

/** A cold reload on Windows can take several seconds to fetch and hydrate a document even on loopback. */
export const PREVIEW_RELOAD_WAIT_MS = 4000;

/** A duration as the canvas and the details say it: “39 s”, “2 min 5 s”. */
export function formatStepTime(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
}

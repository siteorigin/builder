/**
 * A batch of component previews the main process shows and measures for the AI's inspect_component (#4297), step by
 * step, each frame in a hidden window of its own (main/component-inspection-window) rather than in the editor's window.
 * Pure but for what `deps` gives, so it is tested without Electron.
 */
import type {
  ComponentPreviewMeasure,
  ComponentPreviewResult,
  ComponentPreviewSpec,
  ComponentPreviewStep,
  PreparedComponentPreview
} from '@shared/component-preview';
import { acceptMessage, newSessionId, PROTOCOL, viewAfter, type BridgeMessage, type FrameView } from '@shared/bridge';
import { MEASURING_SESSION_PREFIX, withMeasuredScheme } from '@shared/measuring-frame';
import type { PaletteScheme } from '@shared/color-scheme';
import type { ComponentSurface } from './component-inspection-page';

/** How long one call's measurements may take before the cases not yet started are left for the next call. */
export const INSPECT_COMPONENT_BUDGET_MS = 90_000;
/** How long a component preview gets to load, and then to settle and be measured (as a page's measurement does). */
export const PREVIEW_LOAD_MS = 12000;
export const PREVIEW_MEASURE_MS = 8000;
/** How long the preview's files get to be prepared. */
export const PREVIEW_PREPARE_MS = 15000;
/** How long a frame's window gets to open and show its frame, and the frame to take a new width. */
export const WINDOW_OPEN_MS = 15000;
export const RESIZE_MS = 5000;
/**
 * The longest one step can take, every wait at its deadline: its window, its width, its files, its page and its
 * measurement. A batch past its budget starts no step, so it ends at most this long after it.
 */
export const STEP_MS = WINDOW_OPEN_MS + RESIZE_MS + PREVIEW_PREPARE_MS + PREVIEW_LOAD_MS + PREVIEW_MEASURE_MS;
/** The most steps a batch runs, and how many frames it may have open. */
export const MAX_STEPS = 50;
const MAX_FRAMES = 4;

export interface ComponentBatchDeps {
  /** The open project's revision, or null when none is open. */
  revision(): number | null;
  /** The preview's address while it is ready to serve pages, else null. */
  preview(): string | null;
  /** Whether the project the batch was asked for is still the one open. */
  current(): boolean;
  /** Prepare a preview's files (controller.prepareComponentPreview). */
  prepare(spec: ComponentPreviewSpec): Promise<PreparedComponentPreview>;
  /** Remove a prepared preview's files once nothing shows it. */
  release(key: string): void;
  /**
   * Open a frame in a window of its own, `width` CSS pixels wide (the widest its steps ask for), its first width
   * `first`, named `sessionId`, in `scheme`'s palette. `signal` ends: its window goes. `lost` is told when the window
   * is lost on its own (its renderer, or the window itself).
   */
  surface(
    opts: { width: number; first: number; scheme?: PaletteScheme; sessionId: string },
    signal: AbortSignal,
    lost: () => void
  ): Promise<ComponentSurface>;
  /** Ask each preview for how long it waited for its images and fonts, and the pictures it held (scripts/perf). */
  timing?: boolean;
  /** Each measurement's width and report as it came (scripts/perf), before what only timing asks for is taken out. */
  measured?(width: number, report: unknown): void;
}

interface PreviewState {
  key?: string;
  mounted?: boolean;
  error?: string;
  bounds?: ComponentPreviewResult['bounds'];
  text?: string;
}

/** A frame that shows one component on its own (see @shared/component-preview), shown and measured on request. */
interface ComponentFrame {
  /**
   * Show `spec` at `width` CSS pixels wide and measure it. Only what changed is redone: a new width is measured in
   * place, while new variants, sample values or project changes load a newly prepared preview. Calls run in turn.
   */
  update(spec: ComponentPreviewSpec, width: number, measure?: ComponentPreviewMeasure): Promise<ComponentPreviewResult>;
  /** Remove the frame, its window and the preview it shows; a call still running ends with an error. */
  dispose(): void;
}

/** A frame whose window is `maxWidth` CSS pixels wide (the widest of its steps). */
function componentFrame(deps: ComponentBatchDeps, maxWidth: number): ComponentFrame {
  const sessionId = MEASURING_SESSION_PREFIX + newSessionId();
  /** Ends with dispose, or once the window is lost: the window goes with it. */
  let windowStop: AbortController | null = null;
  let surface: ComponentSurface | null = null;
  /** Why the window went on its own, while a step is under way. */
  let lostWindow = false;
  let origin: string | null = null;
  /** The preview the frame shows, what it was made from (request, project revision, preview server) and its definition. */
  let shownKey: string | null = null;
  let shownFrom: string | null = null;
  let shownDefinition: string | undefined;
  /** Settles a preparation, or a window opening, still under way when the frame is removed. */
  let abandon: (() => void) | null = null;
  /** The address of the preview loading or shown, which the bridge's messages must come from. */
  let address: string | null = null;
  /** The load of `address` the frame reported: every later report must come from it. */
  let view: FrameView | null = null;
  let mountError: string | null = null;
  let disposed = false;
  let queue: Promise<unknown> = Promise.resolve();
  /** The one message being waited for: settled by it, by its deadline, or by dispose. */
  let waiting: { accept: (m: BridgeMessage) => boolean; done: (m: BridgeMessage | null) => void } | null = null;
  /** Stands in for the frame: the window's page passed on only what came from it. */
  const FRAME = { contentWindow: { postMessage() {} } };

  const onMsg = (from: string, data: unknown) => {
    const m = acceptMessage({ source: FRAME.contentWindow, origin: from, data }, FRAME, origin, sessionId, view);
    if (!m) return;
    // Only the load of the preview asked for counts (an earlier one in the same frame says nothing of it).
    if (m.type === 'ready' && (!address || (m.payload as { path?: unknown }).path !== address)) return;
    view = viewAfter(m, view);
    if (m.type === 'ready' && surface) {
      const state = (m.payload as { preview?: PreviewState }).preview;
      mountError = null;
      if (!state?.mounted) {
        shownFrom = null;
        mountError = state?.error ? `The component could not be shown: ${state.error}` : 'The component could not be shown.';
      } else {
        // Every document starts in Edit, including one Vite reloaded between two widths.
        void post(surface, 'mode', { mode: 'preview' }).catch(() => undefined);
      }
    }
    if (waiting?.accept(m)) waiting.done(m);
  };

  /** The window gone: everything it showed with it, so the next step opens another and loads its preview again. */
  const drop = () => {
    windowStop?.abort();
    windowStop = null;
    surface = null;
    shownFrom = null;
    address = null;
    view = null;
  };

  /** The next message `accept` takes, or null once `ms` pass (or the frame is removed, or its window lost). */
  const next = (accept: (m: BridgeMessage) => boolean, ms: number, start: () => Promise<void>) =>
    new Promise<BridgeMessage | null>((resolve) => {
      const timer = setTimeout(() => finish(null), ms);
      const finish = (m: BridgeMessage | null) => {
        clearTimeout(timer);
        if (waiting === entry) waiting = null;
        resolve(m);
      };
      const entry = { accept, done: finish };
      waiting?.done(null);
      waiting = entry;
      // A command the window could not carry out is waited out no longer.
      start().catch(() => finish(null));
    });

  /** Settle `p` with null once `ms` pass or the frame is removed (`late` then gets what it settles with). */
  const bounded = <T>(p: Promise<T>, ms: number, late: (v: T) => void) =>
    new Promise<T | null>((resolve) => {
      let settled = false;
      const finish = (v: T | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        abandon = null;
        resolve(v);
      };
      const timer = setTimeout(() => finish(null), ms);
      abandon = () => finish(null);
      p.then(
        (v) => (settled ? late(v) : finish(v)),
        () => finish(null)
      );
    });

  const release = (key: string | null) => {
    if (key) deps.release(key);
  };

  /** Prepare `spec`'s files, or null when that takes too long or the frame is removed meanwhile (a late key is released). */
  const prepare = (spec: ComponentPreviewSpec) =>
    bounded(
      deps.prepare(spec).catch((e: unknown): PreparedComponentPreview => ({
        ok: false,
        message: `The component preview could not be prepared: ${e instanceof Error ? e.message : String(e)}`
      })),
      PREVIEW_PREPARE_MS,
      (prepared) => {
        if (prepared.ok) release(prepared.key);
      }
    );

  /** The frame's window, opened when there is none: null when it could not be. */
  const open = async (width: number, scheme: PaletteScheme | undefined): Promise<ComponentSurface | null> => {
    if (surface) return surface;
    const stop = new AbortController();
    windowStop = stop;
    lostWindow = false;
    const opened = await bounded(
      deps.surface({ width: maxWidth, first: width, scheme, sessionId }, stop.signal, () => {
        if (windowStop !== stop) return;
        lostWindow = true;
        waiting?.done(null);
        // A preparation under way is waited for no longer: the step ends at once (a key that comes late is released).
        abandon?.();
        drop();
      }),
      // The window's own deadlines end it sooner; this one only keeps a window that never answers from holding the step.
      WINDOW_OPEN_MS,
      () => stop.abort()
    );
    if (!opened || stop.signal.aborted || windowStop !== stop) {
      stop.abort();
      if (windowStop === stop) windowStop = null;
      return null;
    }
    surface = opened;
    opened.listen(onMsg);
    return opened;
  };

  const post = (target: ComponentSurface, type: string, payload: unknown) =>
    target.post(
      { protocolVersion: PROTOCOL, sessionId, navigationId: view?.navigationId ?? '', revision: view?.revision ?? 0, type, payload },
      origin ?? ''
    );

  async function show(spec: ComponentPreviewSpec, width: number, measure?: ComponentPreviewMeasure): Promise<ComponentPreviewResult> {
    // A request names its own component: one that cannot be prepared is never reported as the one shown before.
    let definitionId: string | undefined;
    const fail = (error: string): ComponentPreviewResult => ({ state: 'error', error, width, ...(definitionId ? { definitionId } : {}) });
    const closed = () =>
      fail(lostWindow ? 'The component preview could not be shown: its window closed.' : 'The component preview was closed.');
    if (disposed) return fail('The component preview was closed.');
    const url = deps.preview();
    const revision = deps.revision();
    if (!url || revision === null) return fail('The preview is not running.');
    const scheme = measure?.scheme;
    const target = await open(width, scheme);
    if (disposed) return fail('The component preview was closed.');
    if (!target) return fail('The component preview could not be shown: its window did not open.');
    // A window that cannot take the width (a command it never answers) is done with: the next step opens another.
    if (
      !(await bounded(
        target.resize(width).then(() => true),
        RESIZE_MS,
        () => undefined
      ))
    ) {
      if (surface === target) {
        lostWindow = true;
        drop();
      }
      return closed();
    }
    const from = JSON.stringify([spec, revision, url]);
    if (from === shownFrom) definitionId = shownDefinition;
    else {
      const prepared = await prepare(spec);
      if (disposed || surface !== target) {
        if (prepared?.ok) release(prepared.key);
        return closed();
      }
      if (!prepared) return fail('Timed out preparing the component preview.');
      if (!prepared.ok) return fail(prepared.message);
      const previous = shownKey;
      shownKey = prepared.key;
      shownFrom = null;
      definitionId = shownDefinition = prepared.definitionId;
      origin = new URL(url).origin;
      address = prepared.path;
      view = null;
      const ready = await next(
        (m) => m.type === 'ready',
        PREVIEW_LOAD_MS,
        () =>
          // A window that cannot be pointed at the preview is done with, and so is what it showed: while it is still
          // this load's, never once a later step has moved the frame on.
          target.navigate(url + prepared.path).catch((e: unknown) => {
            if (surface === target && address === prepared.path) {
              lostWindow = true;
              drop();
            }
            throw e;
          })
      );
      // The frame no longer shows the one it showed before.
      release(previous);
      if (disposed || surface !== target) return closed();
      if (!ready) return fail('Timed out loading the component preview.');
      if (mountError) return fail(mountError);
      shownFrom = from;
    }
    // A reload interrupts an inspection. Ask the replacement document at the same width, with a fresh request
    // so a late answer cannot count, and only the time left of this step.
    const deadline = Date.now() + PREVIEW_MEASURE_MS;
    let measured: BridgeMessage | null = null;
    while (Date.now() < deadline) {
      const requestId = newSessionId();
      measured = await next(
        (m) => m.type === 'ready' || (m.type === 'inspectResult' && m.payload.requestId === requestId),
        deadline - Date.now(),
        () =>
          post(target, 'inspect', {
            requestId,
            width,
            animations: true,
            ...(measure?.readability ? { readability: true } : {}),
            ...(measure?.gaps ? { gaps: true } : {}),
            ...(deps.timing ? { timing: true } : {})
          })
      );
      if (disposed || surface !== target) return closed();
      if (mountError) return fail(mountError);
      if (measured?.type !== 'ready') break;
    }
    if (measured?.type !== 'inspectResult') return fail('Timed out measuring the component preview.');
    // Said in the palette it was measured in, and never in one it was not.
    const report = withMeasuredScheme((measured.payload as { report?: unknown }).report, scheme) as
      { preview?: PreviewState; error?: unknown } | undefined;
    if (typeof report?.error === 'string') return fail(report.error);
    // The pictures the preview held when it was measured (scripts/perf), kept out of the result.
    if (deps.timing && report && typeof report === 'object') {
      deps.measured?.(width, report);
      delete (report as { settled?: unknown }).settled;
      delete (report as { pictures?: unknown }).pictures;
    }
    const state = report?.preview;
    if (!state?.mounted) return fail('The component could not be shown.');
    return {
      state: 'ready',
      width,
      definitionId,
      bounds: state.bounds ?? null,
      text: typeof state.text === 'string' ? state.text : '',
      report
    };
  }

  return {
    update(spec, width, measure) {
      const run = queue.then(() => show(spec, width, measure));
      queue = run.catch(() => undefined);
      return run;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      waiting?.done(null);
      abandon?.();
      drop();
      release(shownKey);
      shownKey = null;
    }
  };
}

/** A step's frame (0 to 3, else 0) and width (200 to 4000 CSS pixels, else 1280). */
export function stepPlace(step: ComponentPreviewStep | null | undefined): { frame: number; width: number } {
  const frame = Number.isInteger(step?.frame) && step!.frame! >= 0 && step!.frame! < MAX_FRAMES ? step!.frame! : 0;
  const width = Number.isFinite(step?.width) ? Math.min(4000, Math.max(200, Math.round(step!.width))) : 1280;
  return { frame, width };
}

/**
 * Show components in isolated preview frames step by step and answer with what each frame reported. Every frame (and
 * its window) is removed afterwards. With `measure.budgetMs`, no step starts once that has passed: the answer then
 * ends with the last step started. A batch also stops when `signal` ends (a step under way then ends with an error),
 * or when the project it was asked for is no longer the one open. `measure.scheme` is the palette the whole batch is
 * shown in, as chosen when it was asked for.
 */
export async function runComponentBatch(
  req: { steps: ComponentPreviewStep[]; measure?: ComponentPreviewMeasure },
  deps: ComponentBatchDeps,
  signal: AbortSignal
): Promise<ComponentPreviewResult[]> {
  const frames = new Map<number, ComponentFrame>();
  const results: ComponentPreviewResult[] = [];
  const measure = req.measure && typeof req.measure === 'object' ? req.measure : undefined;
  const until = Number.isFinite(measure?.budgetMs) ? Date.now() + Math.max(0, measure!.budgetMs!) : Infinity;
  const steps = (Array.isArray(req.steps) ? req.steps : []).slice(0, MAX_STEPS);
  // Each frame's window is as wide as the widest of its steps, so every width is shown whole.
  const widest = new Map<number, number>();
  for (const step of steps) {
    const { frame, width } = stepPlace(step);
    widest.set(frame, Math.max(widest.get(frame) ?? 0, width));
  }
  // A step under way ends with an error rather than finishing for no one.
  const stop = () => {
    for (const f of frames.values()) f.dispose();
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    for (const step of steps) {
      if (signal.aborted || Date.now() > until || !deps.current()) break;
      const { frame: n, width } = stepPlace(step);
      let f = frames.get(n);
      if (!f) frames.set(n, (f = componentFrame(deps, widest.get(n) ?? width)));
      // A step that throws is answered as a failure, so the batch is always answered.
      results.push(
        await f.update(step.spec, width, measure).catch((e: unknown): ComponentPreviewResult => ({
          state: 'error',
          error: `The component preview failed: ${e instanceof Error ? e.message : String(e)}`,
          width
        }))
      );
    }
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
  return results;
}

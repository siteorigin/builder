/**
 * The AI's component inspections (#4297) in windows of their own that are never shown or focused (main/hidden-page),
 * rather than in frames of the editor's window: the editor's page does none of their work, and a batch runs while the
 * project's preview does, with or without an editor window. Each frame of a batch (main/component-inspection-batch) has
 * a window of its own for as long as the batch runs, destroyed with it: none is kept once the batch is answered. Each
 * window shows its frame in the app's own session, as the editor's frames were.
 */
import { session as electronSession, type BrowserWindow, type WebContents } from 'electron';
import { inHiddenPage } from './hidden-page';
import { openComponentSurface, type ComponentSurface } from './component-inspection-page';
import { runComponentBatch, type ComponentBatchDeps } from './component-inspection-batch';
import type { ComponentPreviewMeasure, ComponentPreviewResult, ComponentPreviewStep } from '@shared/component-preview';

/** The height every frame is shown at, as the editor's measuring frames had it. */
const HEIGHT = 900;

export interface ComponentInspectorOptions extends Omit<ComponentBatchDeps, 'surface' | 'current'> {
  /** The empty page on the editor's origin a frame is shown in (renderer/public/measure.html). */
  host(): string;
  /** Whether the editor shows its previews with reduced motion (#3491): components are measured so too. */
  reduceMotion(): boolean;
  /** The rules for where each window's frames may go, set once on each new window. */
  guard(wc: WebContents): void;
}

export interface ComponentInspector {
  /**
   * Run a batch of steps (main/component-inspection-batch runComponentBatch); `signal` calls it off, its windows with
   * it, as does the project `current` says is the one asked for no longer being open.
   */
  run(
    req: { steps: ComponentPreviewStep[]; measure?: ComponentPreviewMeasure },
    signal: AbortSignal,
    current: () => boolean
  ): Promise<ComponentPreviewResult[]>;
  /** Call off every batch under way, and destroy every window. */
  dispose(): void;
  /** How many windows are open now (tests). */
  readonly windows: number;
}

export function createComponentInspector(opts: ComponentInspectorOptions): ComponentInspector {
  const open = new Set<BrowserWindow>();
  /** Ends with dispose: every batch under way then. */
  let ending = new AbortController();

  /**
   * A frame in a window of its own, until `signal` ends or the window is lost (`lost` is told then), with reduced motion
   * as the batch was asked with it, so every step of a batch is measured alike.
   */
  const surface =
    (reduceMotion: boolean): ComponentBatchDeps['surface'] =>
    (frame, signal, lost) =>
      new Promise<ComponentSurface>((resolve, reject) => {
        let given = false;
        void inHiddenPage(
          { session: electronSession.defaultSession, width: frame.width, height: HEIGHT, signal, open, guard: opts.guard },
          async (page, gone) => {
            const s = await openComponentSurface(
              page,
              { host: opts.host(), width: frame.first, scheme: frame.scheme, reduceMotion, sessionId: frame.sessionId },
              gone
            );
            given = true;
            resolve(s);
            // The window is the frame's until the batch is done with it, or it is lost.
            await new Promise<void>((done) => (gone.aborted ? done() : gone.addEventListener('abort', () => done(), { once: true })));
          }
        ).then(
          (outcome) => {
            if (!given) {
              reject(
                new Error(outcome.ok ? 'its window closed' : outcome.why === 'threw' ? String(outcome.error) : 'its window did not open')
              );
              return;
            }
            // Ended on its own rather than by the batch: the frame is told, so the step under way stops waiting on it.
            if (!signal.aborted) lost();
          },
          (e: unknown) => (given ? lost() : reject(e instanceof Error ? e : new Error(String(e))))
        );
      });

  return {
    run(req, signal, current) {
      const stop = AbortSignal.any([signal, ending.signal]);
      return runComponentBatch(
        req,
        {
          revision: opts.revision,
          preview: opts.preview,
          prepare: opts.prepare,
          release: opts.release,
          get timing() {
            return opts.timing;
          },
          measured: opts.measured,
          current,
          surface: surface(opts.reduceMotion())
        },
        stop
      );
    },
    dispose() {
      ending.abort();
      ending = new AbortController();
      for (const w of open) if (!w.isDestroyed()) w.destroy();
      open.clear();
    },
    get windows() {
      return open.size;
    }
  };
}

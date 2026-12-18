/**
 * What the assistant asks of the open project's preview: its controls, a layout inspection, a component's preview.
 */
import { perf } from '../perf';
import type { InspectLayoutOptions } from '@shared/api';
import type { ComponentPreviewStep, ComponentPreviewMeasure, ComponentPreviewResult } from '@shared/component-preview';
import type { PreviewControlResult, PreviewControlSettings, PreviewControlRequest } from '@shared/preview-control';
import { STEP_MS } from '../component-inspection-batch';
import { measureWhenPublished } from '../layout-inspection';
import { win } from './state';
import { controller } from './services';
import { layoutInspector, inspectionScheme, componentInspector } from './inspection';

/**
 * The longest a page check (or a component preview) waits for the preview to publish the change it is about: past that
 * it is a check that could not run, never one of the page from before the change.
 */
const PUBLISH_WAIT_MS = 5000;

/** The revision the preview serves (null without one), once it has published it; `caughtUp` false when it did not in time. */
async function publishedPreview(): Promise<{ previewRevision: number | null; caughtUp: boolean }> {
  const previewRevision = await controller.previewRevision();
  return { previewRevision, caughtUp: previewRevision === null || (await controller.previewPublished(previewRevision, PUBLISH_WAIT_MS)) };
}
export const pendingPreviewControls = new Map<string, (result: unknown) => void>();
/** How long set_preview waits for the editor's answer. */
const PREVIEW_CONTROL_MS = 10000;
/** The editor's answer as set_preview takes it: one of the two shapes it has, or an error. */
function previewControlAnswer(r: unknown): PreviewControlResult {
  const o = (r ?? null) as Record<string, unknown> | null;
  if (o && typeof o === 'object' && typeof o.error === 'string') return { error: o.error };
  const now = o?.now as Record<string, unknown> | undefined;
  if (
    o &&
    typeof o === 'object' &&
    now &&
    typeof now === 'object' &&
    typeof now.width === 'number' &&
    typeof now.mode === 'string' &&
    Array.isArray(o.changed) &&
    Array.isArray(o.refused)
  )
    return o as unknown as PreviewControlResult;
  return { error: 'The editor gave no answer.' };
}

/**
 * Change the editor's preview controls for the assistant's set_preview (#1405), and give back what they show after:
 * the editor applies it as its toolbar would, only while it shows opening `workspaceKey` of the project (the run's).
 * `signal` stops waiting (the run was stopped); a window that has gone or does not answer is an error, never a change
 * reported as made.
 */
export function controlPreview(
  settings: PreviewControlSettings,
  workspaceKey: string,
  signal?: AbortSignal
): Promise<PreviewControlResult> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve({ error: 'Stopped.' });
    if (!win || win.isDestroyed()) return resolve({ error: 'The editor window is closed.' });
    const requestId = Math.random().toString(36).slice(2);
    const settle = (result: PreviewControlResult) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      pendingPreviewControls.delete(requestId);
      resolve(result);
    };
    const onAbort = () => settle({ error: 'Stopped.' });
    const timer = setTimeout(() => settle({ error: 'The editor did not respond in time.' }), PREVIEW_CONTROL_MS);
    signal?.addEventListener('abort', onAbort, { once: true });
    pendingPreviewControls.set(requestId, (r) => settle(previewControlAnswer(r)));
    try {
      controller.send('preview-control:request', {
        requestId,
        deadline: Date.now() + PREVIEW_CONTROL_MS,
        ...settings,
        workspaceKey
      } satisfies PreviewControlRequest);
    } catch (e) {
      settle({ error: e instanceof Error ? e.message : String(e) });
    }
  });
}

/**
 * Measure a page for the AI at `width` CSS px, in a hidden window of the main process's own (layoutInspector). A report
 * says which project revision the preview served when the page was loaded for it (`previewRevision`). `targets`: measure
 * only these elements; `focus`: only findings on these elements are listed. `cancel` calls the check off.
 */
export function inspectLayout(
  pageId: string,
  width: number,
  opts: InspectLayoutOptions = {},
  live: () => boolean = () => true,
  cancel?: AbortSignal
): Promise<unknown> {
  const requestId = Math.random().toString(36).slice(2);
  // One measurement, from the request to its answer (scripts/perf: the ai scenario); each load of it is marked by `req`.
  const end = perf.on ? perf.span('ai.inspect', { req: requestId, width, revision: controller.session?.revision ?? null }) : null;
  // The deadline covers waiting for a window to be free too, and then for a private copy of the project to catch up.
  // Measured only while the project it was asked of is still the one open (`live`), once a window is free and the
  // preview has caught up: a project that closed meanwhile has no page of its loaded.
  const published = async () => {
    const r = await publishedPreview();
    if (!live()) throw new Error(RUN_PROJECT_GONE);
    return r;
  };
  const answer = measureWhenPublished(
    published,
    (signal, admitted) =>
      layoutInspector.inspect(
        {
          requestId,
          pageId,
          width,
          ...(opts.targets ? { targets: opts.targets } : {}),
          ...(opts.markup && opts.targets ? { markup: true } : {}),
          ...(opts.focus ? { focus: opts.focus } : {}),
          ...(opts.scheme ? { scheme: opts.scheme } : {})
        },
        signal,
        admitted
      ),
    undefined,
    cancel
  );
  if (end)
    answer.then(
      (r) => end({ ok: !!r && typeof r === 'object' && !(r as { error?: unknown }).error }),
      () => end({ ok: false })
    );
  return answer;
}

/**
 * Show components in isolated preview frames, step by step (see ComponentPreviewStep), each frame in a hidden window of
 * the main process's own (componentInspector, #4297), and give back what each frame reported. `measure` adds checks and
 * a time budget; `signal` stops waiting for the answer (with no results) and calls the batch off, as running out of
 * time does. The batch is shown in one palette, chosen as it is asked for (#2001), and is for the project open then:
 * it stops once that project is no longer the one open.
 */
export function previewComponents(
  steps: ComponentPreviewStep[],
  measure?: ComponentPreviewMeasure,
  signal?: AbortSignal
): Promise<ComponentPreviewResult[]> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return resolve([]);
    // The project open now, and this opening of it: a project closing has no opening any more.
    const opening = controller.session;
    const openingKey = controller.openingKey;
    const stop = new AbortController();
    let settled = false;
    const settle = () => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      return true;
    };
    const onAbort = () => {
      if (!settle()) return;
      stop.abort();
      resolve([]);
    };
    const timer = setTimeout(
      () => {
        if (!settle()) return;
        stop.abort();
        reject(new Error('The preview did not respond in time.'));
      },
      // A step may wait for its window, its files, its page and its measurement (STEP_MS), and the batch first for the
      // preview to publish; a budgeted batch starts none after its budget, so it ends at most one step later.
      PUBLISH_WAIT_MS + (measure?.budgetMs !== undefined ? measure.budgetMs + STEP_MS : STEP_MS * Math.max(1, steps.length))
    );
    signal?.addEventListener('abort', onAbort, { once: true });
    const current = () => !!opening && !!openingKey && controller.session === opening && controller.openingKey === openingKey;
    // Shown once the preview has published what the components are shown with (the site's styles among it).
    publishedPreview().then(
      ({ caughtUp }) => {
        // Answered meanwhile: stopped, or out of time.
        if (settled) return;
        if (!current()) {
          settle();
          return resolve([]);
        }
        if (!caughtUp) {
          settle();
          return resolve(
            steps.map((s): ComponentPreviewResult => ({
              state: 'error',
              error: 'The preview has not caught up with the latest changes.',
              width: Number.isFinite(s?.width) ? s.width : 1280
            }))
          );
        }
        const asked = measure && typeof measure === 'object' ? measure : undefined;
        // One palette for the whole batch, set on its frames before they load (#2001).
        const scheme = inspectionScheme(asked?.scheme);
        componentInspector.run({ steps, ...(asked || scheme ? { measure: { ...asked, scheme } } : {}) }, stop.signal, current).then(
          (results) => {
            if (settle()) resolve(results);
          },
          (e: unknown) => {
            if (settle()) reject(e instanceof Error ? e : new Error(String(e)));
          }
        );
      },
      () => {
        if (settle()) resolve([]);
      }
    );
  });
}

/** What a run's preview steps hear once the project it was admitted in is no longer the one open. */
export const RUN_PROJECT_GONE = 'The project this request was working on is no longer open.';

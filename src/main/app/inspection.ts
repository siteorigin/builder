/**
 * The hidden windows that look at a page: thumbnails, checks, layout and component inspections, and kept pages.
 */
import { nativeTheme, app } from 'electron';
import type { WebContents } from 'electron';
import { join } from 'node:path';
import { perf } from '../perf';
import { measuringScheme } from '@shared/measuring-frame';
import { hasDarkPalette } from '@shared/color-scheme';
import { installedCatalogue } from '../packs/installed';
import { toolsChecker } from '../runtime/tools-process';
import { leavesComponentPreview, playerFrameAllowed, previewNavigationAllowed as navigationAllowed } from '../player-frames';
import { createThumbCapturer } from '../thumb-capture';
import { createReviewShooter } from '../review-capture';
import { createKeptPageCamera } from '../kept-page-capture';
import { createMotionChecker } from '../motion-check-window';
import { createLayoutInspector } from '../layout-inspection-window';
import { createComponentInspector } from '../component-inspection-window';
import { KeptPageStore } from '../kept-page-store';
import { buildIdentity } from '../kept-page-inputs';
import { createPageChecker } from '../page-check-window';
import { createWebsiteInspector } from '../website-inspection-window';
import { win, canvasScheme, motionPreviews, setCanvasScheme } from './state';
import { isEditorUrl, editorUrl, BUILD } from './launch';
import { controller } from './services';

/** Photographs component previews for Insert's thumbnails, in a hidden window of its own, while the editor is open. */
export const thumbCapturer = createThumbCapturer();
controller.thumbCapture = (server, path, frame) =>
  win && !win.isDestroyed()
    ? thumbCapturer.capture(server, path, frame)
    : Promise.resolve({ ok: false as const, message: 'The editor is closed.', transient: true });
/** Photographs the pages of a review edition (#1133), each in a hidden window of its own, while the editor is open. */
export const reviewShooter = createReviewShooter();
controller.reviewShoot = (url, width, signal) =>
  win && !win.isDestroyed()
    ? reviewShooter.shoot(url, width, signal)
    : Promise.resolve({ ok: false as const, reason: 'failed' as const, detail: 'The editor is closed.' });
/** Opens each page of a website export as a visitor's browser does (#1534), each in a hidden window of its own, while the editor is open. */
export const pageChecker = createPageChecker();
controller.pageCheck = (url, signal, measureUntil, status, cookie) =>
  win && !win.isDestroyed()
    ? pageChecker.check(url, signal, measureUntil, status, cookie)
    : Promise.resolve({ status: 'unchecked' as const, detail: 'The editor is closed.' });
/** Opens a public website the author named for the AI assistant to read its design (#3273), in a hidden window of its own. */
export const websiteInspector = createWebsiteInspector({
  site: () => controller.session?.state.site,
  collections: () => controller.session?.state.collections
});
/** Pictures each project's page for its next opening (#1766), in a hidden window of its own, kept in the app's data folder. */
export const keptCamera = createKeptPageCamera();
/** Loads a page the AI's changed code component shows, with motion and with reduced motion (#3512), in a hidden window of its own. */
export const motionChecker = createMotionChecker();
/**
 * Measures the AI's layout checks of the project's pages (#4279), each in a hidden window of its own, in a frame of the
 * editor's own empty page as the editor's measuring frames were: the preview's page in the palette the canvas shows, with
 * reduced motion when the canvas has it, its frames kept to where the canvas's may go.
 */
/** The palette the AI's checks show the project's pages and components in: the one asked for, else the canvas's. */
export const inspectionScheme = (requested: unknown) =>
  measuringScheme(requested, hasDarkPalette(controller.session?.state.tokens), canvasScheme, nativeTheme.shouldUseDarkColors);
/** Whether the editor shows its previews with reduced motion (#3491): the AI's checks measure them so too. */
const inspectionReducedMotion = () => !!win && !win.isDestroyed() && !!motionPreviews.get(win.webContents)?.isOn();
/**
 * Where the frames of the AI's hidden measuring windows may go (#4279, #4297), as the editor's own frames may: only to
 * the preview (a video section's player or a map inside it, as on the canvas), never away from a component's preview.
 */
function guardInspectionWindow(wc: WebContents) {
  wc.on('will-frame-navigate', (e) => {
    if (e.isMainFrame) return;
    const preview = controller.previewServerUrl();
    // A component's preview stays on its component: a link or form its code follows would replace it (#4297).
    if (leavesComponentPreview(e.url, e.frame, e.initiator, wc.mainFrame, preview)) return e.preventDefault();
    // A video section's player or a map, which a press of Play or Show map adds to the page, as on the canvas.
    if (playerFrameAllowed(e.url, e.frame, wc.mainFrame, preview)) return;
    if (!navigationAllowed(e.url, preview)) e.preventDefault();
  });
  // A server-side redirect is a navigation too: the preview cannot bounce a frame to another origin.
  wc.on('will-redirect', (e) => {
    if (e.isMainFrame ? !isEditorUrl(e.url) : !navigationAllowed(e.url, controller.previewServerUrl())) e.preventDefault();
  });
}
export const layoutInspector = createLayoutInspector({
  state: () => controller.session?.state,
  preview: () => controller.previewServerUrl(),
  scheme: inspectionScheme,
  host: () => new URL('measure.html', editorUrl()).href,
  reduceMotion: inspectionReducedMotion,
  guard: guardInspectionWindow,
  get timing() {
    return perf.on;
  },
  // Each load of a measurement, by the request it is for (scripts/perf: the ai scenario): how long the page waited for
  // its images, fonts and a frame before it was measured, and the pictures it held then.
  mark: (name, load, report) => {
    if (!perf.on) return;
    const at = { req: load.requestId, attempt: load.attempt };
    if (name !== 'inspect.done') return perf.mark(name, at);
    const waited = (report as { settled?: Record<string, unknown> } | null)?.settled;
    const ms = (k: string) => (typeof waited?.[k] === 'number' ? (waited[k] as number) : null);
    const held = (report as { pictures?: { pictures?: unknown; pixels?: unknown } } | null)?.pictures;
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    perf.mark(name, {
      ...at,
      images: ms('images'),
      fonts: ms('fonts'),
      frame: ms('frame'),
      pictures: n(held?.pictures),
      pixels: n(held?.pixels)
    });
  }
});
/**
 * Shows and measures the AI's component inspections (#4297), each frame of a batch in a hidden window of its own, in a
 * frame of the editor's own empty page as the editor's measuring frames were: the component's isolated preview, in the
 * batch's palette, with reduced motion when the canvas has it, its frames kept to where the canvas's may go.
 */
export const componentInspector = createComponentInspector({
  revision: () => controller.session?.revision ?? null,
  preview: () => controller.previewServerUrl(),
  prepare: (spec) => controller.prepareComponentPreview(spec),
  release: (key) => void controller.releaseComponentPreview(key).catch(() => undefined),
  host: () => new URL('measure.html', editorUrl()).href,
  reduceMotion: inspectionReducedMotion,
  guard: guardInspectionWindow,
  get timing() {
    return perf.on;
  },
  // The pictures each measurement's preview held (scripts/perf: the previewImages scenario).
  measured: (width, report) => {
    const held = (report as { pictures?: { pictures?: unknown; pixels?: unknown } } | null)?.pictures;
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    perf.mark('componentPreview.measured', { width, pictures: n(held?.pictures), pixels: n(held?.pixels) });
  }
});
controller.keepPages({
  store: new KeptPageStore(join(app.getPath('userData'), 'kept-pages')),
  shoot: (server, route, frame, signal, headers) =>
    win && !win.isDestroyed()
      ? keptCamera.shoot(server, route, frame, signal, headers)
      : Promise.resolve({ ok: false as const, why: 'The editor is closed.' }),
  build: () =>
    buildIdentity(
      app.getVersion(),
      BUILD.commit,
      BUILD.builtAt,
      installedCatalogue().packs.map((p) => ({ id: p.id, version: p.version, digest: p.digest ?? '-' }))
    )
});
// The hidden windows belong to the project's previews: they close with the project, not only with the editor.
controller.onSessionClosed = () => {
  // The next project's preview starts as this computer's setting says, before its first frame can be told otherwise (#3491).
  if (win && !win.isDestroyed()) void motionPreviews.get(win.webContents)?.set(false);
  keptCamera.dispose();
  motionChecker.dispose();
  thumbCapturer.dispose();
  reviewShooter.dispose();
  pageChecker.dispose();
  websiteInspector.dispose();
  layoutInspector.dispose();
  componentInspector.dispose();
  // The next project's canvas says its own palette as it opens.
  setCanvasScheme('system');
  toolsChecker.release();
};

/**
 * One load of a page of the preview measured for the AI's layout check (#4279), in a hidden window of its own
 * (main/layout-inspection-window). The window shows the editor's own empty page (measure.html, on the editor's origin)
 * and, in it, the page in a frame exactly as the editor's measuring frames showed it: the width asked for, 900px tall,
 * in the palette asked for (measuringFrameStyle), named as a measuring frame so its bridge never speaks for the canvas.
 * It is a frame of the preview under the editor's own site, so what the canvas stored there is the page's too.
 *
 * The page's bridge answers its frame's parent, as it answers the editor. The parent passes each message from the frame
 * (checked to come from it, from the preview's origin) on to this process through a DevTools binding, and the commands
 * go to the frame through the same session. The palette the page is shown in, and reduced motion when the editor has it
 * on (#3491), are told to the frame before any of its scripts run, as the editor's own frames are told reduced motion
 * (main/reduced-motion-preview): what the page reads of the device is then the palette asked for, however the frame's
 * own colour scheme reaches it.
 */
import type { CdpPage } from './review-shot';
import { acceptMessage, PROTOCOL, viewAfter, type FrameView } from '@shared/bridge';
import { measuringFrameStyle, withMeasuredScheme } from '@shared/measuring-frame';
import type { PaletteScheme } from '@shared/color-scheme';

/** How long the page gets to load and say it is ready, and then to settle and be measured (as in the editor). */
export const LOAD_MS = 12000;
export const MEASURE_MS = 8000;
/** The binding the window's page passes the frame's messages on through. */
const RELAY = '__siteoriginMeasured';
/** Every frame in a process of its own is held at its start until it is told what the page is to read of the device. */
const FOLLOW = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };

/** What the page reads of the device: the palette asked for, and reduced motion when asked. */
function mediaOf(load: LayoutPageLoad): Array<{ name: string; value: string }> {
  return [
    ...(load.scheme ? [{ name: 'prefers-color-scheme', value: load.scheme }] : []),
    ...(load.reduceMotion ? [{ name: 'prefers-reduced-motion', value: 'reduce' }] : [])
  ];
}

export interface LayoutPageLoad {
  /** The empty page on the editor's origin that holds the frame. */
  host: string;
  /** The page's address on the preview. */
  url: string;
  width: number;
  /** The palette the page is shown in; none on a site with one palette. */
  scheme?: PaletteScheme;
  /** Show the page as a visitor who asks for reduced motion sees it. */
  reduceMotion?: boolean;
  /** The frame's name and its bridge's session: a measuring frame's (MEASURING_SESSION_PREFIX), new for each load. */
  sessionId: string;
  requestId: string;
  /** The inspect command's payload, made once the page is ready: elements asked for are found against the project then. */
  command: () => Record<string, unknown>;
  /** Timing marks (scripts/perf): the frame given its page, and the page ready. */
  onLoad?: () => void;
  onReady?: () => void;
}

/** The page's report (or why there is none), and whether the page answered: a window it never answered in is not kept. */
export interface LayoutPageResult {
  report: unknown;
  answered: boolean;
}

/** Stands in for the frame: the window's page checked that each message it passes on came from it. */
const FRAME = { contentWindow: { postMessage() {} } };

/** What the window's page runs to show `load` in its frame, passing the frame's messages on. */
function hostScript(load: LayoutPageLoad, origin: string): string {
  const style = measuringFrameStyle(load.width, load.scheme);
  return `(() => {
  const frame = document.createElement('iframe');
  frame.name = ${JSON.stringify(load.sessionId)};
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.inert = true;
  Object.assign(frame.style, ${JSON.stringify(style)});
  const origin = ${JSON.stringify(origin)};
  const relay = ${RELAY};
  addEventListener('message', (e) => {
    if (e.source !== frame.contentWindow || e.origin !== origin) return;
    let text;
    try {
      text = JSON.stringify(e.data);
    } catch {
      return;
    }
    if (typeof text === 'string') relay(text);
  });
  window.__siteoriginPost = (m) => frame.contentWindow && frame.contentWindow.postMessage(m, origin);
  frame.src = ${JSON.stringify(load.url)};
  document.body.appendChild(frame);
  return true;
})()`;
}

/**
 * Load `load.url` in a measuring frame of the window `page` is the DevTools session of, and measure it as the editor
 * did: once its bridge says the page is ready, it is shown as visitors see it and asked to measure. Answered with the
 * report the bridge sent for this request from the load it last reported, or with an error once the load (LOAD_MS) or
 * the measurement (MEASURE_MS) takes too long, or `signal` ends. Said in the palette it was measured in, and never in
 * one it was not (withMeasuredScheme).
 */
export async function measureLayoutPage(page: CdpPage, load: LayoutPageLoad, signal: AbortSignal): Promise<LayoutPageResult> {
  const origin = new URL(load.url).origin;
  const media = { features: mediaOf(load) };
  let view: FrameView | null = null;
  let finished = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let hostLoaded: (() => void) | null = null;
  let settle: (r: LayoutPageResult) => void = () => undefined;
  const result = new Promise<LayoutPageResult>((resolve) => (settle = resolve));
  const finish = (report: unknown, answered = false) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    hostLoaded?.();
    settle({ report: withMeasuredScheme(report, load.scheme), answered });
  };
  const deadline = (ms: number, error: string) => {
    clearTimeout(timer);
    timer = setTimeout(() => finish({ error }), ms);
  };
  const fail = (e: unknown) => finish({ error: `The page could not be measured: ${e instanceof Error ? e.message : String(e)}` });
  /** Send commands to the frame, stamped with the load and revision it last reported (as postToFrame does). */
  const post = (...messages: Array<{ type: string; payload: unknown }>) => {
    const stamped = messages.map(({ type, payload }) => ({
      protocolVersion: PROTOCOL,
      sessionId: load.sessionId,
      navigationId: view?.navigationId ?? '',
      revision: view?.revision ?? 0,
      type,
      payload
    }));
    page
      .send('Runtime.evaluate', { expression: `${JSON.stringify(stamped)}.forEach((m) => window.__siteoriginPost(m))` })
      .catch(fail);
  };
  const onEvent = (method: string, params: Record<string, unknown>, sessionId?: string) => {
    if (finished) return;
    if (method === 'Target.attachedToTarget' && !sessionId) {
      const child = params.sessionId;
      if (typeof child !== 'string') return;
      const type = (params.targetInfo as { type?: unknown } | undefined)?.type;
      // Each frame of another process is told before it runs anything, then let go whatever became of that.
      void (type === 'iframe' ? page.send('Emulation.setEmulatedMedia', media, child) : Promise.resolve())
        .catch(() => undefined)
        .then(() => page.send('Runtime.runIfWaitingForDebugger', {}, child))
        .catch(() => undefined);
      return;
    }
    if (sessionId) return;
    if (method === 'Page.loadEventFired') return void hostLoaded?.();
    if (method !== 'Runtime.bindingCalled' || params.name !== RELAY || typeof params.payload !== 'string') return;
    let data: unknown;
    try {
      data = JSON.parse(params.payload);
    } catch {
      return;
    }
    // The window's page passed on only what came from the frame, from the preview's origin.
    const m = acceptMessage({ source: FRAME.contentWindow, origin, data }, FRAME, origin, load.sessionId, view);
    if (!m) return;
    view = viewAfter(m, view);
    if (m.type === 'ready') {
      load.onReady?.();
      // The frame waits (up to 4s) for fonts and images itself, and up to 2.5s more to request again images that showed
      // nothing, before measuring; loading and measuring get separate deadlines.
      deadline(MEASURE_MS, 'Timed out measuring the page.');
      post({ type: 'mode', payload: { mode: 'preview' } }, { type: 'inspect', payload: load.command() });
    } else if (m.type === 'inspectResult' && (m.payload as { requestId?: unknown }).requestId === load.requestId)
      finish((m.payload as { report: unknown }).report, true);
  };
  const stopListening = page.listen(onEvent);
  const onAbort = () => finish({ error: 'The page could not be measured: the check was stopped.' });
  if (signal.aborted) onAbort();
  else signal.addEventListener('abort', onAbort, { once: true });
  deadline(LOAD_MS, 'Timed out loading the page.');
  try {
    if (!finished) {
      await page.send('Page.enable');
      await page.send('Runtime.enable');
      if (media.features.length) {
        // The window's own page too, for a frame that shares its process.
        await page.send('Emulation.setEmulatedMedia', media);
        await page.send('Target.setAutoAttach', FOLLOW);
      }
      const opened = new Promise<void>((resolve) => (hostLoaded = resolve));
      const nav = (await page.send('Page.navigate', { url: load.host })) as { errorText?: string };
      if (nav.errorText) throw new Error(`its window could not open its page (${nav.errorText})`);
      await opened;
    }
    if (!finished) {
      // Added once the window's page has loaded, so it is on that page for certain.
      await page.send('Runtime.addBinding', { name: RELAY });
      const r = (await page.send('Runtime.evaluate', { expression: hostScript(load, origin), returnByValue: true })) as {
        result?: { value?: unknown };
        exceptionDetails?: { text?: string };
      };
      if (r.exceptionDetails || r.result?.value !== true) throw new Error('its window could not show the page');
      if (!finished) load.onLoad?.();
    }
  } catch (e) {
    fail(e);
  }
  try {
    return await result;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
    stopListening();
  }
}

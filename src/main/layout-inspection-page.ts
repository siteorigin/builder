/**
 * One load of a page of the preview measured for the AI's layout check (#4279), in a hidden window of its own
 * (main/layout-inspection-window). The window shows the editor's own empty page (measure.html, on the editor's origin)
 * and, in it, the page in a frame exactly as the editor's measuring frames showed it: the width asked for, 900px tall,
 * in the palette asked for (measuringFrameStyle), named as a measuring frame so its bridge never speaks for the canvas.
 * It is a frame of the preview under the editor's own site, so what the canvas stored there is the page's too.
 *
 * The page's bridge answers its frame's parent, as it answers the editor. A script of this process's own, in a world of
 * its own on the window's page (no script of a page can reach it), passes each message from the frame (checked to come
 * from it, from the preview's origin, and no longer than the bridge takes) on through a DevTools binding only that world
 * has, and sends the commands to the frame. The palette the page is shown in, and reduced motion when the editor has it
 * on (#3491), are told to the frame and every frame in it before any of its scripts run, as the editor's own frames are
 * told reduced motion (main/reduced-motion-preview): what the page reads of the device is then the palette asked for,
 * however the frame's own colour scheme reaches it.
 */
import type { CdpPage } from './review-shot';
import { acceptMessage, MAX_MESSAGE_CHARS, PROTOCOL, viewAfter, type FrameView } from '@shared/bridge';
import { measuringFrameStyle, withMeasuredScheme } from '@shared/measuring-frame';
import type { PaletteScheme } from '@shared/color-scheme';

/** How long the page gets to load and say it is ready, and then to settle and be measured (as in the editor). */
export const LOAD_MS = 12000;
export const MEASURE_MS = 8000;
/** The binding the frame's messages are passed on through, and the world on the window's page that alone has it. */
const RELAY = '__siteoriginMeasured';
const WORLD = 'siteorigin-measure';
/** Every frame in a process of its own is held at its start until it is told what the page is to read of the device. */
const FOLLOW = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
/** How long a frame held at its start waits to be told, before it is let go regardless (as the editor's frames are). */
const TELL_MS = 2000;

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
  /**
   * Called once the window shows its empty page, just before the frame is given the page, with the load's own deadline
   * off (what it waits for has its own, and `signal`): the page's address as it is then, or the answer instead (the
   * preview had not caught up, main/layout-inspection measureWhenPublished, or is no longer running).
   */
  admit?: () => Promise<{ url: string } | { answer: unknown }>;
  /** Timing marks (scripts/perf): the frame given its page, the page ready, and its report (or why there is none) as it came. */
  onLoad?: () => void;
  onReady?: () => void;
  onDone?: (report: unknown) => void;
}

/** The page's report (or why there is none), and whether the page answered: a window it never answered in is not kept. */
export interface LayoutPageResult {
  report: unknown;
  answered: boolean;
}

/** Stands in for the frame: the window's page checked that each message it passes on came from it. */
const FRAME = { contentWindow: { postMessage() {} } };

/** What runs in WORLD on the window's page to show `url` in its frame, passing the frame's messages on. */
function hostScript(load: LayoutPageLoad, url: string, origin: string): string {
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
    if (typeof text === 'string' && text.length <= ${MAX_MESSAGE_CHARS}) relay(text);
  });
  window.__siteoriginPost = (m) => frame.contentWindow && frame.contentWindow.postMessage(m, origin);
  frame.src = ${JSON.stringify(url)};
  document.body.appendChild(frame);
  return true;
})()`;
}

/** Whether `p` settled within `ms`. */
const within = (p: Promise<unknown>, ms: number): Promise<boolean> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    const end = (ok: boolean) => {
      clearTimeout(timer);
      resolve(ok);
    };
    p.then(
      () => end(true),
      () => end(true)
    );
  });

/**
 * Load `load.url` (or where `admit` says the page is) in a measuring frame of the window `page` is the DevTools session
 * of, and measure it as the editor did: once its bridge says the page is ready, it is shown as visitors see it and asked
 * to measure. Answered with the report the bridge sent for this request from the load it last reported, or with an
 * error once the load (LOAD_MS) or the measurement (MEASURE_MS) takes too long, or `signal` ends, whatever DevTools
 * command is still unanswered then (the window, and its session, go after). Said in the palette it was measured in, and
 * never in one it was not (withMeasuredScheme).
 */
export async function measureLayoutPage(page: CdpPage, load: LayoutPageLoad, signal: AbortSignal): Promise<LayoutPageResult> {
  /** Where the page is, as said once the window is ready for it (`admit`). */
  let url = load.url;
  let origin = new URL(url).origin;
  const media = { features: mediaOf(load) };
  let view: FrameView | null = null;
  /** The world the frame's messages come from, once made: nothing from anywhere else is taken. */
  let world: number | null = null;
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
    load.onDone?.(report);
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
      .send('Runtime.evaluate', {
        expression: `${JSON.stringify(stamped)}.forEach((m) => window.__siteoriginPost(m))`,
        contextId: world
      })
      .catch(fail);
  };
  const onEvent = (method: string, params: Record<string, unknown>, sessionId?: string) => {
    if (finished) return;
    if (method === 'Target.attachedToTarget') {
      const child = params.sessionId;
      if (typeof child !== 'string') return;
      const type = (params.targetInfo as { type?: unknown } | undefined)?.type;
      // Each frame of another process is told before it runs anything, and followed into the frames it holds; then it
      // is let go, told or not, answered or not, once TELL_MS pass at the most: a frame left waiting would never load.
      const told =
        type === 'iframe'
          ? within(
              Promise.all([
                page.send('Emulation.setEmulatedMedia', media, child).catch(() => undefined),
                page.send('Target.setAutoAttach', FOLLOW, child).catch(() => undefined)
              ]),
              TELL_MS
            )
          : Promise.resolve();
      void told.then(() => (finished ? undefined : page.send('Runtime.runIfWaitingForDebugger', {}, child))).catch(() => undefined);
      return;
    }
    if (sessionId) return;
    if (method === 'Page.loadEventFired') return void hostLoaded?.();
    if (method !== 'Runtime.bindingCalled' || params.name !== RELAY || typeof params.payload !== 'string') return;
    // Only the world this made has the binding; anything else, or longer than the bridge takes, is not read.
    if (world === null || params.executionContextId !== world || params.payload.length > MAX_MESSAGE_CHARS) return;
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
  // Not waited on: a command DevTools never answers (a host page that never commits) must not hold the answer past its
  // deadline. Whatever is still unanswered fails when the window's session ends, after this answers.
  void (async () => {
    if (finished) return;
    // Each step stops once the load has its answer: nothing is done on its window after.
    await page.send('Page.enable');
    if (finished) return;
    await page.send('Runtime.enable');
    if (finished) return;
    if (media.features.length) {
      // The window's own page too, for a frame that shares its process.
      await page.send('Emulation.setEmulatedMedia', media);
      if (finished) return;
      await page.send('Target.setAutoAttach', FOLLOW);
      if (finished) return;
    }
    const opened = new Promise<void>((resolve) => (hostLoaded = resolve));
    const nav = (await page.send('Page.navigate', { url: load.host })) as { frameId?: unknown; errorText?: string };
    if (finished) return;
    if (nav.errorText || typeof nav.frameId !== 'string')
      throw new Error(`its window could not open its page (${nav.errorText ?? 'no frame'})`);
    await opened;
    if (finished) return;
    // A world of this process's own on the window's page, made once it has loaded: only it has the binding, so no
    // script of a page can pass anything on as the frame's.
    await page.send('Runtime.addBinding', { name: RELAY, executionContextName: WORLD });
    if (finished) return;
    const made = (await page.send('Page.createIsolatedWorld', { frameId: nav.frameId, worldName: WORLD })) as {
      executionContextId?: unknown;
    };
    if (typeof made.executionContextId !== 'number') throw new Error('its window could not show the page');
    world = made.executionContextId;
    if (finished) return;
    if (load.admit) {
      // What the preview has published, and where the page is, are read as late as they can be: what it is loaded at
      // next. Its wait has a deadline of its own.
      clearTimeout(timer);
      const next = await load.admit();
      if (finished) return;
      if ('answer' in next) {
        // Not a load of the page: answered as it is, with nothing marked, and its window fit for the next.
        finished = true;
        settle({ report: next.answer, answered: true });
        return;
      }
      url = next.url;
      origin = new URL(url).origin;
    }
    // The page's own time to load starts as its frame is given it, as in the editor.
    deadline(LOAD_MS, 'Timed out loading the page.');
    load.onLoad?.();
    const r = (await page.send('Runtime.evaluate', {
      expression: hostScript(load, url, origin),
      contextId: world,
      returnByValue: true
    })) as {
      result?: { value?: unknown };
      exceptionDetails?: { text?: string };
    };
    if (r.exceptionDetails || r.result?.value !== true) throw new Error('its window could not show the page');
  })().catch(fail);
  try {
    return await result;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
    stopListening();
  }
}

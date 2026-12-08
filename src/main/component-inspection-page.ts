/**
 * The frame an AI component inspection (#4297) shows its components in, in a hidden window of its own
 * (main/component-inspection-window) rather than in the editor's window. The window shows the editor's own empty page
 * (measure.html, on the editor's origin) and, in it, one measuring frame made exactly as the editor's were: named as a
 * measuring frame so its bridge never speaks for the canvas, 900px tall, in the palette asked for (measuringFrameStyle).
 * Unlike a layout check's frame (main/layout-inspection-page), it lives for a whole batch of steps: it is pointed at
 * one prepared preview after another, resized between widths, and asked to measure each time.
 *
 * A script of this process's own, in a world of its own on the window's page (no script of a page can reach it), makes
 * the frame, passes on each message from it (with the origin it came from, checked again here by acceptMessage) through
 * a DevTools binding only that world has, and carries out the commands. The palette, and reduced motion when the editor
 * has it on (#3491), are told to the frame and every frame in it before any of its scripts run, as for a layout check.
 */
import type { CdpPage } from './review-shot';
import { MAX_MESSAGE_CHARS } from '@shared/bridge';
import { measuringFrameStyle } from '@shared/measuring-frame';
import type { PaletteScheme } from '@shared/color-scheme';

/** How long the window gets to show its empty page and make the frame. */
export const SURFACE_MS = 12000;
/** The binding the frame's messages are passed on through, and the world on the window's page that alone has it. */
const RELAY = '__siteoriginComponentMeasured';
const WORLD = 'siteorigin-component-measure';
/** Every frame in a process of its own is held at its start until it is told what the page is to read of the device. */
const FOLLOW = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
/** How long a frame held at its start waits to be told, before it is let go regardless. */
const TELL_MS = 2000;
/** The longest origin passed on with a message. */
const MAX_ORIGIN_CHARS = 2048;
/**
 * The only messages of the frame's bridge a batch reads (main/component-inspection-batch): the rest (hover, selection,
 * scroll and the like, which a busy preview may send many of) are never passed on, so this process reads none of them.
 */
const PASSED_ON = ['ready', 'inspectResult', 'navigated', 'revisionApplied'];

export interface ComponentSurfaceOptions {
  /** The empty page on the editor's origin that holds the frame. */
  host: string;
  /** The frame's first width, in CSS pixels. */
  width: number;
  /** The palette the frame shows its pages in; none on a site with one palette. */
  scheme?: PaletteScheme;
  /** Show the pages as a visitor who asks for reduced motion sees them. */
  reduceMotion?: boolean;
  /** The frame's name and its bridge's session: a measuring frame's (MEASURING_SESSION_PREFIX). */
  sessionId: string;
}

/** The frame, as the batch drives it. Each command is carried out by the window's page; a failed one rejects. */
export interface ComponentSurface {
  /** Every message the frame posts to its parent, with the origin it came from. */
  listen(cb: (origin: string, data: unknown) => void): () => void;
  /** Point the frame at `url`. */
  navigate(url: string): Promise<void>;
  /** Make the frame `width` CSS pixels wide. */
  resize(width: number): Promise<void>;
  /** Post `message` to the frame, delivered only while it shows a page of `origin`. */
  post(message: unknown, origin: string): Promise<void>;
}

/** What the page reads of the device: the palette asked for, and reduced motion when asked. */
function mediaOf(opts: ComponentSurfaceOptions): Array<{ name: string; value: string }> {
  return [
    ...(opts.scheme ? [{ name: 'prefers-color-scheme', value: opts.scheme }] : []),
    ...(opts.reduceMotion ? [{ name: 'prefers-reduced-motion', value: 'reduce' }] : [])
  ];
}

/** What runs in WORLD on the window's page to make the frame, with no page in it yet, and pass on its messages. */
function hostScript(opts: ComponentSurfaceOptions): string {
  const style = measuringFrameStyle(opts.width, opts.scheme);
  return `(() => {
  const frame = document.createElement('iframe');
  frame.name = ${JSON.stringify(opts.sessionId)};
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.inert = true;
  Object.assign(frame.style, ${JSON.stringify(style)});
  const relay = ${RELAY};
  const passedOn = ${JSON.stringify(PASSED_ON)};
  addEventListener('message', (e) => {
    if (e.source !== frame.contentWindow || typeof e.origin !== 'string' || e.origin.length > ${MAX_ORIGIN_CHARS}) return;
    const type = e.data && typeof e.data === 'object' ? e.data.type : undefined;
    if (!passedOn.includes(type)) return;
    let text;
    try {
      text = JSON.stringify(e.data);
    } catch {
      return;
    }
    if (typeof text === 'string' && text.length <= ${MAX_MESSAGE_CHARS}) relay(e.origin + '\\n' + text);
  });
  window.__siteoriginShow = (url) => void (frame.src = url);
  window.__siteoriginWidth = (width) => void (frame.style.width = width + 'px');
  window.__siteoriginPost = (m, origin) => frame.contentWindow && frame.contentWindow.postMessage(m, origin);
  document.body.appendChild(frame);
  return true;
})()`;
}

/** Whether `p` settled within `ms`. */
const within = (p: Promise<unknown>, ms: number): Promise<boolean> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    const end = () => {
      clearTimeout(timer);
      resolve(true);
    };
    p.then(end, end);
  });

/**
 * Show the editor's empty page in the window `page` is the DevTools session of and make the measuring frame in it.
 * Rejects once that takes longer than SURFACE_MS, or `signal` ends, whatever DevTools command is still unanswered then
 * (the window, and its session, go after). The frame's messages, and the frames it holds being told the palette, are
 * followed until `signal` ends.
 */
export async function openComponentSurface(page: CdpPage, opts: ComponentSurfaceOptions, signal: AbortSignal): Promise<ComponentSurface> {
  const media = { features: mediaOf(opts) };
  const listeners = new Set<(origin: string, data: unknown) => void>();
  /** The world the frame's messages come from, once made: nothing from anywhere else is taken. */
  let world: number | null = null;
  let hostLoaded: (() => void) | null = null;
  const onEvent = (method: string, params: Record<string, unknown>, sessionId?: string) => {
    if (signal.aborted) return;
    if (method === 'Target.attachedToTarget') {
      const child = params.sessionId;
      if (typeof child !== 'string') return;
      const type = (params.targetInfo as { type?: unknown } | undefined)?.type;
      // Each frame of another process is told before it runs anything, and followed into the frames it holds; then it
      // is let go, told or not, once TELL_MS pass at the most: a frame left waiting would never load.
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
      void told.then(() => (signal.aborted ? undefined : page.send('Runtime.runIfWaitingForDebugger', {}, child))).catch(() => undefined);
      return;
    }
    if (sessionId) return;
    if (method === 'Page.loadEventFired') return void hostLoaded?.();
    if (method !== 'Runtime.bindingCalled' || params.name !== RELAY || typeof params.payload !== 'string') return;
    // Only the world this made has the binding; anything else, or longer than the bridge takes, is not read.
    if (world === null || params.executionContextId !== world) return;
    if (params.payload.length > MAX_MESSAGE_CHARS + MAX_ORIGIN_CHARS + 1) return;
    const at = params.payload.indexOf('\n');
    if (at < 0) return;
    let data: unknown;
    try {
      data = JSON.parse(params.payload.slice(at + 1));
    } catch {
      return;
    }
    const origin = params.payload.slice(0, at);
    for (const l of listeners) l(origin, data);
  };
  const stopListening = page.listen(onEvent);
  signal.addEventListener('abort', stopListening, { once: true });

  const setup = async () => {
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    if (media.features.length) {
      // The window's own page too, for a frame that shares its process.
      await page.send('Emulation.setEmulatedMedia', media);
      await page.send('Target.setAutoAttach', FOLLOW);
    }
    const opened = new Promise<void>((resolve) => (hostLoaded = resolve));
    const nav = (await page.send('Page.navigate', { url: opts.host })) as { frameId?: unknown; errorText?: string };
    if (nav.errorText || typeof nav.frameId !== 'string')
      throw new Error(`its window could not open its page (${nav.errorText ?? 'no frame'})`);
    await opened;
    // A world of this process's own on the window's page, made once it has loaded: only it has the binding, so no
    // script of a page can pass anything on as the frame's.
    await page.send('Runtime.addBinding', { name: RELAY, executionContextName: WORLD });
    const made = (await page.send('Page.createIsolatedWorld', { frameId: nav.frameId, worldName: WORLD })) as {
      executionContextId?: unknown;
    };
    if (typeof made.executionContextId !== 'number') throw new Error('its window could not show the component');
    world = made.executionContextId;
    const r = (await page.send('Runtime.evaluate', { expression: hostScript(opts), contextId: world, returnByValue: true })) as {
      result?: { value?: unknown };
      exceptionDetails?: unknown;
    };
    if (r.exceptionDetails || r.result?.value !== true) throw new Error('its window could not show the component');
  };

  // A DevTools command that is never answered (a page that never commits) must not hold the batch past the deadline.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    await Promise.race([
      setup(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('its window took too long to open')), SURFACE_MS);
        onAbort = () => reject(new Error('it was closed'));
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      })
    ]);
  } catch (e) {
    stopListening();
    throw e;
  } finally {
    clearTimeout(timer);
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }

  const run = async (expression: string) => {
    if (signal.aborted) throw new Error('The component preview was closed.');
    const r = (await page.send('Runtime.evaluate', { expression, contextId: world })) as { exceptionDetails?: unknown } | undefined;
    if (r?.exceptionDetails) throw new Error('its window could not carry out the command');
  };
  return {
    listen: (cb) => (listeners.add(cb), () => void listeners.delete(cb)),
    navigate: (url) => run(`window.__siteoriginShow(${JSON.stringify(url)})`),
    resize: (width) => run(`window.__siteoriginWidth(${JSON.stringify(Math.round(width))})`),
    post: (message, origin) => run(`window.__siteoriginPost(${JSON.stringify(message)}, ${JSON.stringify(origin)})`)
  };
}

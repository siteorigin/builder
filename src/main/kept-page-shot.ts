/**
 * The first screen of a page of the running preview photographed as the canvas's frame shows it (#1766): the editor's
 * own variant of the page, in Edit, laid out at the frame's width and height at the screen's pixel ratio (which the
 * page sees: its resolution queries and the image sizes it picks), drawn at the canvas's zoom as well (which it does
 * not see: the canvas scales the frame from outside) and in its colour scheme, at the top of the page, once every image, stylesheet, script and font it asks for has arrived and its
 * fonts have settled. A page that cannot be pictured as the frame will show it (a request that failed, one to anywhere
 * but the preview, another page answering) is not pictured at all.
 *
 * The page is opened under a measuring frame's name (MEASURING_SESSION_PREFIX), so its bridge never speaks for the
 * canvas: it acknowledges none of the preview's updates. It speaks to the page through the DevTools Protocol only (a
 * session on one page, main/hidden-page), as review-shot does.
 */
import type { CdpPage } from './review-shot';
import { pngSize } from './review-shot';
import { KEPT_MAX_BYTES, type KeptFrame } from '@shared/kept-page';

export type KeptShot =
  { ok: true; picture: Buffer; format: 'png' | 'jpeg'; pixelWidth: number; pixelHeight: number } | { ok: false; why: string };

export interface KeptShotOptions {
  /** The page's window name: a measuring frame's (MEASURING_SESSION_PREFIX). */
  name: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

const SHOT_MS = 20000;
const FONT_MS = 5000;
/** How long the page is left quiet after its last request, so a request one starts in response is seen. */
const QUIET_MS = 150;
/** The requests a picture waits for: a missing one leaves a hole, an unstyled page or a fallback font. */
const AWAITED = new Set(['Document', 'Stylesheet', 'Image', 'Font', 'Script']);
/** The bridge's protocol (src/shared/bridge.ts PROTOCOL). */
const BRIDGE_PROTOCOL = 1;

/**
 * Run in the page once it has loaded: waits for its bridge, tells it the page is edited (as the canvas does once the
 * page is ready), keeps the page at its top, and waits for its fonts.
 */
const SETTLE = `(async () => {
  const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
  for (const end = performance.now() + 5000; !window.__siteoriginBridge && performance.now() < end; ) await new Promise((r) => setTimeout(r, 10));
  if (!window.__siteoriginBridge) return false;
  window.postMessage({ protocolVersion: ${BRIDGE_PROTOCOL}, sessionId: window.name, navigationId: '', revision: 0, type: 'mode', payload: { mode: 'edit' } }, '*');
  await frame();
  scrollTo(0, 0);
  await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, ${FONT_MS}))]);
  await frame();
  return true;
})()`;

/**
 * Run just before the picture, and again after it: whether the page is still the one asked for, at its top, the
 * images on its first screen that cannot be drawn (backgrounds included), and whether its fonts have all settled.
 */
const CHECK = `(async () => {
  const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const decodes = (img) => img.decode().then(() => true, () => false);
  const inView = (r) => r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth && r.width > 0 && r.height > 0;
  const broken = [];
  for (const img of document.images) {
    if (!img.currentSrc || !inView(img.getBoundingClientRect())) continue;
    const src = img.currentSrc;
    if (!(await decodes(img)) && (img.currentSrc === src || !(await decodes(img)))) broken.push(src);
  }
  const fetched = new Set(performance.getEntriesByType('resource').map((e) => e.name));
  const backgrounds = new Set();
  for (const el of document.querySelectorAll('*')) {
    if (![...el.getClientRects()].some(inView)) continue;
    for (const pseudo of [null, '::before', '::after']) {
      const style = getComputedStyle(el, pseudo);
      if (pseudo && (style.content === 'none' || style.content === 'normal')) continue;
      const bg = style.backgroundImage;
      if (!bg || bg === 'none') continue;
      const offered = bg.includes('image-set(');
      for (const m of bg.matchAll(/url\\(\\s*(['"]?)(.*?)\\1\\s*\\)/g)) {
        const src = new URL(m[2], document.baseURI).href;
        if (!offered || fetched.has(src)) backgrounds.add(src);
      }
    }
  }
  await Promise.all([...backgrounds].map(async (src) => {
    const img = new Image();
    img.src = src;
    if (!(await decodes(img))) broken.push(src);
  }));
  await frame();
  await frame();
  return { path: location.pathname, top: scrollY === 0 && scrollX === 0, broken: broken.length, fonts: document.fonts.status, fontErrors: [...document.fonts].some((f) => f.status === 'error'), failed: !!document.querySelector('[data-so-render-error]') };
})()`;

class Stop extends Error {}

/** Photograph the first screen of the page at `url` (on the preview at its origin) as the frame `frame` shows it. */
export async function shootKeptPage(page: CdpPage, url: string, frame: KeptFrame, opts: KeptShotOptions): Promise<KeptShot> {
  const pending = new Set<string>();
  const fetches = new Set<string>();
  let failed: string | null = null;
  let lastActivity = Date.now();
  let loaded = false;
  let documentStatus: { status: number; url: string } | null = null;
  let mainFrame = '';
  let wake: (() => void) | null = null;
  const stopListening = page.listen((method, p) => {
    const id = String(p.requestId);
    switch (method) {
      case 'Network.requestWillBeSent':
        // The page's own fetches are not waited for, but one that fails (a proxy that sends nothing on) fails the picture.
        if (p.type === 'Fetch' || p.type === 'XHR') fetches.add(id);
        if (!AWAITED.has(String(p.type))) return;
        pending.add(id);
        break;
      case 'Network.responseReceived': {
        if (fetches.has(id) && (p.response as { status: number }).status >= 400)
          failed ??= `a request of the page's answered ${(p.response as { status: number }).status}`;
        if (!pending.has(id)) {
          if (failed) wake?.();
          return;
        }
        const response = p.response as { status: number; url: string };
        if (p.type === 'Document' && p.frameId === mainFrame) documentStatus = { status: response.status, url: response.url };
        else if (response.status >= 400) failed ??= `${response.url} answered ${response.status}`;
        break;
      }
      case 'Network.loadingFinished':
        if (!pending.delete(id)) return;
        break;
      case 'Network.loadingFailed':
        if (fetches.delete(id) && p.canceled !== true) failed ??= `a request of the page's failed (${String(p.errorText ?? 'failed')})`;
        if (!pending.delete(id)) {
          if (failed) wake?.();
          return;
        }
        // A request the page called off itself (a responsive image it chose another size of) took nothing away.
        if (p.canceled !== true) failed ??= `a request failed (${String(p.errorText ?? 'failed')})`;
        break;
      case 'Page.loadEventFired':
        loaded = true;
        break;
      default:
        return;
    }
    lastActivity = Date.now();
    wake?.();
  });

  const deadline = Date.now() + (opts.timeoutMs ?? SHOT_MS);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const ended = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Stop('The page took too long to load and settle.')), Math.max(0, deadline - Date.now()));
    onAbort = () => reject(new Stop('The picture was called off.'));
    if (opts.signal?.aborted) onAbort();
    else opts.signal?.addEventListener('abort', onAbort, { once: true });
  });
  ended.catch(() => undefined);
  const race = <T>(p: Promise<T>): Promise<T> => Promise.race([p, ended]);
  // Loading is event-driven. Once the network is quiet, wake at the end of its quiet
  // interval. Any new activity moves that deadline, including while a timer is pending.
  const until = async (phase: 'load' | 'quiet') => {
    let tick: ReturnType<typeof setTimeout> | undefined;
    try {
      await race(
        new Promise<void>((resolve) => {
          const look = () => {
            if (failed) return resolve();
            if (phase === 'load') {
              if (loaded) resolve();
              return;
            }
            if (pending.size || tick) return;
            const left = lastActivity + QUIET_MS - Date.now();
            if (left <= 0) return resolve();
            tick = setTimeout(() => {
              tick = undefined;
              look();
            }, left);
          };
          wake = look;
          look();
        })
      );
    } finally {
      clearTimeout(tick);
      wake = null;
    }
  };
  const evaluate = async <T>(expression: string): Promise<T> => {
    const r = (await race(page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }))) as {
      result?: { value?: T };
      exceptionDetails?: { text?: string };
    };
    if (r.exceptionDetails) throw new Stop(`The page could not be measured: ${r.exceptionDetails.text ?? 'it threw an error'}.`);
    return r.result?.value as T;
  };
  const shows = async () => {
    if (failed) throw new Stop(`Not everything on the page loaded: ${failed}.`);
    const c = await evaluate<{ path: string; top: boolean; broken: number; fonts: string; fontErrors: boolean; failed: boolean }>(CHECK);
    if (c.path !== new URL(url).pathname) throw new Stop('The page went somewhere else.');
    if (!c.top) throw new Stop('The page is not at its top.');
    if (c.broken) throw new Stop('Some images on the page could not be shown.');
    // A placement that threw: the canvas shows the page's problem, never a picture of it.
    if (c.failed) throw new Stop('Something on the page could not be shown.');
    if (c.fontErrors || c.fonts !== 'loaded') throw new Stop('The page’s fonts had not settled.');
    if (failed) throw new Stop(`Not everything on the page loaded: ${failed}.`);
  };
  const shoot = async (format: 'png' | 'jpeg') => {
    // The canvas's zoom, applied as the picture is drawn: the page itself is laid out and painted at the screen's ratio.
    const zoom = frame.scale / frame.dpr;
    const shot = (await race(
      page.send('Page.captureScreenshot', {
        format,
        ...(format === 'jpeg' ? { quality: 90 } : {}),
        fromSurface: true,
        captureBeyondViewport: false,
        clip: { x: 0, y: 0, width: frame.width, height: frame.height, scale: zoom }
      })
    )) as { data: string };
    return Buffer.from(shot.data, 'base64');
  };

  try {
    await race(page.send('Page.enable'));
    await race(page.send('Network.enable'));
    // The page knows from its first moment that it is measured, not the canvas (runtime/bridge/state.js `measuring`).
    await race(page.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.name = ${JSON.stringify(opts.name)};` }));
    await race(
      page.send('Emulation.setDeviceMetricsOverride', {
        width: frame.width,
        height: frame.height,
        deviceScaleFactor: frame.dpr,
        mobile: false
      })
    );
    await race(page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: frame.scheme }] }));
    const tree = (await race(page.send('Page.getFrameTree'))) as { frameTree: { frame: { id: string } } };
    mainFrame = tree.frameTree.frame.id;
    const nav = (await race(page.send('Page.navigate', { url }))) as { errorText?: string };
    if (nav.errorText) throw new Stop(`The page could not be opened (${nav.errorText}).`);
    await until('load');
    const doc = documentStatus as { status: number; url: string } | null;
    if (!doc || doc.status < 200 || doc.status >= 300 || doc.url !== url) throw new Stop('The preview did not answer with the page.');
    if (!(await evaluate<boolean>(SETTLE))) throw new Stop('The page’s bridge did not start.');
    await until('quiet');
    await shows();
    let format: 'png' | 'jpeg' = 'png';
    let picture = await shoot('png');
    const size = pngSize(picture);
    if (!size || Math.abs(size.width - frame.width * frame.scale) > 1 || Math.abs(size.height - frame.height * frame.scale) > 1)
      throw new Stop('The picture came out at another size.');
    // A screen of photographs is kept as a JPEG of the same size rather than not at all.
    if (picture.length > KEPT_MAX_BYTES) {
      format = 'jpeg';
      picture = await shoot('jpeg');
      if (picture.length > KEPT_MAX_BYTES) throw new Stop('The picture is too large to keep.');
    }
    // Something that changed, failed or went elsewhere while the picture was taken may be missing from it.
    await shows();
    if (pending.size) throw new Stop('The page was still loading.');
    return { ok: true, picture, format, pixelWidth: size.width, pixelHeight: size.height };
  } catch (e) {
    return {
      ok: false,
      why: e instanceof Stop ? e.message : `The page could not be pictured: ${e instanceof Error ? e.message : String(e)}`
    };
  } finally {
    clearTimeout(timer);
    if (onAbort) opts.signal?.removeEventListener('abort', onAbort);
    wake = null;
    stopListening();
  }
}

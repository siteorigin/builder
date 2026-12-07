/**
 * Whether a changed code component's content shows once its motion settles, and for a visitor who asks for reduced
 * motion (#3512). A page that shows it is loaded twice from the running preview, the browser told before each load which
 * the visitor prefers (so the site's media queries and its scripts' matchMedia answer as for that visitor from the
 * first moment), and put in Preview as the canvas does, so the editor's own motion helpers move as a visitor's page
 * does. With motion welcome the page is scrolled through the placements and given time for what came in to finish;
 * with reduced motion it is left at its top, where everything must already show. Then the text and pictures inside the
 * placements are read: laid out, and neither invisible nor transparent (their own opacity and their ancestors').
 *
 * What one pass shows and the other hides (or does not render) is the finding, as is a placement that shows nothing at
 * all: content hidden in both, with the rest showing, is hidden by design (a preview shown on hover, a closed panel).
 * Content the scroll never reached, or a motion helper still holds back, is not judged in the pass with motion. A page
 * that never took Preview, or whose motion inside the placements had not settled, is not judged at all. Only whether
 * content shows is read, never when: the timing of the motion is not measured.
 *
 * It speaks to the page through the DevTools Protocol only (a session on one page, main/hidden-page), as kept-page-shot
 * does, so a test's headless Chromium runs the same steps.
 */
import type { CdpPage } from './review-shot';
import type { MotionCheckResult, MotionTarget } from '@shared/motion-check';

/** One piece of a placement's content as a pass found it. */
export interface MotionItem {
  /** Which piece it is, the same in both passes: its tag, its text or picture, and which of the same it is. */
  key: string;
  /** How the author would know it: its text, or the picture's description. */
  label: string;
  shown: boolean;
  /** Still held back by a motion helper, or below where the page was scrolled: not judged with motion welcome. */
  waiting: boolean;
  /** A picture, not text: one shown in a single pass may stand in for another (a still one for reduced motion). */
  picture?: boolean;
}

export interface MotionCheckOptions {
  /** The page's window name: a measuring frame's (MEASURING_SESSION_PREFIX), so its bridge never speaks for the canvas. */
  name: string;
  targets: MotionTarget[];
  width: number;
  height: number;
  signal?: AbortSignal;
  /** How long each load may take, measuring included. */
  timeoutMs?: number;
}

const PASS_MS = 20000;
/** The bridge's protocol (src/renderer/src/lib/bridge.ts PROTOCOL). */
const BRIDGE_PROTOCOL = 1;
/** The most pieces of content a pass reads, and the most named in a finding. */
const MAX_ITEMS = 400;
const MAX_NAMED = 5;

/**
 * Run in the page once it has loaded, with the placements to read and whether the visitor asked for reduced motion.
 * Puts the page in Preview, lets its fonts settle, scrolls through the placements when motion is welcome, waits for
 * the motion it started to finish, and reads their content.
 */
const PROBE = `async (targets, reduce, protocol) => {
  const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const took = matchMedia('(prefers-reduced-motion: reduce)').matches;
  for (const end = performance.now() + 5000; !window.__siteoriginBridge && performance.now() < end; ) await wait(10);
  // Preview, as the canvas shows it: the editor's own variant of the motion helpers holds still in Edit. A page whose
  // bridge never took it (its scripts failed) shows only what the server wrote, and is not judged.
  if (window.__siteoriginBridge) window.postMessage({ protocolVersion: protocol, sessionId: window.name, navigationId: '', revision: 0, type: 'mode', payload: { mode: 'preview' } }, '*');
  const previewing = () => document.documentElement.getAttribute('data-so-bridge') === 'preview';
  for (const end = performance.now() + 3000; !previewing() && performance.now() < end; ) await wait(10);
  if (!previewing()) return { found: true, unstarted: true, reduced: took };
  await Promise.race([document.fonts.ready, wait(3000)]);
  await frame();
  await frame();
  // A placement's own element (a code placement's wrapper), or what a design placed there marks inside it: the
  // outermost of those, each read once.
  const inside = (el) => {
    const ctx = el.getAttribute('data-so-ctx') || '';
    return targets.some((t) => (ctx === t.ctx && el.getAttribute('data-so-node') === t.node) || ctx === t.ctx + '|' + t.node || ctx.startsWith(t.ctx + '|' + t.node + '|'));
  };
  const marked = [...document.querySelectorAll('[data-so-ctx]')].filter(inside);
  const roots = marked.filter((el) => !marked.some((o) => o !== el && o.contains(el)));
  if (!roots.length) return { found: false, reduced: took };
  if (roots.some((r) => r.querySelector('[data-so-render-error]'))) return { found: true, failed: true, reduced: took };
  /** Where a placement is on the page: its wrapper is laid out nowhere (display: contents), so its content's boxes, text's too. */
  const extent = (root) => {
    let top = Infinity;
    let bottom = -Infinity;
    const range = document.createRange();
    range.selectNodeContents(root);
    for (const r of range.getClientRects())
      if (r.width || r.height) {
        top = Math.min(top, r.top + scrollY);
        bottom = Math.max(bottom, r.bottom + scrollY);
      }
    return top === Infinity ? null : { top, bottom };
  };
  /**
   * Until no finite animation inside the placements is running (a helper's held one is paused, a loop never ends), or
   * \`ms\` pass: whether it settled.
   */
  const settle = async (ms) => {
    // Inside a placement, or around one (a design fading in the code placed in it).
    const mine = (a) => !!a.effect && !!a.effect.target && roots.some((r) => r.contains(a.effect.target) || a.effect.target.contains(r));
    for (const end = performance.now() + ms; performance.now() < end; ) {
      const busy = document.getAnimations().some((a) => a.playState === 'running' && mine(a) && a.effect.getComputedTiming().endTime !== Infinity);
      if (!busy) return true;
      await frame();
    }
    return false;
  };
  // The parts of the page a screen showed, top to bottom in the page: the first screen, then each scroll step's.
  const seenSpans = [[0, innerHeight]];
  if (!reduce) {
    // Through each placement a part of a screen at a time, as a visitor scrolls, each step left still long enough for
    // the helpers to measure where things are and an observer to answer.
    for (const root of roots) {
      const at = extent(root);
      if (!at) continue;
      for (let y = Math.max(0, at.top - innerHeight / 4), steps = 0; steps < 16; y += innerHeight * 0.6, steps++) {
        scrollTo({ top: y, behavior: 'instant' });
        await frame();
        await wait(250);
        seenSpans.push([scrollY, scrollY + innerHeight]);
        if (y + innerHeight >= at.bottom) break;
      }
    }
    await wait(200);
  } else await wait(300);
  if (!(await settle(3000))) return { found: true, unsettled: true, reduced: took };
  await frame();
  /** Whether a box, in the screen's coordinates, is cut away by the ancestors that clip what overflows them, axis by axis. */
  const clipped = (el, box) => {
    let { left, right, top, bottom } = box;
    for (let a = el; a && a.nodeType === 1; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.display === 'contents') continue;
      const x = /hidden|clip/.test(cs.overflowX);
      const y = /hidden|clip/.test(cs.overflowY);
      if (!x && !y) continue;
      const b = a.getBoundingClientRect();
      if (x) (left = Math.max(left, b.left)), (right = Math.min(right, b.right));
      if (y) (top = Math.max(top, b.top)), (bottom = Math.min(bottom, b.bottom));
      if (right - left <= 0 || bottom - top <= 0) return true;
    }
    return false;
  };
  const items = [];
  const seen = new Map();
  const hiddenByDesign = '[aria-hidden="true"], [hidden], template, dialog:not([open]), details:not([open]) > :not(summary)';
  for (const root of roots)
    for (const el of [root, ...root.querySelectorAll('*')]) {
      const tag = el.localName;
      const media = (tag === 'img' || tag === 'video' || tag === 'canvas' || tag === 'svg') && !(tag === 'svg' && el.parentElement && el.parentElement.closest('svg'));
      const own = media ? [] : [...el.childNodes].filter((n) => n.nodeType === 3 && n.nodeValue.trim());
      const text = own.map((n) => n.nodeValue).join(' ').replace(/\\s+/g, ' ').trim();
      if (!media && !text) continue;
      // Its text's own boxes (an element laid out nowhere, display: contents, holds text that is), or the picture's.
      const boxes = media ? [...el.getClientRects()] : own.flatMap((n) => {
        const range = document.createRange();
        range.selectNodeContents(n);
        return [...range.getClientRects()];
      });
      if (el.closest(hiddenByDesign) || !boxes.some((b) => b.width > 0 && b.height > 0)) continue;
      let opacity = 1;
      for (let a = el; a && a.nodeType === 1; a = a.parentElement) opacity *= parseFloat(getComputedStyle(a).opacity) || 0;
      const painted = boxes.some((b) => b.width > 0 && b.height > 0 && !clipped(media ? el.parentElement : el, b));
      const shown = getComputedStyle(el).visibility === 'visible' && opacity > 0.1 && painted;
      const top = Math.min(...boxes.map((b) => b.top)) + scrollY;
      const reached = seenSpans.some(([from, to]) => top >= from - 1 && top < to);
      const alt = (el.getAttribute('alt') || el.getAttribute('aria-label') || '').trim();
      const label = media ? (alt ? 'the picture “' + alt.slice(0, 60) + '”' : 'a picture') : '“' + text.slice(0, 60) + (text.length > 60 ? '…' : '') + '”';
      // A picture by what it is written as, never the source the screen chose (a still one for reduced motion, say).
      const base = tag + '|' + (media ? el.getAttribute('src') || el.getAttribute('poster') || alt : text.slice(0, 120));
      const n = (seen.get(base) || 0) + 1;
      seen.set(base, n);
      items.push({ key: base + '#' + n, label, shown, waiting: !!el.closest('[data-so-reveal="waiting"]') || !reached, ...(media ? { picture: true } : {}) });
      if (items.length >= ${MAX_ITEMS}) break;
    }
  return { found: true, reduced: took, items };
}`;

class Stop extends Error {}

type PassResult = { ok: true; items: MotionItem[] } | { ok: false; why: string };

/** One load of the page, as a visitor who welcomes motion (`reduce` false) or asks for less sees it. */
async function pass(page: CdpPage, url: string, reduce: boolean, opts: MotionCheckOptions): Promise<PassResult> {
  let loaded = false;
  let wake: (() => void) | null = null;
  const stopListening = page.listen((method) => {
    if (method !== 'Page.loadEventFired') return;
    loaded = true;
    wake?.();
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const ended = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Stop('The page took too long to load and settle.')), opts.timeoutMs ?? PASS_MS);
    onAbort = () => reject(new Stop('The check was called off.'));
    if (opts.signal?.aborted) onAbort();
    else opts.signal?.addEventListener('abort', onAbort, { once: true });
  });
  ended.catch(() => undefined);
  const race = <T>(p: Promise<T>): Promise<T> => Promise.race([p, ended]);
  try {
    await race(
      page.send('Emulation.setEmulatedMedia', {
        media: 'screen',
        features: [{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }]
      })
    );
    const nav = (await race(page.send('Page.navigate', { url }))) as { errorText?: string };
    if (nav.errorText) throw new Stop(`The page could not be opened (${nav.errorText}).`);
    await race(
      new Promise<void>((resolve) => {
        wake = () => loaded && resolve();
        wake();
      })
    );
    const expression = `(${PROBE})(${JSON.stringify(opts.targets)}, ${reduce}, ${BRIDGE_PROTOCOL})`;
    const r = (await race(page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }))) as {
      result?: {
        value?: { found: boolean; failed?: boolean; unstarted?: boolean; unsettled?: boolean; reduced: boolean; items?: MotionItem[] };
      };
      exceptionDetails?: { text?: string };
    };
    if (r.exceptionDetails) throw new Stop(`The page could not be measured: ${r.exceptionDetails.text ?? 'it threw an error'}.`);
    const v = r.result?.value;
    if (!v) throw new Stop('The page could not be measured.');
    if (v.reduced !== reduce) throw new Stop('The page did not take the motion preference it was opened with.');
    if (!v.found) throw new Stop('The component was not found on the page.');
    if (v.unstarted) throw new Stop('The page’s scripts did not start, so its motion never ran.');
    if (v.failed) throw new Stop('The component could not be shown on the page.');
    if (v.unsettled) throw new Stop('Its motion was still running after three seconds.');
    return { ok: true, items: v.items ?? [] };
  } catch (e) {
    if (e instanceof Stop) return { ok: false, why: e.message };
    throw e;
  } finally {
    stopListening();
    clearTimeout(timer);
    if (onAbort) opts.signal?.removeEventListener('abort', onAbort);
  }
}

/** The labels of `items`, each once, the first few. */
const named = (items: MotionItem[]) => [...new Set(items.map((i) => i.label))].slice(0, MAX_NAMED);

/**
 * What the two passes found: content one shows and the other hides (or does not render at all), or nothing showing in
 * a pass; never content hidden in both while the rest shows, nor what the pass with motion did not judge.
 */
export function compareMotion(moving: MotionItem[], reduced: MotionItem[]): MotionCheckResult {
  const judged = moving.filter((i) => !i.waiting);
  const inMoving = new Map(moving.map((i) => [i.key, i]));
  const inReduced = new Map(reduced.map((i) => [i.key, i]));
  if (!judged.length && !reduced.length) return { status: 'unchecked', why: 'The component showed no text or pictures to look at.' };
  const showsMoving = judged.some((i) => i.shown);
  const showsReduced = reduced.some((i) => i.shown);
  // What one pass shows that the other never renders is hidden there too; a picture only one pass draws is not when the
  // other draws one of its own in its place (a still one for reduced motion).
  const onlyIn = (a: MotionItem[], other: Map<string, MotionItem>) => a.filter((i) => i.shown && !other.has(i.key));
  const standsIn = (a: MotionItem[], b: MotionItem[]) => onlyIn(a, new Map(b.map((i) => [i.key, i]))).filter((i) => i.picture).length;
  const missing = (a: MotionItem[], other: Map<string, MotionItem>, spare: number) =>
    onlyIn(a, other).filter((i) => !(i.picture && spare-- > 0));
  const hiddenMoving = [
    ...judged.filter((i) => !i.shown && (!showsMoving || inReduced.get(i.key)?.shown)),
    ...missing(reduced, inMoving, standsIn(judged, reduced))
  ];
  const hiddenReduced = [
    ...reduced.filter((i) => !i.shown && (!showsReduced || inMoving.get(i.key)?.shown)),
    ...missing(judged, inReduced, standsIn(reduced, moving))
  ];
  if (moving.length && !judged.length && !hiddenReduced.length)
    return { status: 'unchecked', why: 'The check did not reach its content with motion allowed.' };
  if (hiddenMoving.length || hiddenReduced.length) return { status: 'hidden', moving: named(hiddenMoving), reduced: named(hiddenReduced) };
  return { status: 'shown', count: Math.max(judged.filter((i) => i.shown).length, reduced.filter((i) => i.shown).length) };
}

/** Load the page at `url` with motion welcome, then with reduced motion, and say whether the placements' content shows in each. */
export async function checkMotionOnPage(page: CdpPage, url: string, opts: MotionCheckOptions): Promise<MotionCheckResult> {
  try {
    await page.send('Page.enable');
    // The page knows from its first moment that it is measured, not the canvas (runtime/bridge/state.js `measuring`).
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.name = ${JSON.stringify(opts.name)};` });
    await page.send('Emulation.setDeviceMetricsOverride', { width: opts.width, height: opts.height, deviceScaleFactor: 1, mobile: false });
  } catch (e) {
    return { status: 'unchecked', why: `The page could not be prepared: ${e instanceof Error ? e.message : String(e)}` };
  }
  const moving = await pass(page, url, false, opts);
  if (!moving.ok) return { status: 'unchecked', why: moving.why };
  // The second visit starts as the first did: nothing the first stored (a banner shown once, say) carries over.
  try {
    await page.send('Storage.clearDataForOrigin', { origin: new URL(url).origin, storageTypes: 'all' });
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: 'try { sessionStorage.clear(); localStorage.clear(); } catch {}' });
  } catch (e) {
    return { status: 'unchecked', why: `The page could not be opened afresh: ${e instanceof Error ? e.message : String(e)}` };
  }
  const reduced = await pass(page, url, true, opts);
  if (!reduced.ok) return { status: 'unchecked', why: reduced.why };
  return compareMotion(moving.items, reduced.items);
}

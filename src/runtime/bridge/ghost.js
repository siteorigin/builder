// ---------------------------------------------------------------------------
// The selection's outline drawn in the page while it scrolls (#1307)
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { findAll, rectOf } from './dom.js';
import { scheduleRects, sendRects } from './rects.js';

/** A scroll this long without another has stopped. */
const GHOST_HOLD_MS = 150;
export const HAND_SCROLL_MS = 300;
const HAND_SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
const byHand = () => (bridge.handScrollAt = performance.now());
/** Adds this module's listeners, observers and patches. Run once, at startup (bridge.client.js). */
export function installGhost() {
  addEventListener('wheel', byHand, { capture: true, passive: true });
  addEventListener('touchmove', byHand, { capture: true, passive: true });
  addEventListener('keydown', (e) => HAND_SCROLL_KEYS.has(e.key) && byHand(), { capture: true, passive: true });
}
/** The longest the page keeps its outline once it has told the editor to draw its own, if the editor never answers. */
const GHOST_RELEASE_MS = 1000;
const GHOST_HOST = 'so-outline-ghost';

export function ghostSpecOf(spec) {
  if (!spec || typeof spec !== 'object') return null;
  const num = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
  if (!num(spec.z, 0.05, 8) || !num(spec.pad, 0, 32) || typeof spec.key !== 'string' || !spec.key || spec.key.length > 500) return null;
  const color =
    typeof spec.color === 'string' && /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\))$/i.test(spec.color.trim()) ? spec.color.trim() : null;
  // How far out each edge goes (top, right, bottom, left), where they differ: a thin design root's outline.
  const edges = Array.isArray(spec.edges) && spec.edges.length === 4 && spec.edges.every((e) => num(e, -32, 32)) ? [...spec.edges] : null;
  return color ? { key: spec.key, color, z: spec.z, pad: spec.pad, ...(edges ? { edges } : {}) } : null;
}
export const ghostWanted = () => !!bridge.ghostSpec && !!bridge.selected && bridge.mode === 'edit' && !bridge.editing;
/** Something shown in the top layer (a modal dialog, a popover, full screen), above anything the page could draw. */
function topLayerShown() {
  try {
    return !!document.fullscreenElement || !!document.querySelector(':modal, :popover-open');
  } catch {
    return !!document.querySelector('dialog[open]');
  }
}
/** Whether an element stays where it is on screen while the document scrolls: pinned itself (or, laid out as its
 *  children as a placement's wrapper is, one of the boxes it is laid out as), or by something holding it. */
function staysPut(el) {
  const pinnedBox = (e) => {
    const s = getComputedStyle(e);
    if (s.position === 'sticky' || s.position === 'fixed') return true;
    if (s.display === 'contents')
      for (const c of Object.getOwnPropertyDescriptor(Element.prototype, 'children').get.call(e)) if (pinnedBox(c)) return true;
    return false;
  };
  if (pinnedBox(el)) return true;
  for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
    const position = getComputedStyle(p).position;
    if (position === 'sticky' || position === 'fixed') return true;
  }
  return false;
}
/** Whether the page can draw the outline for this scroll: what is selected moves with the document, and nothing covers
 *  or rescales what the page draws. */
function ghostCan() {
  const els = findAll(bridge.selected).filter((el) => rectOf(el));
  if (!els.length || els.some((el) => staysPut(el)) || topLayerShown()) return false;
  const rs = getComputedStyle(document.documentElement);
  return (
    rs.transform === 'none' &&
    rs.scale === 'none' &&
    rs.rotate === 'none' &&
    rs.translate === 'none' &&
    (!rs.zoom || rs.zoom === '1' || rs.zoom === 'normal')
  );
}
/** The document scrolled: the page draws the outline until the scroll has stopped. */
export function noteGhostScroll() {
  if (!ghostWanted()) return dropGhost();
  if (!bridge.ghost)
    bridge.ghost = ghostCan()
      ? {
          refused: false,
          host: null,
          root: null,
          boxes: [],
          drawn: '',
          ltr: getComputedStyle(document.documentElement).direction !== 'rtl',
          shown: false,
          told: false,
          scrolling: true,
          showing: 0,
          endTimer: 0,
          releaseTimer: 0
        }
      : { refused: true, endTimer: 0 };
  bridge.ghost.scrolling = true;
  clearTimeout(bridge.ghost.releaseTimer);
  bridge.ghost.releaseTimer = 0;
  clearTimeout(bridge.ghost.endTimer);
  bridge.ghost.endTimer = setTimeout(releaseGhost, GHOST_HOLD_MS);
}
/** The scroll stopped, or the page went elsewhere: the editor is told, and draws its own outline again; the page's stays
 *  until the editor says it has (or GHOST_RELEASE_MS), so a frame never shows neither. */
export function releaseGhost() {
  if (!bridge.ghost) return;
  clearTimeout(bridge.ghost.endTimer);
  bridge.ghost.endTimer = 0;
  bridge.ghost.scrolling = false;
  // Never said to the editor: it never stopped drawing its own.
  if (bridge.ghost.refused || !bridge.ghost.told) return dropGhost();
  // Said, and maybe already taken back by a release before this one: the editor may still not draw its own, so the
  // page's stays until it says it does.
  bridge.ghost.shown = false;
  if (!bridge.ghost.releaseTimer) bridge.ghost.releaseTimer = setTimeout(dropGhost, GHOST_RELEASE_MS);
  scheduleRects();
}
/** Taken away at once: the editor already draws its own (or none), having changed what it draws. */
export function dropGhost() {
  if (!bridge.ghost) return;
  const was = bridge.ghost;
  bridge.ghost = null;
  clearTimeout(was.endTimer);
  clearTimeout(was.releaseTimer);
  if (was.refused) return;
  cancelAnimationFrame(was.showing);
  if (was.host) was.host.remove();
  if (was.told) scheduleRects();
}
/**
 * Draw the outline on the selection's boxes, measured this frame (in the frame's pixels), as the editor would draw it:
 * keylines of 1, 2 and 1 of its pixels, the room it gives the box, in its colour. In the document, so the compositor
 * carries it with the page, exactly where the page lays the boxes out (between pixels, as the page is, while it moves).
 */
/** The headers' boxes as parts that never overlap one another (a band between each pair of their edges, cut at each
 *  run of headers across it), as the editor's lib/header-clip has them. */
function headerArea(headers) {
  const hs = headers.filter((r) => r.width > 0 && r.height > 0);
  const ys = [...new Set(hs.flatMap((r) => [r.y, r.y + r.height]))].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i + 1 < ys.length; i++) {
    const [top, bottom] = [ys[i], ys[i + 1]];
    const runs = hs
      .filter((r) => r.y <= top && r.y + r.height >= bottom)
      .map((r) => [r.x, r.x + r.width])
      .sort((a, b) => a[0] - b[0]);
    let run = null;
    for (const [l, r] of runs) {
      if (run && l <= run[1]) run[1] = Math.max(run[1], r);
      else {
        if (run) out.push({ x: run[0], y: top, width: run[1] - run[0], height: bottom - top });
        run = [l, r];
      }
    }
    if (run) out.push({ x: run[0], y: top, width: run[1] - run[0], height: bottom - top });
  }
  return out;
}
const headerCtx = (desc) => !!desc && typeof desc.ctx === 'string' && desc.ctx.split('|')[0] === 'shell:header';
export function placeGhost(boxes, headers) {
  if (!bridge.ghost || bridge.ghost.refused) return;
  if (!ghostWanted()) return dropGhost();
  // A dialog opened over the page meanwhile would cover the outline: the editor's goes over it.
  if (bridge.ghost.scrolling && topLayerShown()) return releaseGhost();
  const { key, color, z, pad, edges } = bridge.ghostSpec;
  const [top, right, bottom, left] = (edges ?? [pad, pad, pad, pad]).map((e) => e / z);
  const root = document.documentElement;
  if (!bridge.ghost.host) {
    const host = document.createElement('div');
    host.id = GHOST_HOST;
    host.setAttribute('aria-hidden', 'true');
    // At the page's own origin before it is measured against, taking no room and no pointer.
    host.style.cssText =
      'all: initial; position: absolute; left: 0; top: 0; width: 0; height: 0; z-index: 2147483647; pointer-events: none;';
    bridge.ghost.root = host.attachShadow({ mode: 'open' });
    bridge.ghost.host = host;
    root.appendChild(host);
  }
  const at = Element.prototype.getBoundingClientRect.call(bridge.ghost.host);
  // The far edges kept inside the document: the room around a box at the very end would make the page longer or wider.
  const width = bridge.ghost.ltr ? root.scrollWidth : Infinity;
  const height = root.scrollHeight;
  const placed = boxes.filter(Boolean).map((b) => {
    const x = b.x - left - at.left;
    const y = b.y - top - at.top;
    return {
      left: x,
      top: y,
      width: Math.max(0, Math.min(b.x + b.width + right - at.left, width) - x),
      height: Math.max(0, Math.min(b.y + b.height + bottom - at.top, height) - y)
    };
  });
  // Never on the site's header (#1315), as the editor draws it: a header that stays in view while the document scrolls
  // is cut out where it is this frame. The header's own elements are outlined whole.
  const n = (v) => String(Math.round(v * 100) / 100);
  const holes = headerCtx(bridge.selected)
    ? []
    : headerArea(headers).map(
        (r) => `M${n(r.x - at.left)} ${n(r.y - at.top)}H${n(r.x + r.width - at.left)}V${n(r.y + r.height - at.top)}H${n(r.x - at.left)}Z`
      );
  // The plane reaches past every hole, however far down a long document: a hole outside it would be filled instead.
  const far =
    100000 +
    Math.ceil(
      Math.max(
        0,
        ...headers.flatMap((r) => [
          Math.abs(r.x - at.left),
          Math.abs(r.y - at.top),
          Math.abs(r.x + r.width - at.left),
          Math.abs(r.y + r.height - at.top)
        ])
      )
    );
  const clip = holes.length ? `path(evenodd, "M-${far} -${far}H${far}V${far}H-${far}Z${holes.join('')}")` : '';
  // In the document's own pixels: unchanged while the document scrolls, so nothing is drawn again for it (but a cut
  // for a header that stays in view moves with it).
  if (clip !== (bridge.ghost.clip ?? '')) {
    bridge.ghost.clip = clip;
    bridge.ghost.host.style.clipPath = clip;
  }
  const drawn = JSON.stringify([key, placed]);
  if (drawn !== bridge.ghost.drawn) {
    bridge.ghost.drawn = drawn;
    const k = (n) => `${n / z}px`;
    const ring = `inset 0 0 0 ${k(1)} #101828, inset 0 0 0 ${k(3)} ${color}, inset 0 0 0 ${k(4)} #fff`;
    while (bridge.ghost.boxes.length > placed.length) bridge.ghost.boxes.pop().remove();
    placed.forEach((p, i) => {
      let el = bridge.ghost.boxes[i];
      if (!el) {
        el = document.createElement('div');
        bridge.ghost.root.appendChild(el);
        bridge.ghost.boxes.push(el);
      }
      el.style.cssText = `position: absolute; box-sizing: border-box; left: ${p.left}px; top: ${p.top}px; width: ${p.width}px; height: ${p.height}px; border-radius: ${k(2)}; box-shadow: ${ring};`;
    });
  }
  // Said to the editor only from the frame after it was first drawn, by when it is on screen: the editor never stops
  // drawing its own before the page's shows.
  if (!bridge.ghost.shown && !bridge.ghost.showing && bridge.ghost.scrolling && placed.length) {
    bridge.ghost.showing = requestAnimationFrame(() => {
      if (!bridge.ghost) return;
      bridge.ghost.showing = 0;
      if (!bridge.ghost.scrolling) return;
      bridge.ghost.shown = true;
      bridge.ghost.told = true;
      sendRects();
    });
  }
}

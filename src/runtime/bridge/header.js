// ---------------------------------------------------------------------------
// The site's header that stays at the top of the frame, which the editor keeps what it shows clear of
// ---------------------------------------------------------------------------

import { rectOf } from './dom.js';

/**
 * How far down the frame the site's header reaches while it stays at the top (0 when it does not): as the header
 * publishes it, or, for a header of the site's own that publishes nothing, as it is styled and measured.
 */
export function coveredTop() {
  const published = getComputedStyle(document.documentElement).getPropertyValue('--so-header-offset');
  if (published) return parseFloat(published) || 0;
  let reach = 0;
  for (const header of document.querySelectorAll('header, [role="banner"]')) {
    if (header.closest('main, article, section, aside, dialog')) continue;
    const s = getComputedStyle(header);
    const box = header.getBoundingClientRect();
    const top = s.position === 'sticky' ? parseFloat(s.top) : s.position === 'fixed' ? box.top : NaN;
    // One nearer the bottom edge than the top covers nothing up here.
    if (box.height > 0 && top < innerHeight - top - box.height) reach = Math.max(reach, top + box.height);
  }
  return reach;
}
/** Whether scrolling the page cannot bring `el` clear: it is in the header that stays at the top, or fixed in the frame. */
export function heldInFrame(el) {
  for (let p = el; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const position = getComputedStyle(p).position;
    if (position === 'fixed' || (position === 'sticky' && p.matches('header, [role="banner"]'))) return true;
  }
  return false;
}

/** Whether a box is what the Fixed elements inside it are placed in, so they move with it. */
const holdsFixed = (s) =>
  [s.transform, s.translate, s.rotate, s.scale, s.perspective, s.filter, s.backdropFilter].some((v) => v && v !== 'none') ||
  /paint|layout|strict|content/.test(s.contain);

/** Whether an element is held on the screen by Fixed positioning, its own or a box's around it: no scroll moves it. */
export function screenFixed(el) {
  let held = false;
  for (let n = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
    const s = getComputedStyle(n);
    if (held && holdsFixed(s)) held = false;
    if (s.position === 'fixed') held = true;
  }
  return held;
}

/** Whether a screen-fixed element reaching into the site's header (stuck or not) is drawn in front of it there. */
export function inFront(el, headers) {
  const r = headers.length && screenFixed(el) ? rectOf(el) : null;
  if (!r) return false;
  const hits = headers.flatMap((h) => {
    const left = Math.max(r.x, h.x, 0);
    const right = Math.min(r.x + r.width, h.x + h.width, document.documentElement.clientWidth);
    const top = Math.max(r.y, h.y, 0);
    const bottom = Math.min(r.y + r.height, h.y + h.height);
    return right > left && bottom > top ? [document.elementFromPoint((left + right) / 2, (top + bottom) / 2)] : [];
  });
  // The method itself: a form's field named "contains" hides the form's own.
  return hits.length > 0 && hits.every((hit) => !!hit && Node.prototype.contains.call(el, hit));
}

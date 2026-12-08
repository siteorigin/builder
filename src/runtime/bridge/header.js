// ---------------------------------------------------------------------------
// The site's header that stays at the top of the frame, which the editor keeps what it shows clear of
// ---------------------------------------------------------------------------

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

/** Whether an element is held on the screen by Fixed positioning, its own or a box's around it: no scroll moves it. */
export function screenFixed(el) {
  for (let n = el; n && n !== document.body; n = n.parentElement)
    // A fixed box inside a transformed one moves with it, and has an offset parent.
    if (getComputedStyle(n).position === 'fixed') return n.offsetParent === null;
  return false;
}

/** Whether a screen-fixed element is drawn in front of the site's header: nothing of the header covers it there. */
export function inFront(el) {
  if (!screenFixed(el)) return false;
  const r = el.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return !!hit && el.contains(hit);
}

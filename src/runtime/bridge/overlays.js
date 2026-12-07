// ---------------------------------------------------------------------------
// Dialogs and drawers shown in place while editing (#378)
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { scheduleRects } from './rects.js';
import { occurrence } from './reveal.js';

// In Edit a component's dialog or drawer renders in its place, hidden, beside a button of the editor's own
// ([data-so-overlay-peek]) that shows it so what is inside can be selected and edited. Which ones are shown is kept
// here, by where they are on the page (see overlayKey), so a hot update that renders one afresh keeps it shown, and
// every other placement of the same design stays as it is. In Component Studio's preview, one whose UI state the
// studio previews open is marked [data-so-overlay-open] by the component itself and shows without that button.

/** Dialogs and drawers the author shows in place, by overlayKey. */
export const overlaysShown = new Set();
/** Dialogs and drawers shown for the moment, as elements, because the selection is inside one (hidden-reveal.js). */
export const overlaysRevealed = new Set();
/**
 * Where a dialog or drawer is on the page: its occurrence, and the items its placement, and each placement around it,
 * is rendered for. Copies of one placement in each row of a list share the occurrence of every element below their
 * root, which alone carries the item; copies inside copies share the inner item too.
 */
function overlayKey(host) {
  const items = [];
  for (
    let at = host.parentElement && host.parentElement.closest('[data-so-items]');
    at;
    at = at.parentElement && at.parentElement.closest('[data-so-items]')
  )
    items.push(at.getAttribute('data-so-items'));
  return occurrence(host) + '\n' + items.join('\n');
}
/**
 * Brings each dialog or drawer, and its button, in line with what the author chose and what the selection shows.
 * Every one is looked at, with its button or without (a Component Studio state previewed open leaves it out for the
 * moment), so none keeps a showing it no longer has. Safe to repeat.
 */
export function applyOverlaysShown() {
  for (const host of document.querySelectorAll('[data-so-overlay]')) {
    const on = bridge.mode === 'edit' && (overlaysShown.has(overlayKey(host)) || overlaysRevealed.has(host));
    if (host.hasAttribute('data-so-peek') !== on) host.toggleAttribute('data-so-peek', on);
  }
  for (const button of document.querySelectorAll('[data-so-overlay-peek]')) {
    const host = document.getElementById(button.getAttribute('aria-controls') || '');
    if (!host || !host.hasAttribute('data-so-overlay')) continue;
    const on = host.hasAttribute('data-so-peek');
    if (button.getAttribute('aria-expanded') !== String(on)) button.setAttribute('aria-expanded', String(on));
  }
}
/** The author's press on a dialog's button: shows it in place, or hides it again. */
export function toggleOverlayShown(button) {
  const host = document.getElementById(button.getAttribute('aria-controls') || '');
  if (!host || !host.hasAttribute('data-so-overlay')) return;
  const key = overlayKey(host);
  if (overlaysShown.has(key)) overlaysShown.delete(key);
  else overlaysShown.add(key);
  applyOverlaysShown();
  scheduleRects();
}

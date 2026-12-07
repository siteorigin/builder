// ---------------------------------------------------------------------------
// The selection shown for the moment where the page hides it (#4516)
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { anchorOf, findAll, rectOf, sameDesc } from './dom.js';
import { scheduleRects } from './rects.js';
import { applyOverlaysShown, overlaysRevealed } from './overlays.js';
import { occurrence } from './reveal.js';
import { SCROLL_WAIT_MS } from './scroll-to.js';

// An element selected in Edit that the page hides (one picked in Layers, found with Find, or jumped to from Project
// health, inside an inactive tab's panel, a closed disclosure, a dialog or drawer, or another option's content) is
// shown where it is, for as long as the selection stays inside what hid it: each of those is opened or shown for the
// moment, and put back as the page had it once the selection leaves, the page goes to Preview, or nothing is
// selected. Only the page in the editor's frame changes, never the site's files, and only in ways the page can undo:
// a class of the site's own taken off, a disclosure or a native dialog opened without the events a visitor's press
// would fire, a dialog's stand-in shown as its own button shows it. What the site's own styles hide (an element hidden
// at this screen size) stays hidden: Layers says so, and its eye shows it.

/** The classes the site's generated state code hides content with on screen (STATE_OFF_CLASS, CHOICE_OFF_CLASS). */
const OFF_CLASSES = ['so-state-off', 'so-choice-off'];

/**
 * What this module changed, element -> how to put it back: { kind: 'details' | 'dialog' | 'overlay' } or
 * { kind: 'class', removed, after: the class attribute as it was left } or { kind: 'hidden', value }.
 */
const revealed = new Map();
/** Containers the author closed or hid while the selection showed them, by where they are: not shown again for it. */
const declined = new Set();
/** The selection all this is for, and whether the page has been brought to it once (only the first reveal scrolls). */
let shownFor = null;
let scrolled = false;

/** Whether anything is shown for the moment: the page is checked again each time it is measured while it is. */
export const hiddenRevealed = () => revealed.size > 0;

/** Whether the page lays an element out where it can be outlined: a box, or a place of no size (#4515). */
const shows = (el) => !!(rectOf(el) || anchorOf(el));

/** The element and every element around it, from itself outwards. */
function chainOf(el) {
  const out = [];
  for (let a = el; a && a !== document.documentElement; a = a.parentElement) out.push(a);
  return out;
}

/** How `a` hides what is inside it (`child`, the next element down the chain, or null for `a` itself), or null. */
function hidingKind(a, child) {
  if (a.tagName === 'DETAILS') {
    // The disclosure's own summary shows while it is closed, and so does the disclosure itself.
    if (a.open || !child) return null;
    return child.tagName === 'SUMMARY' && child === a.querySelector(':scope > summary') ? null : 'details';
  }
  if (a.tagName === 'DIALOG') return a.open ? null : 'dialog';
  if (a.hasAttribute('data-so-overlay')) return a.hasAttribute('data-so-peek') || a.hasAttribute('data-so-overlay-open') ? null : 'overlay';
  if (OFF_CLASSES.some((c) => a.classList.contains(c))) return 'class';
  if (a.hasAttribute('hidden')) return 'hidden';
  return null;
}

/** What hides `el`, outermost last, with what is already shown for it here: each element, and how it hides. */
function hidersOf(el) {
  const out = [];
  const chain = chainOf(el);
  for (let i = 0; i < chain.length; i++) {
    const a = chain[i];
    const r = revealed.get(a);
    if (r) {
      out.push({ a, kind: r.kind });
      continue;
    }
    if (declined.has(occurrence(a))) continue;
    const kind = hidingKind(a, i ? chain[i - 1] : null);
    if (kind) out.push({ a, kind });
  }
  return out;
}

/** Shows what `a` hides, and notes how to put it back. */
function reveal(a, kind) {
  if (kind === 'details') a.open = true;
  else if (kind === 'dialog') {
    // In place, as a visitor never sees it: not modal, so the rest of the page can still be selected, and with no
    // event of a visitor's opening it for the site's own code to answer.
    a.setAttribute('open', '');
  } else if (kind === 'overlay') {
    overlaysRevealed.add(a);
    applyOverlaysShown();
  } else if (kind === 'class') {
    const removed = OFF_CLASSES.filter((c) => a.classList.contains(c));
    a.classList.remove(...removed);
    revealed.set(a, { kind, removed, after: a.getAttribute('class') });
    return;
  } else if (kind === 'hidden') {
    revealed.set(a, { kind, value: a.getAttribute('hidden') });
    a.removeAttribute('hidden');
    return;
  }
  revealed.set(a, { kind });
}

/**
 * Keeps one shown that the page has hidden again in the meantime without rendering it afresh (its classes set
 * again by an update to the component): shown again as it was.
 */
function keepRevealed(a, r) {
  if (r.kind === 'class') {
    const again = r.removed.filter((c) => a.classList.contains(c));
    if (!again.length) return;
    a.classList.remove(...again);
    r.after = a.getAttribute('class');
  } else if (r.kind === 'hidden' && a.hasAttribute('hidden')) a.removeAttribute('hidden');
  else if (r.kind === 'details' && !a.open) a.open = true;
  else if (r.kind === 'dialog' && !a.open) a.setAttribute('open', '');
}

/**
 * Puts back what was shown for the moment, unless the page has changed it meanwhile: a class attribute the page set
 * itself (its own state now shows the panel) is the page's, and stays.
 */
function putBack(a, r) {
  revealed.delete(a);
  if (r.kind === 'details') {
    if (a.open) a.open = false;
    // The item the inspector reveals may sit in it too: the inspector's reveal looks again (reveal.js).
    if (bridge.reveal) bridge.revealDirty = true;
  } else if (r.kind === 'dialog') {
    if (a.hasAttribute('open') && !a.matches(':modal')) a.removeAttribute('open');
  } else if (r.kind === 'overlay') {
    overlaysRevealed.delete(a);
    applyOverlaysShown();
  } else if (r.kind === 'class') {
    if (a.getAttribute('class') === r.after) a.classList.add(...r.removed);
  } else if (r.kind === 'hidden') {
    if (!a.hasAttribute('hidden')) a.setAttribute('hidden', r.value);
  }
}

/**
 * Brings the page in line with the selection: what hides it shown while it is selected and hidden, kept shown while the
 * selection stays inside it, and put back otherwise. Safe to repeat: it runs with each selection, each mode, and each
 * measurement while anything is shown or the page has changed.
 */
export function reconcileHidden() {
  bridge.hiddenDirty = false;
  if (!sameDesc(shownFor, bridge.selected)) {
    shownFor = bridge.selected;
    scrolled = false;
    declined.clear();
  }
  const selected = bridge.mode === 'edit' ? bridge.selected : null;
  let target = null;
  let need = [];
  if (selected) {
    const els = findAll(selected);
    // Inside something already shown for it (another element of an open panel, or the panel itself): kept as it is.
    target = els.find((el) => chainOf(el).some((a) => revealed.has(a))) || null;
    if (target) need = hidersOf(target);
    else if (els.length && !els.some(shows)) {
      for (const el of els) {
        need = hidersOf(el);
        if (need.length) {
          target = el;
          break;
        }
      }
    }
  }
  const wanted = new Set(need.map((h) => h.a));
  for (const [a, r] of [...revealed]) if (!wanted.has(a)) putBack(a, r);
  const fresh = [];
  for (const { a, kind } of need) {
    const r = revealed.get(a);
    if (r) keepRevealed(a, r);
    else {
      reveal(a, kind);
      fresh.push(a);
    }
  }
  if (!fresh.length) return;
  // Something else hides it as well (its own styles at this size): nothing is shown for nothing.
  if (!shows(target)) {
    for (const a of fresh) putBack(a, revealed.get(a));
    return;
  }
  // Brought into view once, as a scroll the editor asks for brings it (scrollToDesc). One shown again after a hot update
  // stays where the author has the page.
  if (!scrolled) {
    scrolled = true;
    if (!bridge.pendingScroll) bridge.pendingScroll = { desc: selected, show: true, until: performance.now() + SCROLL_WAIT_MS, after: 0 };
  }
  scheduleRects();
}

/**
 * The author closed or hid, on the page itself, a container shown for the moment (a disclosure's summary, a dialog's
 * own button): it is theirs now, and stays as they left it while this selection lasts. True when it was one.
 */
export function letGoHidden(a) {
  const r = revealed.get(a);
  if (!r) return false;
  revealed.delete(a);
  declined.add(occurrence(a));
  if (r.kind === 'overlay') {
    overlaysRevealed.delete(a);
    applyOverlaysShown();
  }
  return true;
}

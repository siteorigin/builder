// ---------------------------------------------------------------------------
// The selection shown for the moment where the page hides it (#4516)
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { anchorOf, findAll, sameDesc } from './dom.js';
import { applyOverlaysShown, overlaysRevealed } from './overlays.js';
import { occurrence, reconcileReveal } from './reveal.js';

// An element the editor asks the page to show (`scrollTo`: picked in Layers, found with Find, jumped to from Project
// health) inside something that hides it (an inactive tab's panel, another option's content, a closed disclosure, a
// dialog or drawer, a closed native dialog) has each of those shown for the moment, so it is scrolled to and outlined
// where it is. They stay shown while the selection stays inside them, and a hot update that renders them afresh shows
// them again; once the selection leaves, nothing is selected, or the page goes to Preview, each is put back as the
// page had it. Only the page in the editor's frame changes, never the site's files, and never the component's own
// state: a panel is marked (SHOWN_ATTR), which only the editor's instrumented styles know, rather than having its
// classes changed, and a disclosure or a native dialog opens without the events a visitor's press would fire. A pick
// on the page itself shows nothing new (what it picks shows already), nor does the page hiding the selection later
// by itself (a state Component Studio previews, closed); and what the site's own styles hide (an element hidden at this
// screen size) stays hidden: Layers says so, and its eye shows it.

/** The classes a component's generated state code hides content with (STATE_OFF_CLASS, CHOICE_OFF_CLASS). */
const OFF_CLASSES = ['so-state-off', 'so-choice-off'];
/** Content with one of OFF_CLASSES that the editor's styles show while editing (generator/style-rules.ts). */
const SHOWN_ATTR = 'data-so-shown';

/**
 * What this module changed: element -> each way it showed it, { kind: 'details', others } (the disclosures of its
 * named group that closed as it opened), { kind: 'dialog' | 'overlay' | 'class' } or { kind: 'hidden', value }.
 */
const revealed = new Map();
/** Containers the author closed or hid on the page while the selection was in them, by where they are. */
const declined = new Set();
/**
 * The element shown, or asked to be shown, while the selection stays on it or inside what was shown for it: { desc,
 * pending }. `pending` while it is still to be looked for: just asked (its element may not be on the page yet), or
 * back in Edit after Preview put what was shown for it back.
 */
let asked = null;

/** Whether anything is shown for the moment: the page is checked again each time it is measured while it is. */
export const hiddenRevealed = () => revealed.size > 0;
/** Whether a change to the page may need something shown, or put back. */
export const hiddenWatched = () => revealed.size > 0 || !!(asked && asked.pending);

/**
 * Whether the page lays an element out and shows it, with a box or at a place of no size (#4515). Content in a closed
 * disclosure has a box but is not shown, so a box alone is not enough.
 */
const shows = (el) => !!anchorOf(el);

/** The element and every element around it, from itself outwards. */
function chainOf(el) {
  const out = [];
  for (let a = el; a && a !== document.documentElement; a = a.parentElement) out.push(a);
  return out;
}

/** The ways `a` hides what is inside it (`child`, the next element down the chain, or null for `a` itself). */
function hidingKinds(a, child) {
  const out = [];
  // The disclosure's own summary shows while it is closed, and so does the disclosure itself.
  if (a.tagName === 'DETAILS' && !a.open && child && !(child.tagName === 'SUMMARY' && child === a.querySelector(':scope > summary')))
    out.push('details');
  if (a.tagName === 'DIALOG' && !a.open) out.push('dialog');
  if (a.hasAttribute('data-so-overlay') && !a.hasAttribute('data-so-peek') && !a.hasAttribute('data-so-overlay-open')) out.push('overlay');
  if (!a.hasAttribute(SHOWN_ATTR) && OFF_CLASSES.some((c) => a.classList.contains(c))) out.push('class');
  if (a.hasAttribute('hidden')) out.push('hidden');
  return out;
}

/** What `el` needs shown: element -> the ways it is shown, those already shown for it included. */
function needOf(el) {
  const need = new Map();
  const chain = chainOf(el);
  for (let i = 0; i < chain.length; i++) {
    const a = chain[i];
    const kinds = new Set((revealed.get(a) || []).map((r) => r.kind));
    if (!declined.has(occurrence(a))) for (const k of hidingKinds(a, i ? chain[i - 1] : null)) kinds.add(k);
    if (kinds.size) need.set(a, kinds);
  }
  return need;
}

/** Shows what `a` hides in one way, and says how to put it back. */
function reveal(a, kind) {
  if (kind === 'details') {
    // Opening one of a named group closes the others: those open again once it closes.
    const name = a.getAttribute('name');
    const others = name ? [...document.querySelectorAll('details[open]')].filter((d) => d !== a && d.getAttribute('name') === name) : [];
    a.open = true;
    return { kind, others };
  }
  // In place, not modal, so the rest of the page can still be selected, and with no event of a visitor's opening it
  // for the site's own code to answer.
  if (kind === 'dialog') a.setAttribute('open', '');
  else if (kind === 'overlay') {
    overlaysRevealed.add(a);
    applyOverlaysShown();
  }
  else if (kind === 'class') a.setAttribute(SHOWN_ATTR, '');
  else if (kind === 'hidden') {
    const value = a.getAttribute('hidden');
    a.removeAttribute('hidden');
    return { kind, value };
  }
  return { kind };
}

/** Shown again where the page hid it once more in place, without rendering it afresh. */
function keepShown(a, r) {
  if (r.kind === 'details' && !a.open) a.open = true;
  else if (r.kind === 'dialog' && !a.open) a.setAttribute('open', '');
  else if (r.kind === 'class' && !a.hasAttribute(SHOWN_ATTR)) a.setAttribute(SHOWN_ATTR, '');
  else if (r.kind === 'hidden' && a.hasAttribute('hidden')) a.removeAttribute('hidden');
}

/** Puts back one way `a` was shown, unless the page has since taken it over. True for a disclosure closed. */
function putBack(a, r) {
  if (r.kind === 'details') {
    if (!a.open) return false;
    a.open = false;
    for (const d of r.others) if (d.isConnected && !d.open) d.open = true;
    return true;
  }
  if (r.kind === 'dialog') {
    if (a.hasAttribute('open') && !a.matches(':modal')) a.removeAttribute('open');
  } else if (r.kind === 'overlay') {
    overlaysRevealed.delete(a);
    applyOverlaysShown();
  }
  else if (r.kind === 'class') a.removeAttribute(SHOWN_ATTR);
  else if (r.kind === 'hidden' && !a.hasAttribute('hidden')) a.setAttribute('hidden', r.value);
  return false;
}

/**
 * Brings the page in line with the selection: what hides the element asked for shown, kept shown while the selection
 * stays inside it, and put back otherwise. Safe to repeat: it runs with each selection, each mode and each request to
 * show, and before each measurement while anything is shown or the page has changed.
 */
export function reconcileHidden() {
  bridge.hiddenDirty = false;
  const editing = bridge.mode === 'edit';
  // Preview puts everything back; what was shown is looked for again back in Edit, while it is still selected.
  if (!editing && asked && revealed.size) asked.pending = true;
  // A hot update rendered what was shown afresh: the selection inside is looked for again.
  if (asked && [...revealed.keys()].some((a) => !a.isConnected)) asked.pending = true;
  // Inside what is shown already (another element of an open panel, the panel itself): kept, for this selection now.
  // The element asked for counts too, while the selection the editor sends with it is still on its way.
  let inside = null;
  for (const desc of editing ? [bridge.selected, asked && asked.desc] : []) {
    inside = desc && findAll(desc).find((el) => chainOf(el).some((a) => revealed.has(a)));
    if (inside) {
      asked = { desc, pending: false };
      break;
    }
  }
  const need = inside ? needOf(inside) : new Map();
  let closed = false;
  let changed = false;
  /** Puts back everything shown that `keep` does not hold. */
  const release = (keep) => {
    for (const [a, recs] of [...revealed]) {
      if (keep.has(a)) continue;
      for (const r of recs) closed = putBack(a, r) || closed;
      revealed.delete(a);
      changed = true;
    }
  };
  /** Shows each element of `want` in each of its ways, keeping what is shown already. */
  const show = (want) => {
    for (const [a, kinds] of want) {
      const recs = revealed.get(a) || [];
      for (const r of recs) keepShown(a, r);
      for (const k of kinds) {
        if (recs.some((r) => r.kind === k)) continue;
        recs.push(reveal(a, k));
        changed = true;
      }
      revealed.set(a, recs);
    }
  };
  if (!editing || !inside) release(new Set());
  if (inside) {
    release(new Set(need.keys()));
    show(need);
  } else if (editing && asked && asked.pending) {
    const els = findAll(asked.desc);
    // Still to come (inserted, or a hot update on its way): looked for again when the page changes.
    if (els.length) {
      asked.pending = false;
      // Each copy in turn (one in each row of a list) until one shows; what shows none is put back.
      if (!els.some(shows))
        for (const el of els) {
          const want = needOf(el);
          if (!want.size) continue;
          show(want);
          if (shows(el)) break;
          release(new Set());
        }
    }
  }
  // The item the inspector reveals may sit in a disclosure closed here: it is opened again for it at once.
  if (closed && bridge.reveal) reconcileReveal();
}

/**
 * The editor asks to show an element (Layers, Find, Project health, the canvas's own reveal button): it is shown where
 * the page hides it, whatever the author closed for the selection before.
 */
export function askHidden(desc) {
  asked = { desc, pending: true };
  declined.clear();
}

/** Another selection: shown for only while it is the one asked for, or inside what is shown for it. */
export function selectionChanged() {
  if (asked && !sameDesc(asked.desc, bridge.selected)) {
    asked = null;
    declined.clear();
  }
}

/**
 * The author closed or hid, on the page itself, a container (a disclosure's summary, a dialog's own button): it
 * stays as they left it while this selection lasts. True when this module had shown it that way.
 */
export function declineHidden(a, kind) {
  declined.add(occurrence(a));
  const recs = revealed.get(a);
  const r = recs && recs.find((x) => x.kind === kind);
  if (!r) return false;
  const left = recs.filter((x) => x !== r);
  if (left.length) revealed.set(a, left);
  else revealed.delete(a);
  if (kind === 'overlay') {
    overlaysRevealed.delete(a);
    applyOverlaysShown();
  }
  return true;
}

/**
 * The inspector's reveal is done with a disclosure it opened (reveal.js): one the element shown for the selection is
 * in stays open, now for the selection, and is closed once the selection leaves. True when it is.
 */
export function adoptDisclosure(d) {
  if (bridge.mode !== 'edit' || !asked || !d.isConnected || revealed.has(d)) return false;
  const summary = d.querySelector(':scope > summary');
  const within = findAll(asked.desc).some((el) => el !== d && d.contains(el) && !(summary && summary.contains(el)));
  if (!within) return false;
  revealed.set(d, [{ kind: 'details', others: [] }]);
  return true;
}

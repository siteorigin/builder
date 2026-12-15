// ---------------------------------------------------------------------------
// The selection shown for the moment where the page hides it (#4516)
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { anchorOf, findAll, sameDesc } from './dom.js';
import { scheduleRects } from './rects.js';
import { applyOverlaysShown, overlaysRevealed } from './overlays.js';
import { occurrence } from './reveal.js';
import { REVISION_WAIT_MS, SCROLL_WAIT_MS } from './scroll-to.js';

// An element the editor asks the page to show (`scrollTo`: picked in Layers, found with Find, jumped to from Project
// health) inside something that hides it (an inactive tab's panel, another option's content, a closed disclosure, a
// dialog or drawer, a closed native dialog) has each of those shown for the moment, so it is scrolled to and outlined
// where it is. They stay shown while the selection stays inside them, and a hot update that renders them afresh shows
// them again; once the selection leaves, nothing is selected, or the page goes to Preview, each is put back as the
// page had it. Only the page in the editor's frame changes, never the site's files, and never the component's own
// state: a panel, or a disclosure, is marked (SHOWN_ATTR), which only the editor's styles know (the instrumented
// components.css, the bridge's own sheet), so no class of the site's changes, no disclosure opens (none fires a toggle,
// none closes another of its group), and a native dialog takes its open attribute without a visitor's events. A pick
// on the page itself shows nothing new (what it picks shows already), nor does the page hiding the selection later by
// itself (a state Component Studio previews, closed); and what the site's own styles hide (an element hidden at this
// screen size) stays hidden: Layers says so, and its eye shows it.

/** The classes a component's generated state code hides content with (STATE_OFF_CLASS, CHOICE_OFF_CLASS). */
const OFF_CLASSES = ['so-state-off', 'so-choice-off'];
/** A panel or disclosure the editor's styles show while editing (generator/style-rules.ts, bridge.client.js). */
const SHOWN_ATTR = 'data-so-shown';

/**
 * What this module changed: element -> each way it showed it, { kind: 'details' | 'dialog' | 'overlay' | 'class' }
 * or { kind: 'hidden', value }.
 */
const revealed = new Map();
/** Containers the author closed or hid on the page while shown for the element asked for, by where they are. */
const declined = new Set();
/**
 * The element asked to be shown, and then the selection inside what was shown for it: { desc, pending, until, after }.
 * `pending` while it is still to be looked for: asked, but not on the page yet (inserted, or a hot update on its way,
 * up to `until`), or asked about a revision the page does not have yet (`after`), or rendered afresh hidden; `held`
 * while what is shown for it is kept as it is meanwhile (the selection rendered again inside it).
 */
let asked = null;
/** The end of the wait for the element asked for, checked then whether or not the page changes. */
let expiry = 0;
/**
 * Text edited on the page (an FAQ answer, #6423), kept shown in the disclosures it sits in while it stays selected:
 * { el: its element, desc: the edited text's descriptor, nth and count: which of how many copies of it (as findAll
 * lists them) it was, sel: the selection holding it once the edit is over }. The save renders the page again with each disclosure as the site has it
 * (a visitor's first state, often closed), and the text just edited stays in view where it is, outlined there.
 */
let edited = null;
/** The disclosures the edited text needs shown, as last found: a release keeps them. */
let editedHeld = new Map();

/** The element asked for is waited for, up to `ms` from now (and for revision `after`, when given). */
function pend(ms, after = 0, held = false) {
  Object.assign(asked, { pending: true, until: performance.now() + ms, after, held });
  clearTimeout(expiry);
  expiry = setTimeout(() => {
    bridge.hiddenDirty = true;
    scheduleRects();
  }, ms + 20);
}

/** Whether a change to the page may need something shown, or put back. */
export const hiddenWatched = () => revealed.size > 0 || !!(asked && asked.pending);

/**
 * The page hiding again, in place, something shown here (a code component closing its dialog, an update setting the
 * attribute afresh): no element of the page is added or removed, so the page's own watch never hears of it.
 */
let watcher = null;
const WATCHED = ['open', 'hidden', 'class', SHOWN_ATTR, 'data-so-peek'];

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

/** Whether `a` hides what is inside it in the way `kind` (`child`: the next element down the chain, or null). */
function hides(a, kind, child) {
  if (kind === 'details')
    // The disclosure's own summary shows while it is closed, and so does the disclosure itself.
    return (
      a.tagName === 'DETAILS' &&
      !a.open &&
      !a.hasAttribute(SHOWN_ATTR) &&
      !!child &&
      !(child.tagName === 'SUMMARY' && child === a.querySelector(':scope > summary'))
    );
  if (kind === 'dialog') return a.tagName === 'DIALOG' && !a.open;
  if (kind === 'overlay')
    return a.hasAttribute('data-so-overlay') && !a.hasAttribute('data-so-peek') && !a.hasAttribute('data-so-overlay-open');
  if (kind === 'class') return !a.hasAttribute(SHOWN_ATTR) && OFF_CLASSES.some((c) => a.classList.contains(c));
  return a.hasAttribute('hidden');
}
const KINDS = ['details', 'dialog', 'overlay', 'class', 'hidden'];

/**
 * What `el` needs shown: element -> { kinds: the ways it is shown, those already shown for it included, child: the
 * element below it on the way to `el` }.
 */
function needOf(el) {
  const need = new Map();
  const chain = chainOf(el);
  for (let i = 0; i < chain.length; i++) {
    const a = chain[i];
    const child = i ? chain[i - 1] : null;
    const kinds = new Set((revealed.get(a) || []).map((r) => r.kind));
    if (!declined.has(occurrence(a))) for (const k of KINDS) if (hides(a, k, child)) kinds.add(k);
    if (kinds.size) need.set(a, { kinds, child });
  }
  return need;
}

/** Shows what `a` hides in one way, and says how to put it back. */
function reveal(a, kind) {
  // In place, not modal, so the rest of the page can still be selected, and with no event of a visitor's opening it
  // for the site's own code to answer.
  if (kind === 'dialog') a.setAttribute('open', '');
  else if (kind === 'overlay') {
    overlaysRevealed.add(a);
    applyOverlaysShown();
  } else if (kind === 'class' || kind === 'details') a.setAttribute(SHOWN_ATTR, '');
  else if (kind === 'hidden') {
    const value = a.getAttribute('hidden');
    a.removeAttribute('hidden');
    return { kind, value };
  }
  return { kind };
}

/** Shown again where the page hid it once more in place, without rendering it afresh. */
function keepShown(a, r) {
  if (r.kind === 'dialog' && !a.open) a.setAttribute('open', '');
  else if ((r.kind === 'class' || r.kind === 'details') && !a.hasAttribute(SHOWN_ATTR)) a.setAttribute(SHOWN_ATTR, '');
  else if (r.kind === 'hidden' && a.hasAttribute('hidden')) a.removeAttribute('hidden');
  else if (r.kind === 'overlay' && !a.hasAttribute('data-so-peek')) applyOverlaysShown();
}

/** Puts back one way `a` was shown, unless the page has since taken it over. */
function putBack(a, r) {
  if (r.kind === 'dialog') {
    if (a.hasAttribute('open') && !a.matches(':modal')) a.removeAttribute('open');
  } else if (r.kind === 'overlay') {
    overlaysRevealed.delete(a);
    applyOverlaysShown();
  } else if (r.kind === 'class' || r.kind === 'details') {
    // Marked for another way too (a panel that is also a disclosure's body): kept for that one.
    if (!(revealed.get(a) || []).some((x) => x !== r && (x.kind === 'class' || x.kind === 'details'))) a.removeAttribute(SHOWN_ATTR);
  } else if (r.kind === 'hidden' && !a.hasAttribute('hidden')) a.setAttribute('hidden', r.value);
}

/** Puts back everything shown that `keep` does not hold, nor the edited text. */
function release(keep = new Set()) {
  for (const [a, recs] of [...revealed]) {
    if (keep.has(a) || editedHeld.has(a)) continue;
    revealed.delete(a);
    for (const r of recs) putBack(a, r);
  }
}

/**
 * Shows each element of `want` in each of its ways, keeping what is shown already. `held`: shown whether or not it
 * hides anything now (a disclosure open as the page has it), so the page closing it later hides nothing.
 */
function show(want, held = false) {
  for (const [a, { kinds, child }] of want) {
    const recs = revealed.get(a) || [];
    for (const r of recs) keepShown(a, r);
    // Each new way checked again as the page is now: what was put back a moment ago, or shown in another way (a
    // disclosure that is also a panel, marked once), can have changed it.
    for (const k of kinds)
      if (!recs.some((r) => r.kind === k) && (held || hides(a, k, child))) recs.push(held ? { ...reveal(a, k), held } : reveal(a, k));
    if (recs.length) revealed.set(a, recs);
  }
}

/** Watches what is shown here, and nothing else. */
function watchShown() {
  if (!watcher) {
    if (!revealed.size) return;
    watcher = new MutationObserver(() => {
      bridge.hiddenDirty = true;
      scheduleRects();
    });
  }
  watcher.disconnect();
  for (const a of revealed.keys()) if (a.isConnected) watcher.observe(a, { attributes: true, attributeFilter: WATCHED });
}

/** A copy of `desc` inside what is shown here, one that shows first (only one that shows, when `showing`). */
function insideOf(desc, showing = false) {
  const copies = findAll(desc).filter((el) => chainOf(el).some((a) => revealed.has(a)));
  return copies.find(shows) || (showing ? null : copies[0]) || null;
}

/**
 * Text edited on the page is held shown where it is (#6423): `el`, the copy of `desc` being edited. Every disclosure it
 * sits in (in a disclosure's body, not its summary) is marked shown as the edit begins, open or not, and stays so while
 * what is selected holds it: the save that renders it again, closed, leaves it in view. Never its `open`, so a visitor
 * still gets the site's own first state, and Preview shows the page as they find it.
 */
export function holdEdited(el, desc) {
  const copies = findAll(desc);
  const nth = copies.indexOf(el);
  edited = bridge.mode === 'edit' && nth >= 0 ? { el, desc, nth, count: copies.length, sel: null } : null;
  bridge.hiddenDirty = true;
  scheduleRects();
}

/** The edited text's copy now: its own element while the page keeps it, else the one in its place among the same copies. */
function editedEl() {
  const copies = findAll(edited.desc);
  if (edited.el.isConnected && copies.includes(edited.el)) return edited.el;
  return copies.length === edited.count ? copies[edited.nth] || null : null;
}

/** Whether what `desc` names is, holds or is inside `el`. */
const holds = (desc, el) => !!desc && findAll(desc).some((s) => s === el || s.contains(el) || el.contains(s));

/**
 * The edit of the text held has ended: held from here for the selection holding it as it ended, else let go. At once,
 * so a selection the editor makes next is never taken for it.
 */
export function editOver() {
  if (!edited || edited.sel) return;
  const el = editedEl();
  if (el && holds(bridge.selected, el)) edited.sel = bridge.selected;
  else edited = null;
  bridge.hiddenDirty = true;
  scheduleRects();
}

/** The disclosures the edited text needs shown now: none once it is let go (another selection, Preview). */
function editedNeed() {
  const need = new Map();
  if (edited && (bridge.mode !== 'edit' || (edited.sel && !sameDesc(edited.sel, bridge.selected)))) edited = null;
  const el = edited ? editedEl() : null;
  if (!el) return need;
  if (el !== edited.el) edited.el = el;
  // Held while it is edited. Once the edit is over, for as long as the selection then holding it stays: the editor's
  // selection reaches the page after the double-click that began the edit, so one from before it (the section around
  // the text) is not taken for it.
  if (!edited.sel && !(bridge.editing && bridge.editing.el === el)) {
    edited = null;
    return need;
  }
  const chain = chainOf(el);
  for (let i = 1; i < chain.length; i++) {
    const a = chain[i];
    const child = chain[i - 1];
    if (a.tagName === 'DETAILS' && !(child.tagName === 'SUMMARY' && child === a.querySelector(':scope > summary')))
      need.set(a, { kinds: new Set(['details']), child });
  }
  return need;
}

/** What was shown for the edited text alone and is no longer held is put back, before anything else looks at it. */
function dropUnheld() {
  for (const [a, recs] of [...revealed]) {
    if (editedHeld.has(a)) continue;
    const gone = recs.filter((r) => r.held);
    if (!gone.length) continue;
    const left = recs.filter((r) => !r.held);
    if (left.length) revealed.set(a, left);
    else revealed.delete(a);
    for (const r of gone) putBack(a, r);
  }
}

/**
 * Brings the page in line with the selection: what hides the element asked for shown, kept shown while the selection
 * stays inside it, and put back otherwise. Safe to repeat: it runs with each selection, each mode and each request to
 * show, and before each measurement while anything is shown or the page has changed.
 */
export function reconcileHidden() {
  bridge.hiddenDirty = false;
  editedHeld = editedNeed();
  dropUnheld();
  const now = performance.now();
  // Preview shows the page as visitors find it: what was shown is put back, and not shown again on the way back.
  if (bridge.mode !== 'edit') asked = null;
  // Asked for an element that never came: the request is over, as the scroll it came with is.
  if (asked && asked.pending && now > asked.until) asked = null;
  // A hot update rendered what was shown afresh: the selection inside is looked for again.
  if (asked && !asked.pending && [...revealed.keys()].some((a) => !a.isConnected)) pend(REVISION_WAIT_MS);
  // Asked about a revision the page does not have yet: what it shows now is not what the request is about.
  if (asked && asked.pending && asked.after > bridge.revision) {
    // The edited text is kept shown meanwhile all the same.
    show(editedHeld, true);
    watchShown();
    return;
  }
  // The page has it now: the element is waited for as long as a scroll waits for one, from now.
  if (asked && asked.pending && asked.after) pend(SCROLL_WAIT_MS);
  let inside = null;
  // Asked for: a copy inside what is shown already is taken only if it shows there; otherwise each copy is tried.
  if (asked && asked.pending) inside = insideOf(asked.desc, true);
  else if (bridge.mode === 'edit')
    for (const desc of [bridge.selected, asked && asked.desc]) {
      inside = desc ? insideOf(desc) : null;
      if (inside) {
        if (!sameDesc(desc, asked && asked.desc)) asked = { desc, pending: false, until: 0, after: 0 };
        break;
      }
    }
  if (inside) {
    asked.pending = false;
    const need = needOf(inside);
    release(new Set(need.keys()));
    show(need);
  } else if (asked && asked.pending) {
    const els = findAll(asked.desc);
    // Not on the page yet: what is shown stays shown while it is waited for, if it is being rendered again inside.
    if (els.length || !asked.held) release();
    else for (const [a, recs] of revealed) for (const r of recs) keepShown(a, r);
    if (els.length) {
      asked.pending = false;
      // Each copy in turn (one in each row of a list) until one shows; what shows none is put back.
      if (!els.some(shows))
        for (const el of els) {
          const want = needOf(el);
          if (!want.size) continue;
          show(want);
          if (shows(el)) break;
          release();
        }
    }
  } else if (asked && revealed.size && !findAll(asked.desc).length) {
    // The selection is taken off the page for a moment (rendered again elsewhere in what is shown): it is waited for,
    // with what is shown kept as it is.
    pend(REVISION_WAIT_MS, 0, true);
  } else {
    release();
    if (!asked) declined.clear();
  }
  show(editedHeld, true);
  watchShown();
}

/**
 * The editor asks to show an element (Layers, Find, Project health, the canvas's own reveal button), on the page as it
 * is at `revision` or later: it is shown where the page hides it, whatever the author closed there before.
 */
export function askHidden(desc, revision) {
  // What is shown for edited text is the request's from here too, whatever becomes of the edit's hold.
  for (const recs of revealed.values()) for (const r of recs) delete r.held;
  // Waited for as the scroll it comes with is.
  asked = { desc };
  pend(revision > bridge.revision ? REVISION_WAIT_MS : SCROLL_WAIT_MS, revision);
  declined.clear();
  bridge.hiddenDirty = true;
}

/** Another selection: shown for only while it is the one asked for, or inside what is shown for it. */
export function selectionChanged() {
  if (asked && !sameDesc(asked.desc, bridge.selected)) asked = null;
}

/**
 * The author closed or hid, on the page itself, a container shown here (a disclosure's summary, a dialog's own
 * button): it stays as they left it while the element asked for is shown. True when this module had shown it that way.
 */
export function declineHidden(a, kind) {
  if (asked) declined.add(occurrence(a));
  // A disclosure held for the edited text, closed by the author: the hold is over.
  if (edited && editedHeld.has(a)) {
    edited = null;
    editedHeld = new Map();
  }
  const recs = revealed.get(a);
  const r = recs && recs.find((x) => x.kind === kind);
  if (!r) return false;
  const left = recs.filter((x) => x !== r);
  if (left.length) revealed.set(a, left);
  else revealed.delete(a);
  putBack(a, r);
  return true;
}

/**
 * The bridge itself closed a disclosure the element asked for is in (the inspector's reveal closing one it opened,
 * reveal.js), or one taken off the page (its copy rendered afresh may hold it): it is looked for again, as one rendered
 * afresh is. The page hiding it by itself is not.
 */
export function lookAgain(d) {
  if (!asked || asked.pending || (d.isConnected && !findAll(asked.desc).some((el) => d.contains(el)))) return;
  pend(SCROLL_WAIT_MS);
  bridge.hiddenDirty = true;
}

/**
 * The author took the page over (scrolled it, pressed in it): an element the editor asked for and is still waited for
 * shows nothing new once it arrives. What is shown already stays as it is under the author's press, and so does what
 * is shown for the selection while it is rendered again inside it.
 */
export function endHiddenWait() {
  if (asked && asked.pending && !asked.held) asked = null;
}

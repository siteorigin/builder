// ---------------------------------------------------------------------------
// A form of the page marked for the editor (#6852): the one a real test would send from, or one the author asked to see
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { send } from './dom.js';
import { editorHost } from './chrome.js';
import { formFill, formShows, formWithId } from './forms.js';
import { clearTop } from './scroll-to.js';
import { coveredTop, heldInFrame } from './header.js';
import { reducedMotion } from './replay.js';

// While the author confirms a real test, the form it would send from is ringed on the page, with a tag that says so in
// words, and brought into view when it is chosen, so a form that looks like another, or sits out of view, is never
// taken for the one whose answers go. It stays until the confirmation closes, or, once sent, until the result is in.
// A form the author asks to see from the editor's list of forms (`locate`) is brought into view and ringed for a moment,
// in the canvas's selection blue and with its name, so it never reads as the real test's. The two are kept apart: asking
// to see another form while a real test is on its way rings that one too, and asking to see the tested form brings its
// own ring back into view.
//
// The rings and tags are the editor's own (a shadow root that takes no pointer and is hidden from assistive technology,
// as the scroll outline in ghost.js is), in fixed colours rather than the editor's theme: a dark edge, the colour, and
// a light edge, so one of them holds against any page. Nothing of the page itself changes: they are cut away under the
// site's header that stays in view, as the scroll outline is, kept inside the document's edges so they never make it
// longer or wider, and a tag with no room above its form is left off rather than laid over the form's first field. The
// editor hears what the tested form holds (how many answers, and the required ones still empty) and whether its tag is
// in view, as `formMarked`.

const HOST = 'so-form-mark';
/** Room between the form and its ring, and the tag's height and its gap above the ring, in the editor's pixels. */
const PAD = 8;
const TAG = 24;
const TAG_GAP = 4;
/** The ring's and tag's colours: the editor's confirmation amber and its selection blue, each 4.7:1 or more on white. */
const TEST = '#b35c00';
const LOCATE = '#1766c0';
/** The least room a tag needs across the document to say anything, in the editor's pixels: less, and it is left off. */
const TAG_MIN = 80;
/** How much of a form with no tag must show below the site's header, in the editor's pixels, for it to be in view. */
const IN_VIEW = 48;
/** How long typing in the form settles before what it holds is said again. */
const FILL_MS = 150;
/** How long a form the author asked to see stays ringed. */
const LOCATE_MS = 2400;
/** How long after a form is brought into view the frame may still change size under it (the editor's panel growing). */
const SETTLE_MS = 600;
const SEND_GLYPH =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/></svg>';
const CSS = `
  :host { all: initial; }
  .ring, .tag { position: absolute; box-sizing: border-box; pointer-events: none; }
  .ring[hidden], .tag[hidden] { display: none; }
  .ring { border-radius: calc(10px * var(--k));
    box-shadow: 0 0 0 calc(1px * var(--k)) #101828, inset 0 0 0 calc(3px * var(--k)) var(--c), inset 0 0 0 calc(4px * var(--k)) #fff; }
  .tag { display: flex; align-items: center; gap: calc(6px * var(--k)); height: calc(${TAG}px * var(--k));
    padding: 0 calc(9px * var(--k)); border-radius: calc(6px * var(--k)); background: var(--c); color: #fff;
    overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
    box-shadow: 0 0 0 calc(1px * var(--k)) #fff, 0 calc(2px * var(--k)) calc(6px * var(--k)) calc(-2px * var(--k)) rgb(16 24 40 / 0.35);
    font: 600 calc(12px * var(--k))/1 -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif;
    letter-spacing: 0.005em; -webkit-font-smoothing: antialiased; }
  .tag svg { width: calc(13px * var(--k)); height: calc(13px * var(--k)); flex: none; margin-inline-start: calc(-1px * var(--k)); }
  .tag span { overflow: hidden; text-overflow: ellipsis; }
  .ring.going, .tag.going { opacity: 0; transition: opacity 300ms ease-out; }
  @media (prefers-reduced-motion: reduce) { .ring.going, .tag.going { transition: none; } }
`;

/** The forms marked, each with its drawing: the real test's, and one the author asked to see. */
const marks = { test: null, locate: null };
/** The frame drawing them, while any is marked. */
let frame = 0;

/** The box a form takes on screen now, or null when it shows nowhere (hidden at this width, in a closed disclosure, in
 *  an inactive tab kept in the layout). */
function boxOf(form) {
  return formShows(form) ? Element.prototype.getBoundingClientRect.call(form) : null;
}

/** How far down the frame the site's header that stays at the top covers it, unless the form is in that header. */
const coveredFor = (form) => (heldInFrame(form) ? 0 : coveredTop());

/**
 * Bring the form into view the least way, clear of the site's header and with room for its tag above it: its bottom
 * up to the frame's bottom from below, its top down from above, and from its top when it is taller than the frame. Not
 * moved when it already shows whole. Instant under reduced motion.
 */
function bringIntoView(form) {
  const r = boxOf(form);
  if (!r) return;
  const k = 1 / bridge.chromeScale;
  const top = clearTop(form) + (TAG + TAG_GAP + PAD + 8) * k;
  const bottom = innerHeight - (PAD + 8) * k;
  if (r.top >= top && r.bottom <= bottom) return;
  const by = r.height > bottom - top || r.top < top ? r.top - top : r.bottom - bottom;
  window.scrollTo({ top: Math.max(0, scrollY + by), behavior: reducedMotion?.matches ? 'instant' : 'smooth' });
}

/** Bring a marked form into view now, and again if the frame changes size under it in the next moment. */
function show(mark) {
  mark.settle = { until: performance.now() + SETTLE_MS, height: innerHeight };
  bringIntoView(mark.form);
}

/** Say what the tested form holds now and whether its tag is in view, when that has changed. */
function report(mark, inView) {
  const said = { id: mark.id, shown: !!boxOf(mark.form), inView, ...formFill(mark.form) };
  const key = JSON.stringify(said);
  if (key === mark.said) return;
  mark.said = key;
  send('formMarked', said);
}

/** Draw a mark's ring and tag where its form is this frame. Whether the form can be told on the page, by its tag or
 *  else its top, below the site's header. */
function place(mark) {
  // The frame changed size just after the form was brought into view (the editor's panel opened its confirmation
  // below it): brought into view again in the frame it now has.
  if (mark.settle && performance.now() < mark.settle.until && innerHeight !== mark.settle.height) {
    mark.settle.height = innerHeight;
    bringIntoView(mark.form);
  }
  const r = boxOf(mark.form);
  const k = 1 / bridge.chromeScale;
  const root = document.documentElement;
  const at = Element.prototype.getBoundingClientRect.call(mark.host);
  const pad = PAD * k;
  const covered = coveredFor(mark.form);
  // In the document's own pixels, inside its edges: room around a form at its very end would make it longer or wider.
  const box = r && {
    left: Math.max(0, r.left - pad - at.left),
    top: Math.max(0, r.top - pad - at.top),
    right: Math.min(root.scrollWidth, r.right + pad - at.left),
    bottom: Math.min(root.scrollHeight, r.bottom + pad - at.top)
  };
  // The tag sits above the ring's top edge, where the page has room for it, as wide as its words or the ring (and
  // never past the document's far edge).
  const tagTop = box && box.top - (TAG + TAG_GAP) * k;
  const tagRoom = box && Math.min(Math.max(box.right - box.left, 140 * k), root.scrollWidth - box.left);
  const tagged = !!box && tagTop >= 0 && tagRoom >= TAG_MIN * k;
  // Cut away under the header that stays at the top, as it is this frame.
  const far = 100000 + Math.ceil(Math.max(root.scrollWidth, root.scrollHeight));
  const cut = covered > 0 ? `path("M-${far} ${Math.round((covered - at.top) * 100) / 100}H${far}V${far}H-${far}Z")` : '';
  const drawn = JSON.stringify([k, box, tagged, tagRoom, cut]);
  if (drawn !== mark.drawn) {
    mark.drawn = drawn;
    mark.host.style.setProperty('--k', String(k));
    mark.host.style.clipPath = cut;
    mark.ring.hidden = !box;
    mark.tag.hidden = !tagged;
    if (box) {
      const width = box.right - box.left;
      Object.assign(mark.ring.style, {
        left: `${box.left}px`,
        top: `${box.top}px`,
        width: `${width}px`,
        height: `${box.bottom - box.top}px`
      });
      if (tagged) Object.assign(mark.tag.style, { left: `${box.left}px`, top: `${tagTop}px`, maxWidth: `${tagRoom}px` });
    }
  }
  if (!r) return false;
  const head = tagged ? r.top - pad - (TAG + TAG_GAP) * k : r.top;
  const tall = tagged ? TAG * k : Math.min(IN_VIEW * k, r.height);
  return head >= covered - 1 && head + tall <= innerHeight;
}

/** Draw every mark this frame, and keep doing so while any is marked. */
function tick() {
  frame = 0;
  for (const kind of ['test', 'locate']) {
    const mark = marks[kind];
    if (!mark) continue;
    // The form has left the page, or the page has left Preview: the mark goes with it, and for the real test's the
    // editor hears it has gone.
    if (!mark.form.isConnected || bridge.mode !== 'preview') {
      drop(kind);
      if (kind === 'test') send('formMarked', { id: mark.id, gone: true });
      continue;
    }
    const inView = place(mark);
    if (kind === 'test') report(mark, inView);
  }
  if (marks.test || marks.locate) frame = requestAnimationFrame(tick);
}

/** Something was typed or chosen in the tested form: say what it holds once the typing settles. */
function onFill(e) {
  const mark = marks.test;
  if (!mark || !(e.target instanceof Node) || !mark.form.contains(e.target)) return;
  clearTimeout(mark.fillTimer);
  mark.fillTimer = setTimeout(() => marks.test === mark && report(mark, place(mark)), FILL_MS);
}

/** Draw a new mark of `kind` around `form`, with its tag's words. */
function make(kind, id, form, words) {
  const host = editorHost();
  host.id = `${HOST}-${kind}`;
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'all: initial; position: absolute; left: 0; top: 0; width: 0; height: 0; z-index: 2147483646; pointer-events: none;';
  host.style.setProperty('--c', kind === 'test' ? TEST : LOCATE);
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${CSS}</style><div class="ring" hidden></div><div class="tag" hidden>${kind === 'test' ? SEND_GLYPH : ''}<span></span></div>`;
  const tag = root.querySelector('.tag');
  tag.querySelector('span').textContent = words;
  document.documentElement.appendChild(host);
  const mark = { id, kind, form, host, ring: root.querySelector('.ring'), tag, drawn: '', said: '', fillTimer: 0, settle: null, timer: 0 };
  marks[kind] = mark;
  if (!frame) frame = requestAnimationFrame(tick);
  return mark;
}

/** Take a mark of `kind` off the page. */
function drop(kind) {
  const mark = marks[kind];
  if (!mark) return;
  clearTimeout(mark.fillTimer);
  clearTimeout(mark.timer);
  mark.host.remove();
  marks[kind] = null;
  if (kind === 'test') {
    document.removeEventListener('input', onFill, true);
    document.removeEventListener('change', onFill, true);
  }
  if (!marks.test && !marks.locate && frame) {
    cancelAnimationFrame(frame);
    frame = 0;
  }
}

/**
 * Mark the form the editor names (`id`). Without `locate` it is the real test's form, ringed until the editor names
 * another or none ('', or a form no longer on the page); `show` brings it into view, as when the author chooses it or
 * asks to see it again, and naming the same form again without `show` leaves the page where the author scrolled it.
 * `locate` is the name of a form the author asked to see: brought into view and ringed for a moment.
 */
export function markForm(id, showIt, locate) {
  const form = bridge.mode === 'preview' ? formWithId(id) : null;
  if (locate) {
    if (!form) return;
    // The tested form already has its ring, which says more: that one is brought back into view.
    if (marks.test?.form === form) return show(marks.test);
    drop('locate');
    const mark = make('locate', id, form, String(locate).slice(0, 120));
    mark.timer = setTimeout(() => {
      if (marks.locate !== mark) return;
      mark.ring.classList.add('going');
      mark.tag.classList.add('going');
      mark.timer = setTimeout(() => marks.locate === mark && drop('locate'), reducedMotion?.matches ? 0 : 300);
    }, LOCATE_MS);
    show(mark);
    return;
  }
  if (!form) {
    drop('test');
    if (id) send('formMarked', { id, gone: true });
    return;
  }
  if (marks.test && marks.test.form !== form) drop('test');
  if (!marks.test) {
    if (marks.locate?.form === form) drop('locate');
    make('test', id, form, 'Real test sends from this form');
    document.addEventListener('input', onFill, true);
    document.addEventListener('change', onFill, true);
  }
  // The same form under a new id (its settings changed): reported under the one the editor now knows it by.
  marks.test.id = id;
  if (showIt) show(marks.test);
}

/** Take every mark off the page. Safe to repeat. */
export function clearFormMark() {
  drop('test');
  drop('locate');
}

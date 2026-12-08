// ---------------------------------------------------------------------------
// An option of a component's design, shown before it is chosen or saved (see lib/variant-preview in the editor)
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { leftBehind } from './navigation.js';
import { CODE_ROOT_CLASS, findAll, partOwner } from './dom.js';
import { scheduleRects } from './rects.js';

/**
 * The options shown, by the editor's id for them: one pointed at in the Inspector's list (a hover), or one chosen and
 * kept until the page shows its save (a hold). Each gives the elements that carry one of its axis's classes (`prefix`
 * and the option's name) the option's class in its place, and nothing else: the site's stylesheet already holds every
 * option's rules. An option pointed at wins over one chosen for the same elements.
 * { seq, hold, prefix, cls, descs, until, deadline }
 */
const shown = new Map();
/**
 * What the options shown changed, by element and by the axis's prefix: the classes of the axis the page itself gave the
 * element (`page`), put back as they were when the option comes off, and the class shown in their place (`wrote`). A
 * class the page writes there itself since is the page's: read again, and never taken back.
 */
const changed = new Map();
/**
 * A class an element carries while an option shows on it, and no rule names: the page writing its whole class list (as
 * Svelte does) takes it away, a script adding or removing one class of its own leaves it. So a write that keeps the
 * option's class is told apart: the page gave the option itself, or only changed another class.
 */
const MARK = 'so-variant-shown';
/** How long a chosen option is kept at most, its save not handed over or never shown. */
const HOLD_MS = 15000;
/** How long one pointed at is kept at most, the editor never taking it off (it went): far past any list left open. */
const HOVER_MS = 30 * 60000;
/** A class an axis gives: the generator's variantClass, `so-<design>--<axis>-` and the option's name. */
const AXIS_PREFIX = /^so-[A-Za-z0-9_-]{1,200}--[a-zA-Z][a-zA-Z0-9]{0,39}-$/;
const OPTION = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,59}$/;
const MAX_DESCS = 512;

let observer = null;
let timer = 0;
/** The editor's port, for the page's answers (see 'stylePort' in commands.js). */
let reply = null;

const own = (el, prefix) => [...el.classList].filter((c) => c.startsWith(prefix));

/**
 * The elements an option is shown on, on the page now: those of its places that carry one of its axis's classes. A
 * place that is a code placement (a design's node, or its root, placing code) is found by its wrapper, and the class
 * lands on the code's root inside it.
 */
function carriers(p) {
  return p.descs
    .flatMap((d) => findAll(d))
    .flatMap((el) =>
      el.hasAttribute && el.hasAttribute('data-so-code')
        ? [...el.querySelectorAll(`.${CODE_ROOT_CLASS}`)].filter((r) => partOwner(r) === el)
        : [el]
    )
    .filter((el) => el.classList && own(el, p.prefix).length);
}

/**
 * Show every option on the page as it should be now, and only those: each element carrying an axis's class gets the
 * option shown for it (one pointed at over one chosen), and one no longer shown on gets back the classes the page gave
 * it. The observer's records are taken before and after, so only the page's own writes are read as the page's.
 */
function reconcile() {
  if (observer) pageWrote(observer.takeRecords());
  const want = new Map();
  const order = [...shown.values()].sort((a, b) => Number(!a.hold) - Number(!b.hold));
  for (const p of order)
    for (const el of carriers(p)) {
      const at = want.get(el) ?? new Map();
      at.set(p.prefix, p.cls);
      want.set(el, at);
    }
  let moved = false;
  const touched = new Set([...changed.keys(), ...want.keys()]);
  for (const [el, at] of changed) {
    for (const [prefix, c] of at) {
      if (want.get(el)?.has(prefix)) continue;
      // Back to what the page gave it, where it still shows what was shown in its place.
      const now = own(el, prefix);
      if (now.length === 1 && now[0] === c.wrote && !c.page.includes(c.wrote)) {
        el.classList.remove(c.wrote);
        el.classList.add(...c.page);
        moved = true;
      }
      at.delete(prefix);
    }
    if (!at.size) changed.delete(el);
  }
  for (const [el, at] of want)
    for (const [prefix, cls] of at) {
      const now = own(el, prefix);
      const c = changed.get(el)?.get(prefix);
      if (now.length === 1 && now[0] === cls) {
        // The page gives it the option itself: nothing of the editor's is left on it.
        if (c && c.page.length === 1 && c.page[0] === cls) changed.get(el).delete(prefix);
        else if (c) c.wrote = cls;
        continue;
      }
      const kept = changed.get(el) ?? new Map();
      kept.set(prefix, { page: c ? c.page : now, wrote: cls });
      changed.set(el, kept);
      el.classList.remove(...now);
      el.classList.add(cls);
      moved = true;
    }
  // Marked while something of the editor's is on it, and only then.
  for (const el of touched) {
    const left = changed.get(el)?.size ?? 0;
    if (!left) changed.delete(el);
    if (left && !el.classList.contains(MARK)) el.classList.add(MARK);
    else if (!left && el.classList.contains(MARK)) el.classList.remove(MARK);
  }
  if (observer) observer.takeRecords();
  watch();
  if (moved) scheduleRects();
}

/**
 * The page wrote some elements' classes. Where it wrote the whole list (the mark is gone: Svelte rendering it again),
 * the axis's classes it has now are the page's, the option's own included. Where it only added or took away a class of
 * its own (the mark stays), an axis's class still the option shown is the editor's, and any other is the page's.
 */
function pageWrote(records) {
  for (const r of records) {
    if (r.type !== 'attributes') continue;
    const at = changed.get(r.target);
    if (!at) continue;
    const whole = !r.target.classList.contains(MARK);
    for (const [prefix, c] of at) {
      const now = own(r.target, prefix);
      if (whole || !(now.length === 1 && now[0] === c.wrote)) at.set(prefix, { page: now, wrote: '' });
    }
  }
}

/** Watch the page while an option shows: an element it replaces or whose classes it writes gets the option again. */
function watch() {
  if (!shown.size && !changed.size) {
    observer?.disconnect();
    observer = null;
    clearTimeout(timer);
    timer = 0;
    return;
  }
  if (!observer) {
    observer = new MutationObserver((records) => {
      pageWrote(records);
      reconcile();
      settleVariants();
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  }
  // The next time an option is due to go: its deadline.
  clearTimeout(timer);
  const next = Math.min(...[...shown.values()].map((p) => p.deadline));
  if (Number.isFinite(next)) timer = setTimeout(settleVariants, Math.max(0, next - Date.now()) + 5);
}

function takeOff(id) {
  const p = shown.get(id);
  if (!p) return;
  shown.delete(id);
  if (p.hold && reply) reply({ variant: true, id, done: p.seq });
}

/** Take every option off the page (Preview, a build error): the page shows what it renders. */
export function clearVariants() {
  for (const id of [...shown.keys()]) takeOff(id);
  reconcile();
}

/**
 * Let go of each chosen option once the page has its save's revision: the page renders the option itself by then (its
 * update is applied before the revision is said to be), so the elements keep it as the page's own, whether the page
 * put new ones in their place or wrote the class into the same ones. A later revision (the page's next change: an
 * Undo) lets it go at once with what the page renders, as does an option shown past its deadline.
 */
export function settleVariants() {
  let any = false;
  const now = Date.now();
  for (const [id, p] of [...shown]) {
    const landed = p.hold && p.until !== null && bridge.revision === p.until;
    if (landed)
      for (const el of carriers(p)) {
        const c = changed.get(el)?.get(p.prefix);
        if (c) c.page = [p.cls];
      }
    if (landed || now >= p.deadline || (p.hold && p.until !== null && bridge.revision > p.until)) {
      takeOff(id);
      any = true;
    }
  }
  if (any) reconcile();
  else watch();
}

function showVariant(id, seq, m) {
  const descs = Array.isArray(m.descs) ? m.descs.slice(0, MAX_DESCS + 1) : [];
  if (
    typeof m.prefix !== 'string' ||
    !AXIS_PREFIX.test(m.prefix) ||
    typeof m.cls !== 'string' ||
    !m.cls.startsWith(m.prefix) ||
    !OPTION.test(m.cls.slice(m.prefix.length)) ||
    !descs.length ||
    descs.length > MAX_DESCS ||
    descs.some((d) => !d || typeof d.ctx !== 'string' || typeof d.node !== 'string') ||
    bridge.mode !== 'edit'
  )
    return false;
  shown.set(id, {
    seq,
    hold: m.hold === true,
    prefix: m.prefix,
    cls: m.cls,
    // Every copy of each element (one per item of a list it sits in): the save reaches them all.
    descs: descs.map((d) => ({ ctx: d.ctx, node: d.node, items: '' })),
    until: null,
    deadline: Date.now() + (m.hold === true ? HOLD_MS : HOVER_MS)
  });
  reconcile();
  return true;
}

function handoffVariant(id, seq, until) {
  const p = shown.get(id);
  // Only the save of the option shown: an earlier one's answer coming late hands nothing over.
  if (!p || p.seq !== seq || !p.hold || p.until !== null || !Number.isSafeInteger(until)) return;
  p.until = until;
  settleVariants();
}

/** A message from the editor about an option: show it, hand it to its save, or take it off. `send` answers on its port. */
export function variantPreviewMessage(p, send) {
  if (!p || typeof p !== 'object') return;
  if (send) reply = send;
  const id = String(p.id || '');
  const seq = Number(p.seq);
  if (!id || !Number.isSafeInteger(seq)) return;
  if (p.clear) {
    if (shown.get(id)?.seq === seq) {
      takeOff(id);
      reconcile();
    }
  } else if (p.handoff !== undefined) handoffVariant(id, seq, p.handoff);
  else {
    // An option for the page the editor knew the frame to show: one for a page since left shows nothing here.
    const ok = !leftBehind(p) && showVariant(id, seq, p);
    reply?.({ variant: true, id, answer: seq, shown: ok });
  }
}

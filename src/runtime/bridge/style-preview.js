// ---------------------------------------------------------------------------
// A style chosen in the Inspector, shown before its save (see lib/style-preview in the editor)
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { leftBehind } from './navigation.js';
import { cssEscape, findAll, PART_CLASS } from './dom.js';
import { scheduleRects } from './rects.js';
import { SPACING_MEDIA } from './spacing.js';

/**
 * The picks being shown, by control. Each is a stylesheet of the page's own (never the elements' inline styles, which
 * the component owns): the declarations the saved stylesheet will give a code placement's part, written for the
 * elements marked with the pick's token (data-so-sp) and inside the media query the pick was judged at, until the page
 * shows the saved change. { seq, token, desc, decls, media, el (its <style>), until, landed, deadline, raf }
 */
const stylesShown = new Map();
let styleTokens = 0;
/** What a pick can show: colour and type, as the editor's lib/style-preview offers them. */
const STYLE_PREVIEW_PROPS = new Set([
  'color',
  'opacity',
  'font-family',
  'font-size',
  'line-height',
  'font-weight',
  'font-style',
  'letter-spacing',
  'text-transform',
  'text-align'
]);
/** A value as the stylesheet writes one: words, numbers, units, var(), calc(), clamp(), color-mix() and colours. */
const STYLE_PREVIEW_VALUE = /^[a-zA-Z0-9 #%.,()+\-*/_]+$/;
/** How long after the save is on the page a pick that still differs from it is kept: then the page shows the save. */
const STYLE_HANDOFF_MS = 1000;
/** How long a pick shows at most, its save not handed over (a save that never answers). */
const STYLE_SHOW_MS = 15000;
const STYLE_MARK = 'data-so-sp';

function validStyleDecls(decls) {
  if (!Array.isArray(decls) || !decls.length || decls.length > 12) return null;
  const out = [];
  for (const d of decls) {
    if (!Array.isArray(d) || d.length !== 2) return null;
    const [prop, value] = d;
    if (!STYLE_PREVIEW_PROPS.has(prop) || typeof value !== 'string' || value.length > 300 || !STYLE_PREVIEW_VALUE.test(value)) return null;
    if (window.CSS && CSS.supports && !CSS.supports(prop, value)) return null;
    out.push([prop, value]);
  }
  return out;
}

function unmarkStyle(token, keep) {
  for (const el of document.querySelectorAll(`[${STYLE_MARK}~="${token}"]`)) {
    if (keep && keep.has(el)) continue;
    const rest = (el.getAttribute(STYLE_MARK) || '').split(' ').filter((t) => t && t !== token);
    rest.length ? el.setAttribute(STYLE_MARK, rest.join(' ')) : el.removeAttribute(STYLE_MARK);
  }
}
/** Take a pick (or every pick) off the page: its stylesheet and its marks. */
export function clearStyle(id) {
  for (const [key, p] of stylesShown) {
    if (id !== undefined && key !== id) continue;
    if (p.raf) cancelAnimationFrame(p.raf);
    p.el.remove();
    unmarkStyle(p.token);
    stylesShown.delete(key);
  }
  scheduleRects();
}
/**
 * Mark the part's elements on the page now (one the page put in place meanwhile included): only those the placement
 * gave the part's class, through the same hook that gives them its saved style, and no other part's (an element that
 * is two parts takes whichever of their rules the stylesheet writes last). Returns them.
 */
function markStyle(p) {
  const cls = PART_CLASS + p.desc.part;
  const els = new Set(
    findAll(p.desc).filter(
      (el) => el.classList && el.classList.contains(cls) && ![...el.classList].some((c) => c !== cls && c.startsWith(PART_CLASS))
    )
  );
  for (const el of els) {
    const now = (el.getAttribute(STYLE_MARK) || '').split(' ').filter(Boolean);
    if (!now.includes(p.token)) el.setAttribute(STYLE_MARK, [...now, p.token].join(' '));
  }
  // An element no longer the part's (or no longer on the page) loses the mark.
  unmarkStyle(p.token, els);
  return [...els];
}
/**
 * The rule a pick is shown with: as strong as the saved one (its part class three times, !important) and a type
 * selector more, so it wins over the value the part had whatever order the page's stylesheets come in, and loses to
 * anything stronger than that, as the saved rule does. The editor shows nothing early where a state's rule or another
 * part's could win (lib/style-preview).
 */
function styleSelector(p) {
  const cls = `.${cssEscape(PART_CLASS + p.desc.part)}`;
  return `${cls}${cls}${cls}:not(so-preview):where([${STYLE_MARK}~="${p.token}"])`;
}
function styleRule(p) {
  const body = p.decls.map(([prop, value]) => `${prop}: ${value} !important;`).join(' ');
  return `@media ${p.media} { ${styleSelector(p)} { ${body} } }`;
}
function showStyle(id, seq, desc, decls, media) {
  clearStyle(id);
  const list = validStyleDecls(decls);
  // Only at the width the pick was judged at (another size's own style may win there), and only in Edit.
  const fits = typeof media === 'string' && SPACING_MEDIA.test(media) && matchMedia(media).matches;
  if (
    !list ||
    !fits ||
    !desc ||
    typeof desc.ctx !== 'string' ||
    typeof desc.node !== 'string' ||
    typeof desc.part !== 'string' ||
    !desc.part ||
    desc.items ||
    desc.partItem ||
    bridge.mode !== 'edit'
  )
    return;
  const el = document.createElement('style');
  el.setAttribute('data-so-style-preview', '');
  const p = {
    seq,
    token: `s${++styleTokens}`,
    desc,
    decls: list,
    media,
    el,
    until: null,
    landed: false,
    deadline: Date.now() + STYLE_SHOW_MS,
    raf: 0
  };
  el.textContent = styleRule(p);
  stylesShown.set(id, p);
  markStyle(p);
  document.head.appendChild(el);
  p.raf = requestAnimationFrame(() => settleStyle(id));
  scheduleRects();
}
/**
 * Hand a pick over to its save: once the page has the revision the save made, the pick steps aside as soon as its
 * elements show the same without it, read with their transitions held within one task, so the page never paints
 * without either and nothing animates back. One that still differs is kept at most STYLE_HANDOFF_MS (a stylesheet
 * still on its way), then the page shows its save. A later revision, the page's own next change, ends it at once, as
 * does a pick shown longer than STYLE_SHOW_MS.
 */
function settleStyle(id) {
  const p = stylesShown.get(id);
  if (!p) return;
  p.raf = 0;
  if (Date.now() > p.deadline || (p.until !== null && bridge.revision > p.until)) return clearStyle(id);
  const els = markStyle(p);
  if (p.until !== null && bridge.revision === p.until) {
    if (!p.landed) {
      p.landed = true;
      p.deadline = Date.now() + STYLE_HANDOFF_MS;
    }
    const props = p.decls.map(([prop]) => prop);
    const read = () =>
      els.flatMap((el) => {
        const cs = getComputedStyle(el);
        return props.map((k) => cs.getPropertyValue(k));
      });
    // Elements being replaced (a re-render): wait for the ones that take their place, rather than compare nothing.
    if (!els.length) {
      p.raf = requestAnimationFrame(() => settleStyle(id));
      return;
    }
    // Held as strongly as the pick, so the part's own important transition (its motion styles) cannot start one.
    const hold = document.createElement('style');
    hold.textContent = `${styleSelector(p)} { transition: none !important; }`;
    document.head.appendChild(hold);
    const shown = read();
    p.el.disabled = true;
    const own = read();
    p.el.disabled = false;
    const same = own.every((v, i) => v === shown[i]);
    // Back as they were before the hold lets go, so no transition starts from the value read without the pick.
    if (!same) read();
    hold.remove();
    if (same) return clearStyle(id);
  }
  p.raf = requestAnimationFrame(() => settleStyle(id));
}
export function stylePreviewMessage(p) {
  if (!p || typeof p !== 'object') return;
  const id = String(p.id || '');
  const seq = Number(p.seq);
  if (!id || !Number.isSafeInteger(seq)) return;
  if (p.clear) {
    if (stylesShown.get(id)?.seq === seq) clearStyle(id);
  } else if (p.handoff !== undefined) handoffStyle(id, seq, p.handoff);
  // A pick for the page the editor knew the frame to show: one for a page since left shows nothing here.
  else if (!leftBehind(p)) showStyle(id, seq, p.desc, p.decls, p.media);
}
function handoffStyle(id, seq, until) {
  const p = stylesShown.get(id);
  // Only the save of the pick shown: an earlier pick's answer coming late hands nothing over.
  if (!p || p.seq !== seq || p.until !== null || !Number.isSafeInteger(until)) return;
  p.until = until;
  if (!p.raf) p.raf = requestAnimationFrame(() => settleStyle(id));
}

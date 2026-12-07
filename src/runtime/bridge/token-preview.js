// ---------------------------------------------------------------------------
// A site style (a token) changed in Site styles, shown before its save (see lib/token-preview in the editor)
// ---------------------------------------------------------------------------

import { bridge } from './state.js';

/**
 * The token changes being shown, by control. Each is a stylesheet of the page's own, last in its <head>: the custom
 * properties the saved token stylesheet will declare, under the same selectors and media queries it writes them in
 * (the light palette on :root, the dark palette's under its own). Written after the saved sheet and as strong as it,
 * each wins over it by coming later, and loses to what beats it: a theme's rule for a language or a writing direction
 * (Foundation's `:root:dir(rtl)`), a section that sets a property for itself (a dark section's own colours). Rules of
 * one change keep the saved sheet's order among themselves, so its dark palette still wins over its light one where it
 * applies. { seq, el (its <style>), names, until, landed, timer, raf }
 */
const tokensShown = new Map();
/** The most changes shown at once: a newer one takes the oldest's place. */
const MAX_TOKEN_PREVIEWS = 8;
/** The most declarations one change shows (a text style writes six a palette, a theme style variation a few dozen). */
const MAX_TOKEN_DECLS = 96;
/** The rules the saved token stylesheet writes declarations under (generator/tokens.ts, DARK_PALETTE_RULES). */
const TOKEN_RULES = new Set([
  'all|:root',
  'screen and (prefers-color-scheme: dark)|:root',
  'screen and (prefers-color-scheme: dark)|:root:not([data-so-theme="light"])',
  'screen|:root[data-so-theme="dark"]'
]);
const TOKEN_NAME = /^--so-[a-zA-Z0-9-]+$/;
/** A value as the token stylesheet writes one: words, numbers, units, var(), calc(), clamp(), color-mix() and colours. */
const TOKEN_VALUE = /^[a-zA-Z0-9 #%.,()+\-*/_]+$/;
/** Comments, and functions that load remote content, as the generator refuses them (shared/styles, isSafeCssValue). */
const TOKEN_INJECTION = /\/\*|\*\/|url\(|src\(|image-set\(|image\(|element\(|paint\(|cross-fade\(|expression\(/i;
/** Brackets must close, or the rest of the rule is read as part of the value. */
function balanced(value) {
  let depth = 0;
  for (const ch of value) {
    if (ch === '(') depth++;
    else if (ch === ')' && --depth < 0) return false;
  }
  return depth === 0;
}
/** How long after the save is on the page a change that still differs from it is kept: then the page shows the save. */
const TOKEN_HANDOFF_MS = 1500;
/** How long a change shows at most, its save not handed over (a save that never answers). */
const TOKEN_SHOW_MS = 15000;

/** The rules of a change, checked: each a media query and selector the token stylesheet writes, with its declarations. */
function validTokenRules(rules) {
  if (!Array.isArray(rules) || !rules.length) return null;
  const out = [];
  let count = 0;
  for (const r of rules) {
    if (!r || typeof r !== 'object' || typeof r.media !== 'string' || typeof r.selector !== 'string') return null;
    if (!TOKEN_RULES.has(`${r.media}|${r.selector}`) || !Array.isArray(r.decls) || !r.decls.length) return null;
    const decls = [];
    for (const d of r.decls) {
      if (!Array.isArray(d) || d.length !== 2) return null;
      const [name, value] = d;
      if (typeof name !== 'string' || !TOKEN_NAME.test(name)) return null;
      if (typeof value !== 'string' || !value.trim() || value.length > 300 || !TOKEN_VALUE.test(value)) return null;
      if (TOKEN_INJECTION.test(value) || !balanced(value)) return null;
      decls.push([name, value]);
    }
    if ((count += decls.length) > MAX_TOKEN_DECLS) return null;
    out.push({ media: r.media, selector: r.selector, decls });
  }
  return out;
}

/** Take a change (or every change) off the page. */
export function clearTokens(id) {
  for (const [key, p] of tokensShown) {
    if (id !== undefined && key !== id) continue;
    if (p.raf) cancelAnimationFrame(p.raf);
    clearTimeout(p.timer);
    p.el.remove();
    tokensShown.delete(key);
  }
}

function tokenCss(rules) {
  return rules
    .map(({ media, selector, decls }) => {
      const body = decls.map(([name, value]) => `${name}: ${value};`).join(' ');
      return media === 'all' ? `${selector} { ${body} }` : `@media ${media} { ${selector} { ${body} } }`;
    })
    .join('\n');
}

function showTokens(id, seq, rules) {
  clearTokens(id);
  const list = validTokenRules(rules);
  // Only in Edit: Preview shows the page as it is saved.
  if (!list || bridge.mode !== 'edit') return;
  // Bounded: the oldest change still shown makes way (its save has long been on its way).
  while (tokensShown.size >= MAX_TOKEN_PREVIEWS) clearTokens(tokensShown.keys().next().value);
  const el = document.createElement('style');
  el.setAttribute('data-so-token-preview', '');
  el.textContent = tokenCss(list);
  const names = [...new Set(list.flatMap((r) => r.decls.map(([name]) => name)))];
  const p = { seq, el, names, until: null, landed: false, timer: 0, raf: 0 };
  // A change whose save never answers goes at last.
  p.timer = setTimeout(() => clearTokens(id), TOKEN_SHOW_MS);
  tokensShown.set(id, p);
  // Last in the document, after the saved sheet and any change shown before: shown in the same frame.
  document.head.appendChild(el);
}

/**
 * Every transition held while the page is read without a change, however strong the element's own (a part's motion
 * styles mark theirs important): each :not() of an id no element has adds an id's strength and matches every element.
 */
const HOLD = ['', '::before', '::after'].map((pseudo) => `*:not(#so-tp-hold):not(#so-tp-hold):not(#so-tp-hold)${pseudo}`).join(', ');

/**
 * Hand a change over to its save: once the page has the revision the save made (or a later one), the change steps aside
 * as soon as the page's root has the same custom properties without it, read with every transition held within one
 * task, so the page never paints without either and nothing animates back. One that still differs is kept at most
 * TOKEN_HANDOFF_MS from then (a stylesheet still on its way), then the page shows its save; one whose save never
 * reaches the page goes TOKEN_SHOW_MS after it was shown.
 */
function settleTokens(id) {
  const p = tokensShown.get(id);
  if (!p) return;
  p.raf = 0;
  if (p.until !== null && bridge.revision >= p.until) {
    if (!p.landed) {
      p.landed = true;
      clearTimeout(p.timer);
      p.timer = setTimeout(() => clearTokens(id), TOKEN_HANDOFF_MS);
    }
    const root = document.documentElement;
    const read = () => {
      const cs = getComputedStyle(root);
      return p.names.map((name) => cs.getPropertyValue(name).trim());
    };
    const hold = document.createElement('style');
    hold.textContent = `${HOLD} { transition: none !important; }`;
    document.head.appendChild(hold);
    const shown = read();
    // Only this change is set aside: another still shown stays, as it will over this save.
    p.el.disabled = true;
    const own = read();
    p.el.disabled = false;
    const same = own.every((v, i) => v === shown[i]);
    // Back as they were before the hold lets go, so no transition starts from the value read without the change.
    if (!same) read();
    hold.remove();
    if (same) return clearTokens(id);
  }
  p.raf = requestAnimationFrame(() => settleTokens(id));
}

function handoffTokens(id, seq, until) {
  const p = tokensShown.get(id);
  // Only the save of the change shown: an earlier change's answer coming late hands nothing over.
  if (!p || p.seq !== seq || p.until !== null || !Number.isSafeInteger(until)) return;
  p.until = until;
  if (!p.raf) p.raf = requestAnimationFrame(() => settleTokens(id));
}

export function tokenPreviewMessage(p) {
  if (!p || typeof p !== 'object') return;
  const id = String(p.id || '');
  const seq = Number(p.seq);
  if (!id || !Number.isSafeInteger(seq)) return;
  if (p.clear) {
    if (tokensShown.get(id)?.seq === seq) clearTokens(id);
  } else if (p.handoff !== undefined) handoffTokens(id, seq, p.handoff);
  else showTokens(id, seq, p.rules);
}

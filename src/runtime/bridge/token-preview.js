// ---------------------------------------------------------------------------
// A site style (a token) changed in Site styles, shown before its save (see lib/token-preview in the editor)
// ---------------------------------------------------------------------------

import { bridge } from './state.js';

/**
 * The token changes being shown, by control (and, once handed to a save, by control and number, so the control's next
 * change shows beside it rather than in its place). Each is a stylesheet of the page's own, placed right after the
 * saved token stylesheet: the custom properties the save will declare, under the same selectors and media queries it
 * writes them in (the light palette on :root, the dark palette's under its own). As strong as the saved sheet and after
 * it, each wins over it, and loses to whatever beats the saved value: a stylesheet later on the page (the theme's, the
 * project's own), a theme's rule for a language or a writing direction (Foundation's `:root:dir(rtl)`), a section that
 * sets a property for itself. Rules of one change keep the saved sheet's order among themselves, so its dark palette
 * still wins over its light one where it applies. { key, seq, el (its <style>), rules, names, until, landed, timer, raf }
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
const TOKEN_VALUE = /^[a-zA-Z0-9\s#%.,()+\-*/_]+$/;
/** A text style's OpenType features and variable axes (#4527), as shared/font-features writes them. */
const FONT_SETTINGS_VALUE = /^(normal|"[A-Za-z0-9]{4}" -?\d+(\.\d+)?(, "[A-Za-z0-9]{4}" -?\d+(\.\d+)?)*)$/;
const FONT_SETTINGS_NAME = /^--so-text-[a-zA-Z0-9-]+-(features|variations)$/;
/**
 * A font stack, as a font style or a text style's family writes one (a theme style variation's font, #4594): a var() of
 * a site style, or families comma separated, each quoted (letters of any script, digits, spaces, dots, dashes and
 * underscores) or a bare name. Read one family at a time, in one pass. Only for those properties: quotes are refused
 * everywhere else.
 */
const FONT_FAMILY = /^('[\p{L}\p{N} ._-]+'|"[\p{L}\p{N} ._-]+"|-?[A-Za-z][A-Za-z0-9-]*( [A-Za-z][A-Za-z0-9-]*)*)$/u;
const FONT_VAR = /^var\(--so-[a-zA-Z0-9-]+\)$/;
function fontStack(value) {
  if (FONT_VAR.test(value)) return true;
  const families = value.split(',');
  return families.length <= 20 && families.every((f) => FONT_FAMILY.test(f.trim()));
}
const FONT_STACK_NAME = /^--so-(font-[a-zA-Z0-9-]+|text-[a-zA-Z0-9-]+-family)$/;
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
/** How long a look pointed at in the editor shows at most (#4594): the editor takes it off long before, unless it lost track. */
const TOKEN_POINTED_MS = 60000;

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
      if (typeof value !== 'string' || !value.trim() || value.length > 300) return null;
      if (
        !(FONT_SETTINGS_NAME.test(name) && FONT_SETTINGS_VALUE.test(value)) &&
        !(FONT_STACK_NAME.test(name) && fontStack(value)) &&
        !TOKEN_VALUE.test(value)
      )
        return null;
      if (TOKEN_INJECTION.test(value) || !balanced(value)) return null;
      decls.push([name, value]);
    }
    if ((count += decls.length) > MAX_TOKEN_DECLS) return null;
    out.push({ media: r.media, selector: r.selector, decls });
  }
  return out;
}

/** Take a change off the page. */
function drop(p) {
  if (p.raf) cancelAnimationFrame(p.raf);
  clearTimeout(p.timer);
  p.el.remove();
  if (tokensShown.get(p.key) === p) tokensShown.delete(p.key);
}
/** Take a control's changes (or every change) off the page. */
export function clearTokens(id) {
  for (const p of [...tokensShown.values()]) if (id === undefined || p.id === id) drop(p);
}

function tokenCss(rules) {
  return rules
    .map(({ media, selector, decls }) => {
      const body = decls.map(([name, value]) => `${name}: ${value};`).join(' ');
      return media === 'all' ? `${selector} { ${body} }` : `@media ${media} { ${selector} { ${body} } }`;
    })
    .join('\n');
}

/** The saved token stylesheet on the page (generator: src/lib/siteorigin/styles/tokens.css), the last one when there are two. */
const SAVED_SHEET = 'style[data-vite-dev-id*="siteorigin/styles/tokens.css"], link[rel="stylesheet"][href*="siteorigin/styles/tokens.css"]';
/**
 * Put a change's stylesheet in its place: right after the saved token stylesheet and the changes already shown, so it
 * comes after both and before every other stylesheet the saved one comes before. Last in <head> on a page without one.
 */
function place(el) {
  const saved = [...document.querySelectorAll(SAVED_SHEET)].pop();
  if (!saved) return void document.head.appendChild(el);
  let at = saved;
  while (at.nextElementSibling && at.nextElementSibling.hasAttribute('data-so-token-preview')) at = at.nextElementSibling;
  at.after(el);
}
/**
 * Put the changes shown back after the saved token stylesheet if it has moved past them (replaced, or moved by the
 * page), in the order they were shown, so the saved value never wins by coming later.
 */
function keepPlaced() {
  const saved = [...document.querySelectorAll(SAVED_SHEET)].pop();
  if (!saved) return;
  const els = [...document.querySelectorAll('style[data-so-token-preview]')];
  // Right after it and together: a stylesheet put between them would leave a newer change before an older one.
  let at = saved;
  if (els.every((el) => (at = at.nextElementSibling) === el)) return;
  saved.after(...els);
}

/**
 * Show a change. `pointed`: an option pointed at in the editor (a theme style variation, #4594), shown for as long as it
 * is and never handed to a save: the editor takes it off, and TOKEN_POINTED_MS is only there in case it lost track.
 */
function showTokens(id, seq, rules, pointed) {
  const now = tokensShown.get(id);
  if (now) drop(now);
  const list = validTokenRules(rules);
  // Only in Edit: Preview shows the page as it is saved.
  if (!list || bridge.mode !== 'edit') return;
  // Bounded: the oldest change still shown makes way (its save has long been on its way).
  while (tokensShown.size >= MAX_TOKEN_PREVIEWS) drop(tokensShown.values().next().value);
  const el = document.createElement('style');
  el.setAttribute('data-so-token-preview', '');
  el.textContent = tokenCss(list);
  const names = [...new Set(list.flatMap((r) => r.decls.map(([name]) => name)))];
  const p = { key: id, id, seq, el, rules: list, names, until: null, landed: false, timer: 0, raf: 0 };
  // A change whose save never answers goes at last.
  p.timer = setTimeout(() => drop(p), pointed ? TOKEN_POINTED_MS : TOKEN_SHOW_MS);
  tokensShown.set(id, p);
  // Shown in the same frame.
  keepPlaced();
  place(el);
}

/**
 * Every transition held while the page is read without a change, however strong the element's own (a part's motion
 * styles mark theirs important): each :not() of an id no element has adds an id's strength and matches every element.
 */
export const HOLD = ['', '::before', '::after'].map((pseudo) => `*:not(#so-tp-hold):not(#so-tp-hold):not(#so-tp-hold)${pseudo}`).join(', ');

const squash = (v) => v.replace(/\s+/g, ' ').trim();
/**
 * What a stylesheet declares, read once: each site style it sets, by media, selector and name (`all|:root|--so-…`), the
 * last rule's value kept. A hot update changes a <style>'s text, which gives the element a new stylesheet (the old one
 * goes with its rules), so a sheet read once never declares anything else, and a change waiting on its save reads the
 * page's rules again only when they change. Kept only for the saved token stylesheet, whose rules nothing on the page
 * edits in place.
 */
const sheetIndexes = new WeakMap();
function sheetIndex(sheet, keep) {
  const kept = sheetIndexes.get(sheet);
  if (kept) return kept;
  const index = new Map();
  let rules;
  try {
    rules = sheet.cssRules;
  } catch {
    return index;
  }
  const add = (media, r) => {
    for (const name of r.style) {
      if (!name.startsWith('--')) continue;
      const v = r.style.getPropertyValue(name);
      if (v) index.set(`${media}|${r.selectorText}|${name}`, squash(v));
    }
  };
  for (const r of rules) {
    if (r instanceof CSSStyleRule) add('all', r);
    else if (r instanceof CSSMediaRule) for (const n of r.cssRules) if (n instanceof CSSStyleRule) add(r.conditionText, n);
  }
  if (keep) sheetIndexes.set(sheet, index);
  return index;
}
/**
 * What the saved token stylesheet declares, a sheet at a time in the page's order: every stylesheet but the changes
 * shown on a page where it cannot be told apart, read each time (any of those may be edited in place).
 */
function savedIndexes() {
  const own = [...document.querySelectorAll(SAVED_SHEET)].map((n) => n.sheet).filter(Boolean);
  if (own.length) return own.map((sheet) => sheetIndex(sheet, true));
  return [...document.styleSheets]
    .filter((sheet) => !(sheet.ownerNode && sheet.ownerNode.hasAttribute && sheet.ownerNode.hasAttribute('data-so-token-preview')))
    .map((sheet) => sheetIndex(sheet, false));
}
/**
 * Whether the page's own stylesheets now declare what the change shows, rule by rule, active on the page or not (a dark
 * palette change while the canvas shows light): the last of the page's rules with the change's media and selector that
 * declares each property declares the same value; a dark rule's property no saved dark rule declares is the light one.
 */
function savedMatches(p) {
  const indexes = savedIndexes();
  const last = (key) => {
    let v;
    for (const index of indexes) if (index.has(key)) v = index.get(key);
    return v;
  };
  return p.rules.every(({ media, selector, decls }) =>
    decls.every(([name, value]) => {
      const saved = last(`${media}|${selector}|${name}`) ?? (media === 'all' ? undefined : last(`all|:root|${name}`));
      return saved === squash(value);
    })
  );
}

/**
 * Hand a change over to its save: once the page has the revision the save made (or a later one) and its stylesheets
 * declare what the change shows, the change steps aside as soon as the page's root has the same custom properties
 * without it, read once with every transition held within one task, so the page never paints without either and
 * nothing animates back. One the page still differs from is kept at most TOKEN_HANDOFF_MS from then (a stylesheet
 * still on its way, or a later change that undid it), then the page shows its save; one whose save never reaches the
 * page goes TOKEN_SHOW_MS after it was shown.
 */
/** The control a change is of: every theme style variation chosen is one, each choice under an id of its own (#4594). */
const controlOf = (id) => (id.startsWith('variation:chosen:') ? 'variation:chosen' : id);

function settleTokens(p) {
  p.raf = 0;
  if (tokensShown.get(p.key) !== p) return;
  keepPlaced();
  if (p.until !== null && bridge.revision >= p.until) {
    if (!p.landed) {
      p.landed = true;
      clearTimeout(p.timer);
      p.timer = setTimeout(() => drop(p), TOKEN_HANDOFF_MS);
    }
    if (savedMatches(p)) {
      const root = document.documentElement;
      const read = () => {
        const cs = getComputedStyle(root);
        return p.names.map((name) => squash(cs.getPropertyValue(name)));
      };
      const hold = document.createElement('style');
      hold.textContent = `${HOLD} { transition: none !important; }`;
      document.head.appendChild(hold);
      let same = false;
      // The control's earlier changes go with it (below), so they are set aside with it: one under it must not stand in
      // for what the save shows (an earlier variation chosen, whose own stylesheet the page never got).
      const aside = [p, ...[...tokensShown.values()].filter((q) => q !== p && controlOf(q.id) === controlOf(p.id) && q.seq < p.seq)];
      try {
        const shown = read();
        // Only this control's changes are set aside: another's still shown stays, as it will over this save.
        for (const q of aside) q.el.disabled = true;
        const own = read();
        for (const q of aside) q.el.disabled = false;
        same = own.every((v, i) => v === shown[i]);
        // Back as they were before the hold lets go, so no transition starts from the value read without the change.
        if (!same) read();
      } finally {
        for (const q of aside) q.el.disabled = false;
        hold.remove();
      }
      // The stylesheets say the same and the page shows the same: the change goes. Otherwise something beyond the
      // saved sheet differs, and the change waits out its time rather than read the page again every frame.
      if (same) {
        drop(p);
        // The control's earlier changes are behind this save: one kept for a palette the page doesn't show would come
        // back over it when the page next shows that palette.
        for (const q of [...tokensShown.values()]) if (controlOf(q.id) === controlOf(p.id) && q.seq < p.seq) drop(q);
      }
      return;
    }
  }
  p.raf = requestAnimationFrame(() => settleTokens(p));
}

/**
 * Take a change off as the editor asks (a look no longer pointed at, a save refused), in one step: every transition held
 * while the page takes its own values back, so nothing that follows a site style eases back from what the change showed.
 */
function letGo(p) {
  const hold = document.createElement('style');
  hold.textContent = `${HOLD} { transition: none !important; }`;
  document.head.appendChild(hold);
  drop(p);
  void document.documentElement.offsetWidth;
  hold.remove();
}

function handoffTokens(id, seq, until) {
  const p = tokensShown.get(id);
  // Only the save of the change shown: an earlier change's answer coming late hands nothing over.
  if (!p || p.seq !== seq || p.until !== null || !Number.isSafeInteger(until)) return;
  p.until = until;
  // Handed over, it keeps its place while the control shows its next change beside it.
  tokensShown.delete(id);
  p.key = `${id}#${seq}`;
  tokensShown.set(p.key, p);
  if (!p.raf) p.raf = requestAnimationFrame(() => settleTokens(p));
}

export function tokenPreviewMessage(p) {
  if (!p || typeof p !== 'object') return;
  const id = String(p.id || '');
  const seq = Number(p.seq);
  if (!id || !Number.isSafeInteger(seq)) return;
  if (p.clear) {
    // The change of that number, shown or handed over: never the control's newer one.
    const now = [tokensShown.get(id), tokensShown.get(`${id}#${seq}`)].find((x) => x && x.seq === seq);
    if (now) letGo(now);
  } else if (p.handoff !== undefined) handoffTokens(id, seq, p.handoff);
  else showTokens(id, seq, p.rules, p.pointed === true);
}

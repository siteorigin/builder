// ---------------------------------------------------------------------------
// A style chosen in the Inspector, shown before its save (see lib/style-preview in the editor)
// ---------------------------------------------------------------------------

import { bridge, measuring } from './state.js';
import { leftBehind } from './navigation.js';
import { CODE_ROOT_CLASS, findAll, PART_CLASS, partOwner } from './dom.js';
import { scheduleRects } from './rects.js';
import { NUMBER_VALUE, PART_VARIABLE, SITE_SHEET, SPACING_MEDIA } from './spacing.js';

/**
 * The picks being shown, by control. Each is a stylesheet of the page's own (never the elements' inline styles, which
 * the page owns): the declarations the saved stylesheet will give an element, written for the elements marked with the
 * pick's token (data-so-sp), as strong as the saved rule and right after the site's stylesheet, inside the media query
 * the pick was judged at, until the page shows the saved change.
 * { seq, token, desc, decls, base, times, important, cls, edge, media, el (its <style>), until, landed, deadline, raf }
 */
const stylesShown = new Map();
let styleTokens = 0;
/**
 * What a pick can show, as the editor's lib/style-preview offers it: colour and type, the box's layout, spacing, size,
 * offsets and resting transforms (a shift writes its axis's variable and the translate both axes make), and its background,
 * borders, corners and shadow.
 */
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
  'font-feature-settings',
  'font-variation-settings',
  'text-align',
  'display',
  'flex-direction',
  'justify-content',
  'align-items',
  'gap',
  'row-gap',
  'column-gap',
  'padding-block',
  'padding-inline',
  'padding-block-start',
  'padding-block-end',
  'padding-inline-start',
  'padding-inline-end',
  'margin-block-start',
  'margin-block-end',
  'margin-inline-start',
  'margin-inline-end',
  'margin-inline',
  'width',
  'min-width',
  'max-width',
  'height',
  'min-height',
  'max-height',
  // A placed box's offsets (#5204).
  'top',
  'right',
  'bottom',
  'left',
  '--_so-translate-x',
  '--_so-translate-y',
  'translate',
  'scale',
  'rotate',
  'background',
  // The longhands that paint a background's picture again, where the element can carry one.
  'background-image',
  'background-size',
  'background-position',
  'background-repeat',
  // And, where the project's layers use them, their scrolling, origin and clip (#4602).
  'background-attachment',
  'background-origin',
  'background-clip',
  '-webkit-background-clip',
  'border',
  'border-block-start',
  'border-block-end',
  'border-inline-start',
  'border-inline-end',
  'border-radius',
  'border-start-start-radius',
  'border-start-end-radius',
  'border-end-start-radius',
  'border-end-end-radius',
  'box-shadow',
  // A transform stack dragged in the Inspector, and its origins and perspective (#4600).
  'transform',
  'transform-origin',
  'backface-visibility',
  'perspective',
  'perspective-origin',
  // A link's or button's colours, which it paints from (the generator's restingDecls).
  '--so-btn-fg',
  '--so-btn-bg',
  '--so-btn-bg-hover',
  // A clip shape dragged in the Inspector's shape editor.
  'clip-path',
  // A picture's focus, dragged or stepped in the Inspector (#6935).
  'object-position'
]);
/** The starting values a shift's rule has beneath every rule (styleFallbackCss): both axes at zero. */
const STYLE_BASE_PROPS = new Set(['--_so-translate-x', '--_so-translate-y']);
/** The properties a shorthand a pick may write sets, read one by one to compare: a computed shorthand may read either way. */
const BORDER_PARTS = (edge) => ['width', 'style', 'color'].map((k) => `border-${edge}-${k}`);
const BORDER_EDGES = ['block-start', 'block-end', 'inline-start', 'inline-end'];
const STYLE_LONGHANDS = {
  background: ['background-color', 'background-image', 'background-position', 'background-size', 'background-repeat'],
  border: BORDER_EDGES.flatMap(BORDER_PARTS),
  ...Object.fromEntries(BORDER_EDGES.map((e) => [`border-${e}`, BORDER_PARTS(e)])),
  'border-radius': ['start-start', 'start-end', 'end-start', 'end-end'].map((c) => `border-${c}-radius`),
  gap: ['row-gap', 'column-gap'],
  'padding-block': ['padding-block-start', 'padding-block-end'],
  'padding-inline': ['padding-inline-start', 'padding-inline-end'],
  'margin-inline': ['margin-inline-start', 'margin-inline-end']
};
/**
 * The longest value a pick may show: a clip shape's polygon of 24 points, written out, runs past the usual 300, and so
 * can a gradient of many stops, and a stack of several transforms in 3D.
 */
const STYLE_VALUE_MAX = {
  'clip-path': 400,
  transform: 1200,
  background: 1000,
  'background-image': 1000,
  '--so-btn-bg': 1000,
  '--so-btn-bg-hover': 1000
};
/**
 * A background layer's step as it is dragged (#5952): one colour or gradient layer's paint, or where each layer lies (a
 * picture's focus). Only these of the stylesheet's own variables: never the list of pictures, which names files.
 */
const STYLE_LAYER_VARIABLE = /^--so-bg-(paint-\d{1,3}|position)$/;
/** The longest a layer's step may be: a gradient of many stops, or the place of every layer in a tall stack. */
const STYLE_LAYER_MAX = 1000;
/** A function that would fetch something: no value a pick shows needs one, and a variable takes any text. */
const STYLE_FETCHES = /\b(url|image|image-set|cross-fade|element)\s*\(/i;
/** A value as the stylesheet writes one: words, numbers, units, var(), calc(), clamp(), color-mix() and colours. */
const STYLE_PREVIEW_VALUE = /^[a-zA-Z0-9 #%.,()+\-*/_]+$/;
/** OpenType features and variable axes (#4527), as shared/font-features writes them: quoted four-letter tags and numbers. */
const FONT_SETTINGS_VALUE = /^(normal|"[A-Za-z0-9]{4}" -?\d+(\.\d+)?(, "[A-Za-z0-9]{4}" -?\d+(\.\d+)?)*)$/;
// A text style supplies both settings by token, even when the fallback wins. Match only the form
// styleToCss writes for each property. Dropping one would withhold the whole style until the save.
const FONT_SETTINGS_TOKEN = new Map([
  ['font-feature-settings', /^var\(--so-text-[a-z0-9-]+-features, normal\)$/],
  ['font-variation-settings', /^var\(--so-text-[a-z0-9-]+-variations, normal\)$/]
]);
/** The class the saved rule names: a page element's, or a placement's override of one of its parts. */
const STYLE_CLASS = /^so-[A-Za-z0-9_-]{1,300}$/;
/**
 * Classes the site's stylesheet styles a placement's parts with (see the generator's overrideClass). Not an item's
 * (`so-oi-`): the editor gives every copy of a code placement's repeated part one, to tell the copies apart, and the
 * editor shows nothing early for a part one item styles on its own (lib/style-preview).
 */
const OVERRIDE_CLASS = /^so-o-/;
/** How long after the save is on the page a pick that still differs from it is kept: then the page shows the save. */
const STYLE_HANDOFF_MS = 1000;
/** How long a pick shows at most, its save not handed over (a save that never answers). */
const STYLE_SHOW_MS = 15000;
/** How long an option pointed at in the editor shows at most (#4594): the editor takes it off long before, unless it lost track. */
const STYLE_POINTED_MS = 60000;
const STYLE_MARK = 'data-so-sp';

function validStyleDecls(decls, props, max) {
  if (!Array.isArray(decls) || decls.length > max) return null;
  const out = [];
  for (const d of decls) {
    if (!Array.isArray(d) || d.length !== 2) return null;
    const [prop, value] = d;
    // A code part's own variable takes a number (shared/part-variables.ts), shown as a style is.
    const variable = props === STYLE_PREVIEW_PROPS && PART_VARIABLE.test(prop);
    if (variable) {
      if (typeof value !== 'string' || !NUMBER_VALUE.test(value)) return null;
      out.push([prop, value]);
      continue;
    }
    const layer = props === STYLE_PREVIEW_PROPS && typeof prop === 'string' && STYLE_LAYER_VARIABLE.test(prop);
    if (!(layer || props.has(prop)) || typeof value !== 'string') return null;
    if (value.length > (layer ? STYLE_LAYER_MAX : (STYLE_VALUE_MAX[prop] ?? 300))) return null;
    const settings = FONT_SETTINGS_TOKEN.get(prop);
    if (settings ? !FONT_SETTINGS_VALUE.test(value) && !settings.test(value) : !STYLE_PREVIEW_VALUE.test(value)) return null;
    // A comment would carry on past the value, over the rest of the rule.
    if (value.includes('/*') || value.includes('*/') || STYLE_FETCHES.test(value)) return null;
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
 * The elements the pick's saved rule will reach, on the page now (one the page put in place meanwhile included): a
 * code placement's part, those the placement gave the part's class and no other part's; its root, the element the
 * placement gave its root's class; anything else, every copy of the element itself. Never one that takes another of
 * the placement's styles through a class of its own (an element that is two parts, or the root and a part, takes
 * whichever of their rules the stylesheet writes last, and one item's own styles outrank every item's).
 */
function styleTargets(p) {
  const desc = { ctx: p.desc.ctx, node: p.desc.node, items: '' };
  let els;
  if (p.desc.part) {
    const cls = PART_CLASS + p.desc.part;
    els = findAll({ ...desc, part: p.desc.part }).filter(
      (el) => el.classList && el.classList.contains(cls) && ![...el.classList].some((c) => c !== cls && c.startsWith(PART_CLASS))
    );
  } else
    els = findAll(desc).flatMap((el) =>
      el.hasAttribute('data-so-code')
        ? [...el.querySelectorAll(`.${CODE_ROOT_CLASS}`)].filter(
            (r) => partOwner(r) === el && ![...r.classList].some((c) => c.startsWith(PART_CLASS))
          )
        : [el]
    );
  return new Set(els.filter((el) => el.classList && ![...el.classList].some((c) => c !== p.cls && OVERRIDE_CLASS.test(c))));
}
/** Mark the pick's elements on the page now, and only those: one no longer the pick's (or the page's) loses the mark. */
function markStyle(p) {
  const els = styleTargets(p);
  for (const el of els) {
    const now = (el.getAttribute(STYLE_MARK) || '').split(' ').filter(Boolean);
    if (!now.includes(p.token)) el.setAttribute(STYLE_MARK, [...now, p.token].join(' '));
  }
  unmarkStyle(p.token, els);
  return [...els];
}
/**
 * The rule a pick is shown with: as strong as the saved one (an attribute weighs as a class, so the mark as many times as
 * the saved rule names its class, important where it is), right after the site's stylesheet (placeStyles). So it wins
 * over the value the element had, which the site's stylesheet gives it, and stands as the saved rule will against every
 * other stylesheet: what beats the saved rule beats it. The editor shows nothing early where a rule of the same styles
 * later in the site's stylesheet could win (another size's, a state's, a container width's: lib/style-preview).
 */
const markOf = (p) => `[${STYLE_MARK}~="${p.token}"]`;
function styleRule(p) {
  const write = ([prop, value]) => `${prop}: ${value}${p.important ? ' !important' : ''};`;
  const body = p.decls.map(write).join(' ');
  // A border where a secondary button may be drawn, again for it hovered, as the saved stylesheet writes it.
  const borders = p.edge ? p.decls.filter(([prop]) => /^border(?!.*radius)/.test(prop)) : [];
  const hover = borders.length
    ? ` ${markOf(p).repeat(p.times)}:is(a, button).so-btn--secondary:where(:hover) { ${borders.map(write).join(' ')} }`
    : '';
  // A shift's starting values beneath every rule, as the saved stylesheet writes them (styleFallbackCss).
  const base = p.base.length ? ` :where(${markOf(p)}) { ${p.base.map(([prop, value]) => `${prop}: ${value};`).join(' ')} }` : '';
  // Shown in the frame it is picked in, not eased there by the element's own transitions, so it is where it is
  // measured (the outline, the spacing handles) and the save takes over from it with nothing left moving.
  return `@media ${p.media} {${base} ${markOf(p).repeat(p.times)} { ${body} }${hover} ${holdOf(p)} { transition: none !important; } }`;
}
/**
 * Put the picks' stylesheets right after the site's own stylesheet, in the order they were shown, when the page has
 * moved them (or put another between): where the saved rule is, so the stylesheets after it still win as they will
 * over the save. Last in <head> on a page without one.
 */
function placeStyles() {
  const els = [...stylesShown.values()].map((p) => p.el);
  if (!els.length) return;
  const site = [...document.querySelectorAll(SITE_SHEET)].pop();
  if (!site) {
    if (els.some((el) => el.parentNode !== document.head)) document.head.append(...els);
    return;
  }
  let at = site;
  if (els.every((el) => (at = at.nextElementSibling) === el)) return;
  site.after(...els);
}
function showStyle(id, seq, m) {
  clearStyle(id);
  const desc = m.desc;
  const list = validStyleDecls(m.decls, STYLE_PREVIEW_PROPS, 12);
  const base = validStyleDecls(m.base ?? [], STYLE_BASE_PROPS, 2);
  const times = Number(m.times);
  // Only at the width the pick was judged at (another size's own style may win there), and only in Edit or on a
  // measuring frame, which shows the page as visitors see it and is sent picks only by Compare sizes (#6935).
  const media = m.media;
  const fits = typeof media === 'string' && SPACING_MEDIA.test(media) && matchMedia(media).matches;
  if (
    !list?.length ||
    !base ||
    base.some(([, value]) => value !== '0px') ||
    !Number.isSafeInteger(times) ||
    times < 1 ||
    times > 5 ||
    typeof m.important !== 'boolean' ||
    typeof m.cls !== 'string' ||
    !STYLE_CLASS.test(m.cls) ||
    (m.rule !== undefined && m.rule !== null && (typeof m.rule !== 'string' || !SPACING_MEDIA.test(m.rule))) ||
    !fits ||
    !desc ||
    typeof desc.ctx !== 'string' ||
    typeof desc.node !== 'string' ||
    (desc.part !== undefined && (typeof desc.part !== 'string' || !desc.part || desc.items || desc.partItem)) ||
    (bridge.mode !== 'edit' && !measuring)
  )
    return;
  const el = document.createElement('style');
  el.setAttribute('data-so-style-preview', '');
  const p = {
    seq,
    token: `s${++styleTokens}`,
    desc: { ctx: desc.ctx, node: desc.node, part: desc.part || '' },
    decls: list,
    base,
    times,
    important: m.important,
    cls: m.cls,
    edge: m.edge === true,
    rule: m.rule,
    media,
    el,
    until: null,
    landed: false,
    // An option pointed at in the editor (#4594) shows for as long as it is: the editor takes it off.
    deadline: Date.now() + (m.pointed === true ? STYLE_POINTED_MS : STYLE_SHOW_MS),
    raf: 0
  };
  el.textContent = styleRule(p);
  stylesShown.set(id, p);
  markStyle(p);
  placeStyles();
  p.raf = requestAnimationFrame(() => settleStyle(id));
  scheduleRects();
}
/**
 * Every transition held on the pick's elements while the page is read without it, however strong their own (a part's
 * motion styles mark theirs important): each :not() of an id no element has adds an id's strength.
 */
const holdOf = (p) =>
  ['', '::before', '::after'].map((pseudo) => `${markOf(p)}:not(#so-sp-hold):not(#so-sp-hold):not(#so-sp-hold)${pseudo}`).join(', ');
/**
 * The site's stylesheet's rules, by where they are (a size's query, or none for All sizes) and their selector, read once
 * per stylesheet: the page's next update of it is a stylesheet of its own, read afresh.
 */
const siteIndexes = new WeakMap();
function siteIndex(sheet) {
  let index = siteIndexes.get(sheet);
  if (index) return index;
  index = new Map();
  const add = (where, rule) => {
    const key = `${where}|${rule.selectorText}`;
    const list = index.get(key);
    list ? list.push(rule) : index.set(key, [rule]);
  };
  for (const rule of sheet.cssRules) {
    if (rule instanceof CSSStyleRule) add('', rule);
    else if (rule instanceof CSSMediaRule) for (const r of rule.cssRules) if (r instanceof CSSStyleRule) add(rule.media.mediaText, r);
  }
  siteIndexes.set(sheet, index);
  return index;
}
/** A declaration as a stylesheet gives it back once parsed, to compare with what the site's stylesheet holds. */
let scratch = null;
function parsed(prop, value) {
  scratch ??= document.createElement('div').style;
  scratch.cssText = '';
  scratch.setProperty(prop, value);
  return scratch.getPropertyValue(prop);
}
/**
 * Whether the page has the pick's save: the site's stylesheet holds its rule (the class as many times, where the size
 * says) with the pick's declarations, as important, and every element the pick shows on carries that class. Null where
 * the stylesheet cannot be read, or the pick never said where its rule is: then the page is read with and without it.
 */
function savedHas(p, els) {
  if (p.rule === undefined) return null;
  const site = [...document.querySelectorAll(SITE_SHEET)].pop();
  let index = null;
  try {
    index = site && site.sheet ? siteIndex(site.sheet) : null;
  } catch {
    index = null;
  }
  if (!index) return null;
  if (!els.every((el) => el.classList.contains(p.cls))) return false;
  const rules = index.get(`${p.rule === null ? '' : matchMedia(p.rule).media}|${`.${p.cls}`.repeat(p.times)}`);
  if (!rules) return false;
  return p.decls.every(([prop, value]) => {
    // The last of the rules that writes it, as the page takes it.
    const rule = rules.findLast((r) => r.style.getPropertyValue(prop) !== '');
    return (
      !!rule &&
      rule.style.getPropertyValue(prop) === parsed(prop, value) &&
      (rule.style.getPropertyPriority(prop) === 'important') === p.important
    );
  });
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
  placeStyles();
  const els = markStyle(p);
  if (p.until !== null && bridge.revision === p.until) {
    if (!p.landed) {
      p.landed = true;
      p.deadline = Date.now() + STYLE_HANDOFF_MS;
    }
    const props = p.decls.flatMap(([prop]) => STYLE_LONGHANDS[prop] ?? [prop]);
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
    // The save is on the page as the pick shows it: it steps aside with nothing to change. Not yet: kept.
    const saved = savedHas(p, els);
    if (saved !== null) {
      if (saved) return clearStyle(id);
      p.raf = requestAnimationFrame(() => settleStyle(id));
      return;
    }
    // Read as the page is, and again with every other pick showing at this width off: either alone can agree before
    // the save is on the page (a max width over a width; a parent's width under a child's full width). Their elements
    // are held as well while they are off, each at the width it shows at.
    const others = [...stylesShown.values()].filter((q) => q !== p && !q.el.disabled && matchMedia(q.media).matches);
    const hold = document.createElement('style');
    hold.textContent = [p, ...others].map((q) => `@media ${q.media} { ${holdOf(q)} { transition: none !important; } }`).join('\n');
    document.head.appendChild(hold);
    const agrees = () => {
      const shown = read();
      p.el.disabled = true;
      const own = read();
      p.el.disabled = false;
      return own.every((v, i) => v === shown[i]);
    };
    let same = agrees();
    if (same && others.length) {
      for (const q of others) q.el.disabled = true;
      same = agrees();
      for (const q of others) q.el.disabled = false;
    }
    // Back as they were before the hold lets go, so no transition starts from a value read without a pick.
    read();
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
    if (stylesShown.get(id)?.seq === seq) letGo(id);
  } else if (p.handoff !== undefined) handoffStyle(id, seq, p.handoff);
  // A pick for the page the editor knew the frame to show: one for a page since left shows nothing here.
  else if (!leftBehind(p)) showStyle(id, seq, p);
}
/**
 * Take a pick off as the editor asks (an option no longer pointed at, a save refused), in one step: the transitions of
 * its elements and of everything inside them (which inherits what the pick showed) held while the page takes its own
 * value back, so nothing eases back from it. Nothing else on the page is touched: a slide elsewhere goes on.
 */
const holdWithin = (p) =>
  [`${markOf(p)}`, `${markOf(p)} *`]
    .flatMap((at) => ['', '::before', '::after'].map((pseudo) => `${at}:not(#so-sp-hold):not(#so-sp-hold):not(#so-sp-hold)${pseudo}`))
    .join(', ');
function letGo(id) {
  const p = stylesShown.get(id);
  if (!p) return;
  const hold = document.createElement('style');
  hold.textContent = `${holdWithin(p)} { transition: none !important; }`;
  document.head.appendChild(hold);
  p.el.remove();
  // The page's styles worked out without the pick while the hold is on.
  void document.documentElement.offsetWidth;
  clearStyle(id);
  hold.remove();
}
function handoffStyle(id, seq, until) {
  const p = stylesShown.get(id);
  // Only the save of the pick shown: an earlier pick's answer coming late hands nothing over.
  if (!p || p.seq !== seq || p.until !== null || !Number.isSafeInteger(until)) return;
  p.until = until;
  if (!p.raf) p.raf = requestAnimationFrame(() => settleStyle(id));
}

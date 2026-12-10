import { ELEMENT_TAGS, TEXT_TAGS } from '@shared/types';

/**
 * What a theme's own stylesheet may decide about the layouts the guardrails read (engine/layout-guardrails): which
 * boxes its layout rules reach, by the classes they name (a design's element, a detached copy of one, a page's
 * element) or by tag, and whether a rule may make the page itself what an absolutely positioned element is placed in.
 * Read once per stylesheet, in passes that each look at every character a bounded number of times, so no stylesheet a
 * theme can ship slows validation down.
 */

/** Properties a theme rule can set that decide what the guardrails read. */
const DECIDING =
  /^(position|inset|inset-block(-start|-end)?|top|bottom|overflow(-x|-y|-block|-inline)?|display|grid(-[a-z-]+)?|transform|translate|rotate|scale|filter|backdrop-filter|-webkit-backdrop-filter|perspective|contain|container(-type)?|will-change|content-visibility)$/;

/**
 * Properties that can make a box what an absolutely positioned element inside it is placed in, each with the values
 * that do not. `initial`, `unset` and `revert` give each its first value, which never does.
 */
const CONTAINING: Record<string, (value: string) => boolean> = {
  position: (v) => v === 'static',
  transform: (v) => v === 'none',
  translate: (v) => v === 'none',
  rotate: (v) => v === 'none',
  scale: (v) => v === 'none',
  filter: (v) => v === 'none',
  'backdrop-filter': (v) => v === 'none',
  '-webkit-backdrop-filter': (v) => v === 'none',
  perspective: (v) => v === 'none',
  contain: (v) => v === 'none',
  'container-type': (v) => v === 'normal',
  // A name alone leaves its type normal; a type comes after a slash.
  container: (v) => v === 'none' || !v.includes('/') || v.split('/')[1].trim() === 'normal',
  'will-change': (v) => v === 'auto',
  'content-visibility': (v) => v === 'visible'
};
const containingDecl = (prop: string, value: string) => {
  const inert = Object.hasOwn(CONTAINING, prop) ? CONTAINING[prop] : undefined;
  const trimmed = value.trim();
  const v = trimmed.endsWith('!important') ? trimmed.slice(0, -'!important'.length).trim() : trimmed;
  return !!inert && !['initial', 'unset', 'revert', 'revert-layer'].includes(v) && !inert(v);
};

/** The most selectors one is read as once its `:is(…)` and `:where(…)` alternatives are apart. */
const MAX_BRANCHES = 32;
/**
 * The longest selector whose alternatives are read apart: each step of that rewrites the whole selector, so a longer
 * one (far longer than any a theme writes by hand) is read as reaching any box.
 */
const MAX_EXPANDED = 1000;
/** The most class rules a box is matched against. */
const MAX_HOOKS = 2000;

/**
 * Walk a text outside quoted strings: `visit` sees each character's index and whether it is quoted (or escaped).
 * Linear.
 */
function scan(text: string, visit: (i: number, quoted: boolean) => void): void {
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      visit(i, true);
      if (ch === '\\' && i + 1 < text.length) visit(++i, true);
      else if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      visit(i, true);
    } else visit(i, false);
  }
}

/** Each part of a text between top-level separators, passing over quoted strings, parentheses and brackets. */
function splitTop(text: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  scan(text, (i, quoted) => {
    if (quoted) return;
    const ch = text[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === sep && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  });
  out.push(text.slice(start));
  return out;
}

/** A selector without its conditions on other elements (`:has(…)`, `:not(…)`), which never name the box itself. Linear. */
function withoutConditions(selector: string): string {
  let out = '';
  let skipping = 0;
  let depth = 0;
  scan(selector, (i, quoted) => {
    const ch = selector[i];
    if (!quoted && !skipping && ch === ':' && /^:(has|not)\(/i.test(selector.slice(i, i + 5))) {
      skipping = depth + 1;
      return;
    }
    if (!quoted && ch === '(') depth++;
    if (!quoted && ch === ')') {
      depth = Math.max(0, depth - 1);
      if (skipping && depth < skipping) return void (skipping = 0);
    }
    if (!skipping) out += ch;
  });
  return out;
}

/** The first `:is(` or `:where(` outside quoted strings, and where its parenthesis closes. */
function firstAlternatives(selector: string): { at: number; open: number; close: number } | null {
  let found: { at: number; open: number; close: number } | null = null;
  let depth = 0;
  scan(selector, (i, quoted) => {
    if (quoted || (found && found.close >= 0)) return;
    const ch = selector[i];
    if (!found && ch === ':') {
      const m = /^:(is|where)\(/i.exec(selector.slice(i, i + 7));
      if (m) found = { at: i, open: i + m[0].length - 1, close: -1 };
      return;
    }
    if (!found) return;
    if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) found.close = i;
  });
  if (!found) return null;
  const f = found as { at: number; open: number; close: number };
  return { ...f, close: f.close < 0 ? selector.length : f.close };
}

/** A selector as the plain selectors its `:is(…)` and `:where(…)` alternatives make, or null for too many to read. */
function branches(selector: string, budget = { calls: MAX_BRANCHES * 4, leaves: MAX_BRANCHES }): string[] | null {
  if (--budget.calls < 0) return null;
  const call = firstAlternatives(selector);
  if (!call) return --budget.leaves >= 0 ? [selector] : null;
  const out: string[] = [];
  for (const alt of splitTop(selector.slice(call.open + 1, call.close), ',')) {
    const more = branches(selector.slice(0, call.at) + alt.trim() + selector.slice(call.close + 1), budget);
    if (!more) return null;
    out.push(...more);
  }
  return out;
}

interface Token {
  /** `.` a class; `=`, `^`, `$` or `*` the class attribute equal to, starting, ending or containing the value. */
  op: string;
  value: string;
}
const TOKEN = /\[\s*class\s*([$*^~]?)=\s*(?:'([^']*)'|"([^"]*)"|([\w-]+))(?:\s+[is])?\s*\]|\.(-?[_a-zA-Z][\w-]*)/g;
const tokensOf = (selector: string): Token[] =>
  [...selector.matchAll(TOKEN)].map((t) =>
    t[5] !== undefined ? { op: '.', value: t[5] } : { op: t[1] === '~' ? '=' : t[1] || '=', value: (t[2] ?? t[3] ?? t[4]).trim() }
  );

/** The tags a container or text can render as, for one whose tag a property chooses. */
const ANY_ELEMENT = new Set([...ELEMENT_TAGS, ...TEXT_TAGS, 'a']);

/** Pseudo-elements: a rule for one styles a box of the browser's making, never the element itself. */
const PSEUDO_ELEMENT = /::|:(before|after|first-line|first-letter|marker)\b/i;

/**
 * The element a selector styles, by tag: the tag its last compound names, '*' for any element, or null when it styles
 * a pseudo-element (a box of the browser's making).
 */
function subjectTag(selector: string): string | null {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  scan(selector, (i, quoted) => {
    if (quoted) return;
    const ch = selector[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (depth === 0 && /[\s>+~]/.test(ch)) {
      parts.push(selector.slice(start, i));
      start = i + 1;
    }
  });
  parts.push(selector.slice(start));
  const last =
    parts
      .map((p) => p.trim())
      .filter(Boolean)
      .pop() ?? '';
  if (PSEUDO_ELEMENT.test(last)) return null;
  const tag = /^[a-zA-Z][\w-]*/.exec(last)?.[0];
  return tag ? tag.toLowerCase() : '*';
}

/** One rule that may decide a layout, by the classes it names: any one element class, and every modifier. */
interface HookRule {
  any: Token[];
  all: Token[];
}

export interface ThemeLayoutRules {
  /** A rule may make the page itself (`main`, `body`) something an absolutely positioned element is placed in. */
  page: boolean;
  /** Whether a rule may reach a box with these classes and tags it may render as (undefined: any), or what is inside it. */
  reaches(classes: string[], tags?: string[]): boolean;
}

/**
 * Every rule of a stylesheet: its selector list and its own declarations (those of rules nested inside it are their
 * own rules), without comments. One pass, passing over comments and quoted strings.
 */
export function rulesOf(css: string): Array<{ selector: string; body: string; depth: number }> {
  const out: Array<{ selector: string; body: string; depth: number }> = [];
  // Each open block: its selector, and the statements written directly inside it.
  const open: Array<{ selector: string; text: string }> = [];
  // The statement being read: a declaration once a semicolon or the block's end closes it, a selector once a brace opens.
  let pending = '';
  let quote = '';
  const flush = () => {
    if (open.length) open[open.length - 1].text += pending;
    pending = '';
  };
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (quote) {
      pending += ch;
      if (ch === '\\' && i + 1 < css.length) pending += css[++i];
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      pending += ch;
    } else if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end < 0 ? css.length : end + 1;
    } else if (ch === '{') {
      open.push({ selector: pending.trim(), text: '' });
      pending = '';
    } else if (ch === '}') {
      flush();
      const block = open.pop();
      if (block) out.push({ selector: block.selector, body: block.text, depth: open.length });
    } else {
      pending += ch;
      if (ch === ';') flush();
    }
  }
  return out;
}

const cache = new Map<string, ThemeLayoutRules>();
const paintCache = new Map<string, ThemeLayoutRules>();

/**
 * Properties a theme rule can set that decide how text is painted (pipeline/element-contrast): its colour, what is
 * behind it, and anything that fades or blends either. `color: inherit` (or `currentcolor`, `unset`) only keeps the
 * colour the text already has, so it decides nothing, unless it is important and so beats the element's own colour.
 */
const PAINTING =
  /^(color|-webkit-text-fill-color|background(-color|-image|-clip|-blend-mode)?|opacity|filter|backdrop-filter|-webkit-backdrop-filter|mix-blend-mode)$/;
const paints = (d: { prop: string; value: string }) =>
  PAINTING.test(d.prop) && !(d.prop === 'color' && /^(inherit|currentcolor|unset)$/.test(d.value));

/**
 * Which boxes a theme's rules may paint (see `themeLayoutRules`, read the same way): rules that set a box's text colour
 * or background, or fade it, by the classes they name or by tag. Its `page` is not read.
 */
export function themePaintRules(css: string): ThemeLayoutRules {
  const cached = paintCache.get(css);
  if (cached) return cached;
  const rules = readRules(css, paints);
  paintCache.set(css, rules);
  return rules;
}

/** What a stylesheet's rules may do to how large text is (see `themeFontRules`). */
export interface FontRules {
  /** Rules that may set a box's size (or its weight) over its own: naming a class, or important. */
  size: ThemeLayoutRules;
  weight: ThemeLayoutRules;
  /** Any rule that may set it, a plain one by tag too, which sizes a box whose own rules set none. */
  anySize: ThemeLayoutRules;
  anyWeight: ThemeLayoutRules;
}

const fontCache = new Map<string, FontRules>();
const SIZING = /^(font|font-size|zoom)$/;
const WEIGHING = /^(font|font-weight)$/;
const important = (d: { value: string }) => /!\s*important/.test(d.value);

/**
 * Which boxes a stylesheet's rules may make the text of larger or bolder than their own styles say
 * (pipeline/element-contrast), read the same way as `themeLayoutRules`. Their `page` is not read.
 */
export function themeFontRules(css: string): FontRules {
  const cached = fontCache.get(css);
  if (cached) return cached;
  const sizing = (d: { prop: string }) => SIZING.test(d.prop);
  const weighing = (d: { prop: string }) => WEIGHING.test(d.prop);
  const rules: FontRules = {
    size: readRules(css, sizing, (d) => sizing(d) && important(d)),
    weight: readRules(css, weighing, (d) => weighing(d) && important(d)),
    anySize: readRules(css, sizing),
    anyWeight: readRules(css, weighing)
  };
  fontCache.set(css, rules);
  return rules;
}

export function themeLayoutRules(css: string): ThemeLayoutRules {
  const cached = cache.get(css);
  if (cached) return cached;
  const rules = readRules(css, (d) => DECIDING.test(d.prop));
  cache.set(css, rules);
  return rules;
}

/**
 * The rules of a stylesheet whose declarations `decides` picks out, as `ThemeLayoutRules` reads them; a rule naming no
 * class counts only when `byTag` picks one of its declarations out too.
 */
function readRules(
  css: string,
  decides: (d: { prop: string; value: string }) => boolean,
  byTag: (d: { prop: string; value: string }) => boolean = decides
): ThemeLayoutRules {
  let page = false;
  /** Tags a rule naming no class may lay out ('*' for any element). */
  const tags = new Set<string>();
  const hooks: HookRule[] = [];
  for (const { selector, body } of rulesOf(css)) {
    // An at-rule's own block (a font face, a media query's wrapper), or a keyframe of an animation, styles no element.
    if (!selector || selector.startsWith('@') || splitTop(selector, ',').every((s) => /^(from|to|[\d.]+%)$/.test(s.trim()))) continue;
    const decls = splitTop(body, ';').flatMap((d) => {
      const colon = d.indexOf(':');
      return colon > 0
        ? [
            {
              prop: d.slice(0, colon).trim().toLowerCase(),
              value: d
                .slice(colon + 1)
                .trim()
                .toLowerCase()
            }
          ]
        : [];
    });
    if (!decls.some(decides)) continue;
    const containing = decls.some((d) => containingDecl(d.prop, d.value));
    for (const one of splitTop(selector, ',')) {
      // Too many alternatives to read apart: it may reach any box, and the page.
      const plain = withoutConditions(one);
      const each = plain.length > MAX_EXPANDED ? null : branches(plain);
      if (!each) {
        tags.add('*');
        if (containing) page = true;
        continue;
      }
      for (const branch of each) {
        const tokens = tokensOf(branch);
        if (tokens.length) {
          // A modifier (`--layout-sticky-split`) narrows the rule to boxes that carry it; a detached copy's prefix is none.
          const modifier = (t: Token) => t.value.replace(/^so--d-/, '').includes('--');
          hooks.push({ any: tokens.filter((t) => !modifier(t)), all: tokens.filter(modifier) });
          continue;
        }
        const tag = subjectTag(branch);
        if (tag === null || !decls.some(byTag)) continue;
        // The site's own wrappers are these (its app root is a div): positioning one may position the page.
        if (tag === 'html' || tag === 'body' || tag === 'main' || tag === 'div' || tag === '*' || /#main\b/.test(branch))
          page ||= containing;
        if (tag !== 'html' && tag !== 'body') tags.add(tag);
      }
    }
  }
  // So many class rules that matching each box against them all would slow every validation: read as reaching any box.
  if (hooks.length > MAX_HOOKS) tags.add('*');
  const anyElement = [...tags].some((t) => ANY_ELEMENT.has(t));
  const matches = (classes: string[], t: Token) =>
    t.op === '^'
      ? classes.join(' ').startsWith(t.value)
      : classes.some((c) => (t.op === '.' || t.op === '=' ? c === t.value : t.op === '*' ? c.includes(t.value) : c.endsWith(t.value)));
  const rules: ThemeLayoutRules = {
    page,
    reaches: (classes, as) =>
      tags.has('*') ||
      (as === undefined ? anyElement : as.some((t) => tags.has(t.toLowerCase()))) ||
      (classes.length > 0 &&
        hooks.some((r) => (r.any.length === 0 || r.any.some((t) => matches(classes, t))) && r.all.every((t) => matches(classes, t))))
  };
  return rules;
}

/** The value a theme's rules give one custom property on an element (see `themePropertyRules`). */
export interface PropertyRules {
  /**
   * The value the rules give an element with these classes (`own`, in the order its markup writes them), inside
   * elements with `around` (all their classes, when known): the strongest rule naming them, the last of those in the
   * stylesheet. Undefined when none does; null when a rule this can't read exactly (one inside a condition, one naming
   * elements around while those are not known, or one this can't weigh) may, and could outweigh the strongest it can.
   */
  valueFor(own: readonly string[], around?: readonly string[]): string | null | undefined;
  /** As `valueFor`, with how strong the winner is, or the strongest a rule that may apply could be. */
  lookup(own: readonly string[], around?: readonly string[]): PropertyLookup;
}

/** How strong a rule is: whether it is important, then the classes its selector weighs (none in `:where()`). */
export interface RuleWeight {
  important: boolean;
  weight: number;
}
/** A rule's value and weight; one not known, with the strongest weight it may have; or none. */
export type PropertyLookup = (RuleWeight & { value: string }) | (RuleWeight & { unknown: true }) | undefined;
/** Whether `a` outweighs `b` for certain: more important, or as important and heavier. */
export const outweighs = (a: RuleWeight, b: RuleWeight) => (a.important !== b.important ? a.important : a.weight > b.weight);

const propertyCache = new Map<string, PropertyRules>();
/** A class test as written, its value untrimmed: a space in `[class*='--tone-inverse ']` ends the class. */
const classTests = (compound: string): Token[] =>
  [...compound.matchAll(TOKEN)].map((t) =>
    t[5] !== undefined ? { op: '.', value: t[5] } : { op: t[1] === '~' ? '=' : t[1] || '=', value: t[2] ?? t[3] ?? t[4] }
  );
/** A selector without its `:where(…)` groups, which weigh nothing. */
function withoutWhere(selector: string): string {
  let out = '';
  let skipping = 0;
  let depth = 0;
  scan(selector, (i, quoted) => {
    const ch = selector[i];
    if (!quoted && !skipping && ch === ':' && /^:where\(/i.test(selector.slice(i, i + 7))) {
      skipping = depth + 1;
      return;
    }
    if (!quoted && ch === '(') depth++;
    if (!quoted && ch === ')') {
      depth = Math.max(0, depth - 1);
      if (skipping && depth < skipping) return void (skipping = 0);
    }
    if (!skipping) out += ch;
  });
  return out;
}
/** A selector's compounds, split at its combinators; null when one is other than a descendant (`>`, `+`, `~`). */
function compoundsOf(selector: string): string[] | null {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  let other = false;
  scan(selector, (i, quoted) => {
    if (quoted) return;
    const ch = selector[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (depth === 0 && /[\s>+~]/.test(ch)) {
      if (ch !== ' ' && ch !== '\t' && ch !== '\n') other = true;
      out.push(selector.slice(start, i));
      start = i + 1;
    }
  });
  out.push(selector.slice(start));
  return other ? null : out.map((c) => c.trim()).filter(Boolean);
}

/**
 * Which elements a stylesheet's rules give a custom property, and what (#5386): `--so-surface-ink`, the colour a theme
 * draws text in on a ground it paints (Foundation's dark and brand tones, and its call to action's panel), which its
 * cards and lighter tones put back. Read exactly where each compound of a selector is classes alone (`.so-surface`,
 * `[class*='--tone-']`, alternatives of them in `:where()`) and its combinators are descendants; any other that sets
 * it may give it to any element its last compound names, and one that names no class, to any element.
 */
export function themePropertyRules(css: string, prop: string): PropertyRules {
  const key = `${prop}\n${css}`;
  const cached = propertyCache.get(key);
  if (cached) return cached;
  /** Each selector read exactly: the class tests of the element and of those around it, how strong it is, the value. */
  const exact: Array<RuleWeight & { subject: Token[]; above: Token[][]; value: string }> = [];
  /**
   * Tests of the element a selector read only in part names: one passing them may get the property, from a rule that
   * may be as strong as any (an ID, a pseudo-class, a cascade layer or a condition around it): only its importance is
   * known.
   */
  const loose: Array<RuleWeight & { tests: Token[] }> = [];
  /** A rule naming no class, or one too long to read, that may reach any element: the strongest of them. */
  let anywhere: RuleWeight | undefined;
  const reachesAny = (important: boolean) => {
    if (!anywhere || (important && !anywhere.important)) anywhere = { important, weight: Infinity };
  };
  for (const { selector, body, depth } of rulesOf(css)) {
    if (!selector || selector.startsWith('@')) continue;
    // The block's last declaration of it, an important one over any after it that is not.
    let value: string | undefined;
    let important = false;
    for (const d of splitTop(body, ';')) {
      const colon = d.indexOf(':');
      if (colon <= 0 || d.slice(0, colon).trim() !== prop) continue;
      const v = d.slice(colon + 1).trim();
      const marked = /!\s*important\s*$/i.test(v);
      if (marked || !important) [value, important] = [v, marked];
    }
    if (value === undefined) continue;
    for (const one of splitTop(selector, ',').map((x) => x.trim())) {
      const each = one.length > MAX_EXPANDED ? null : branches(one);
      if (!each) {
        reachesAny(important);
        continue;
      }
      // Alternatives in `:is()` weigh as their strongest, whichever matched: read loosely.
      const weighed = withoutWhere(one);
      const weight = /:is\(/i.test(weighed) ? null : classTests(weighed).length;
      for (const branch of each) {
        const parts = compoundsOf(branch.trim());
        const subject = classTests(subjectOf(branch.trim()));
        // Naming no class, it may reach any element.
        if (!subject.length) {
          reachesAny(important);
          continue;
        }
        const plain = (c: string) => c.replace(TOKEN, '') === '' || c.replace(TOKEN, '') === '*';
        // One element around at most, named by one class, which the classes around (of every element, together) can say
        // is there: not how its class list starts or ends.
        const single = (c: string) =>
          classTests(c).length === 1 && classTests(c).every((t) => t.op !== '^' && t.op !== '$' && !/\s/.test(t.value));
        if (depth === 0 && weight !== null && parts && parts.length <= 2 && parts.every(plain) && parts.slice(0, -1).every(single))
          exact.push({ subject: classTests(parts.at(-1)!), above: parts.slice(0, -1).map(classTests), weight, important, value });
        else loose.push({ tests: subject, weight: Infinity, important });
      }
    }
  }
  // So many that matching each element against them all would slow every validation: not read.
  const unread = exact.length + loose.length > MAX_HOOKS;
  const passes = (classes: readonly string[], attr: string, t: Token) =>
    t.op === '.' || t.op === '='
      ? classes.includes(t.value)
      : t.op === '^'
        ? attr.startsWith(t.value)
        : t.op === '$'
          ? attr.endsWith(t.value)
          : attr.includes(t.value);
  const any: PropertyLookup = { unknown: true, important: true, weight: Infinity };
  const lookup = (own: readonly string[], around?: readonly string[]): PropertyLookup => {
    if (unread) return any;
    const attr = own.join(' ');
    let won: (RuleWeight & { value: string }) | undefined;
    /** The strongest rule that may apply, which this can't tell. */
    let maybe: RuleWeight | undefined = anywhere;
    const may = (r: RuleWeight) => {
      if (!maybe || outweighs(r, maybe)) maybe = { important: r.important, weight: r.weight };
    };
    for (const r of loose) if (r.tests.every((t) => passes(own, attr, t))) may(r);
    for (const r of exact) {
      if (!r.subject.every((t) => passes(own, attr, t))) continue;
      if (r.above.length) {
        if (!around) {
          may(r);
          continue;
        }
        // Each element around is read by its classes alone: one of them has the class, or one class holds the text.
        if (!r.above.every((ts) => ts.every((t) => (t.op === '*' ? around.some((c) => c.includes(t.value)) : around.includes(t.value)))))
          continue;
      }
      if (!won || !outweighs(won, r)) won = { important: r.important, weight: r.weight, value: r.value };
    }
    // One that may apply decides unless the one known outweighs it for certain.
    if (maybe && !(won && outweighs(won, maybe))) return { unknown: true, ...maybe };
    return won;
  };
  const rules: PropertyRules = {
    lookup,
    valueFor(own, around) {
      const found = lookup(own, around);
      return found === undefined ? undefined : 'unknown' in found ? null : found.value;
    }
  };
  propertyCache.set(key, rules);
  return rules;
}

/** A selector's last compound: the element it styles. */
function subjectOf(selector: string): string {
  let depth = 0;
  let start = 0;
  scan(selector, (i, quoted) => {
    if (quoted) return;
    const ch = selector[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (depth === 0 && /[\s>+~]/.test(ch)) start = i + 1;
  });
  return selector.slice(start);
}

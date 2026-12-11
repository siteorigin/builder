/**
 * The colors and fonts a plain website's stylesheets declare outright (#5513), offered at the import's review as
 * defaults for the site's own styles. Only what is written down is read: the custom properties of `:root` (and
 * `html`), and `color`, `background-color` and `font-family` of the top-level `body` and `h1` to `h6` rules. There is
 * no cascade here: no class or descendant selector, no media query, no shorthand (`font`, `background`) and no rule
 * inside another is read, and a value that is a `var()` is followed only when it is the whole value and the custom
 * property is a literal. Whatever can't be read is left out without failing anything: a stylesheet is read as far as
 * it makes sense, and a declaration that doesn't parse is skipped.
 */
import { parseColor, toHex6 } from '@shared/color';
import type { ImportEntry } from '@shared/dtcg';

/** The longest stylesheet read, in characters (the import takes at most 1 MB a file). */
const MAX_CHARS = 1_100_000;
/** The most rules looked at in a stylesheet, and the most declarations kept from the rules read. */
const MAX_RULES = 20_000;
/** The longest value kept. */
const MAX_VALUE = 400;
/** The most custom colors offered beside those that name a role. */
const MAX_OWN_COLORS = 12;
/** How many `var()` references are followed before a value is given up on. */
const MAX_VAR_DEPTH = 6;

type Role = 'color' | 'background' | 'font';
type Where = 'root' | 'body' | 'heading';

/** One declaration of one stylesheet: where, which, as written, and whether it was `!important`. */
interface Declared {
  where: Where;
  /** The heading's level (1 to 6) for a heading; 0 otherwise. */
  level: number;
  /** A custom property's name (`--brand`), or the role of a plain declaration. */
  prop: string | Role;
  value: string;
  important: boolean;
}

/** Declarations read from stylesheets, in the order the stylesheets are given. */
export interface CssDeclarations {
  list: Declared[];
}

/** `text` without its comments, and with every quoted string kept whole: an unclosed comment runs to the end. */
function withoutComments(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"' || c === "'") {
      const end = stringEnd(text, i);
      out += text.slice(i, end);
      i = end;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
      out += ' ';
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Where the string starting at `from` ends: after its closing quote, at a line break (CSS ends a bad string there), or at the end. */
function stringEnd(text: string, from: number): number {
  const q = text[from];
  for (let i = from + 1; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === q) return i + 1;
    else if (text[i] === '\n') return i;
  }
  return text.length;
}

/** The index of the `}` closing the block opened just before `from`, or the end of `text` when it never closes. */
function blockEnd(text: string, from: number): number {
  let depth = 1;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") i = stringEnd(text, i) - 1;
    else if (c === '\\') i++;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  return text.length;
}

/** The declarations at the top of a rule's block `body`: a nested rule's own are never read, and one with no `:` is skipped. */
function declarationsOf(body: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  let start = 0;
  let depth = 0;
  let paren = 0;
  const take = (end: number) => {
    const piece = body.slice(start, end);
    const colon = piece.indexOf(':');
    if (colon > 0) out.push([piece.slice(0, colon).trim(), piece.slice(colon + 1).trim()]);
  };
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '"' || c === "'") i = stringEnd(body, i) - 1;
    else if (c === '\\') i++;
    else if (c === '(') paren++;
    else if (c === ')') paren = Math.max(0, paren - 1);
    else if (c === '{') {
      if (depth === 0) start = i + 1; // what came before the `{` named a nested rule, not a declaration
      depth++;
    } else if (c === '}') {
      depth = Math.max(0, depth - 1);
      if (depth === 0) start = i + 1;
    } else if (c === ';' && depth === 0 && paren === 0) {
      take(i);
      start = i + 1;
    }
  }
  if (depth === 0) take(body.length);
  return out;
}

/** What a selector of a rule is, among the ones read: the root, the body, or a heading's level. */
function placeOf(selector: string): { where: Where; level: number } | null {
  const s = selector.trim().toLowerCase();
  if (s === ':root' || s === 'html') return { where: 'root', level: 0 };
  if (s === 'body') return { where: 'body', level: 0 };
  const h = /^h([1-6])$/.exec(s);
  return h ? { where: 'heading', level: Number(h[1]) } : null;
}

const ROLES: Record<string, Role> = { color: 'color', 'background-color': 'background', 'font-family': 'font' };

/**
 * What the stylesheet `css` declares of the colors and fonts read (above). Never throws: what can't be read is left out.
 */
export function readCssDeclarations(css: string): CssDeclarations {
  const list: Declared[] = [];
  let text: string;
  try {
    text = withoutComments(css.length > MAX_CHARS ? css.slice(0, MAX_CHARS) : css);
  } catch {
    return { list };
  }
  let i = 0;
  let rules = 0;
  let prelude = 0;
  while (i < text.length && rules < MAX_RULES) {
    const c = text[i];
    if (c === '"' || c === "'") {
      i = stringEnd(text, i);
    } else if (c === '\\') {
      i += 2;
    } else if (c === ';') {
      // A statement with no block (`@import`, `@charset`) ends here.
      i++;
      prelude = i;
    } else if (c === '}') {
      // A stray closing brace: what came before it is not a rule.
      i++;
      prelude = i;
    } else if (c === '{') {
      rules++;
      const head = text.slice(prelude, i).trim();
      const end = blockEnd(text, i + 1);
      // An at-rule's block (`@media`, `@font-face`, `@layer`, `@supports`) is conditional or not a rule of the page: left out whole.
      if (!head.startsWith('@')) {
        const places = head
          .split(',')
          .map(placeOf)
          .filter((p): p is NonNullable<typeof p> => !!p);
        if (places.length) {
          for (const [name, raw] of declarationsOf(text.slice(i + 1, end))) {
            const important = /!\s*important\s*$/i.test(raw);
            const value = raw.replace(/!\s*important\s*$/i, '').trim();
            if (!value || value.length > MAX_VALUE) continue;
            const lower = name.toLowerCase();
            for (const p of places) {
              if (p.where === 'root') {
                // A custom property's name is case-sensitive.
                if (/^--[\w-]+$/.test(name)) list.push({ ...p, prop: name, value, important });
              } else if (Object.hasOwn(ROLES, lower)) list.push({ ...p, prop: ROLES[lower], value, important });
            }
          }
        }
      }
      i = end + 1;
      prelude = i;
    } else {
      i++;
    }
  }
  return { list };
}

/** The declarations of several stylesheets, in the order the pages load them: a later one wins over an earlier. */
export function mergeCssDeclarations(sheets: readonly CssDeclarations[]): CssDeclarations {
  return { list: sheets.flatMap((s) => s.list) };
}

/** The `var()` in `value` followed through the root's custom properties to a literal, or null when it can't be. */
function resolveVar(value: string, vars: ReadonlyMap<string, string>, depth = 0): string | null {
  const m = /^var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*))?\)$/i.exec(value.trim());
  if (!m) return /\bvar\(|\benv\(|\battr\(|\bcalc\(/i.test(value) ? null : value.trim();
  if (depth >= MAX_VAR_DEPTH) return null;
  const next = vars.get(m[1]);
  if (next !== undefined) return resolveVar(next, vars, depth + 1);
  return m[2] !== undefined ? resolveVar(m[2], vars, depth + 1) : null;
}

/** The winning value of each (place, prop): `!important` over plain, then the later declaration. */
function winners(list: readonly Declared[]): Map<string, Declared> {
  const best = new Map<string, Declared>();
  for (const d of list) {
    const key = `${d.where}:${d.level}:${d.prop}`;
    const old = best.get(key);
    if (!old || d.important || !old.important) best.set(key, d);
  }
  return best;
}

/** A CSS color as `#rrggbb`, or null for one with see-through or one that isn't a color the parser reads. */
function hexOf(value: string): string | null {
  const c = parseColor(value);
  return c && c.a === 1 ? toHex6(c) : null;
}

/** The font names of a `font-family` value, quotes off: its generic names kept, the CSS-wide keywords and anything with a `var()` left out. */
function fontNames(value: string): string[] | null {
  if (/^(?:inherit|initial|unset|revert(?:-layer)?)$/i.test(value.trim())) return null;
  const names: string[] = [];
  let cur = '';
  let quote = '';
  for (const ch of value) {
    if (quote) {
      if (ch === quote) quote = '';
      else cur += ch;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ',') {
      names.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (quote) return null;
  names.push(cur.trim());
  const clean = names.filter(Boolean);
  return clean.length && clean.length <= 12 ? clean : null;
}

/** Custom properties that name a role, by their name less its `color`/`font` words: `--brand`, `--color-primary`, `--font-heading`. */
const COLOR_ROLES: Record<string, string> = {
  brand: 'brand',
  primary: 'brand',
  'brand-color': 'brand',
  'primary-color': 'brand',
  accent: 'accent',
  secondary: 'accent',
  'accent-color': 'accent',
  'secondary-color': 'accent'
};
const FONT_ROLES: Record<string, 'body' | 'display'> = {
  body: 'body',
  text: 'body',
  base: 'body',
  heading: 'display',
  headings: 'display',
  display: 'display',
  title: 'display'
};

/** The step of a name that follows `prefix` (`color-brand` is `brand`), as written without it. */
function stripName(name: string, prefix: RegExp): string {
  return name
    .slice(2)
    .toLowerCase()
    .replace(prefix, '')
    .replace(/(?:-family)$/, '');
}

/**
 * The colors and fonts `decls` declare, as the entries the saved styles import places (shared/dtcg.ts mapImportTokens):
 * the body's text color and background to the site's text and background colors, its font to the body font, a
 * heading's font to the display font, a root custom property named for the brand or its accent to those, and the other
 * colors and fonts the root declares as styles of their own. An explicit `body` or heading declaration wins over a
 * custom property that names the same role.
 */
export function brandTokenEntries(decls: CssDeclarations): ImportEntry[] {
  const vars = new Map<string, string>();
  for (const d of winners(decls.list.filter((x) => x.where === 'root')).values()) vars.set(d.prop, d.value);
  const won = winners(decls.list.filter((x) => x.where !== 'root'));
  const seen = new Set<string>();
  const out: ImportEntry[] = [];
  const add = (id: string, path: string, type: 'color' | 'fontFamily', value: unknown, steps: string[]) => {
    if (seen.has(id)) return;
    seen.add(id);
    out.push({ sourceId: id, path, segments: steps, type, value });
  };
  const color = (v: string | undefined) => {
    const lit = v === undefined ? null : resolveVar(v, vars);
    return lit === null ? null : hexOf(lit);
  };
  const font = (v: string | undefined) => {
    const lit = v === undefined ? null : resolveVar(v, vars);
    return lit === null ? null : fontNames(lit);
  };
  const body = (role: Role) => won.get(`body:0:${role}`)?.value;
  /** The first heading level (h1 first) whose declaration of `role` `read` can use. */
  const heading = <T>(role: Role, read: (v: string | undefined) => T | null): T | null => {
    for (let level = 1; level <= 6; level++) {
      const d = won.get(`heading:${level}:${role}`);
      const got = d ? read(d.value) : null;
      if (got) return got;
    }
    return null;
  };

  const text = color(body('color'));
  if (text) add('color.text', 'body color', 'color', text, ['color', 'text']);
  const bg = color(body('background'));
  if (bg) add('color.background', 'body background-color', 'color', bg, ['color', 'background']);
  const bodyFont = font(body('font'));
  if (bodyFont) add('font.body', 'body font-family', 'fontFamily', bodyFont, ['font', 'body']);
  const headingFont = heading('font', font);
  if (headingFont) add('font.display', 'heading font-family', 'fontFamily', headingFont, ['font', 'display']);
  const headingColor = heading('color', color);
  if (headingColor) add('color.heading', 'heading color', 'color', headingColor, ['color', 'heading']);

  let own = 0;
  for (const name of vars.keys()) {
    const family = /(?:^|-)font(?:-|$)|(?:^|-)family(?:-|$)/i.test(name);
    if (family) {
      const role = FONT_ROLES[stripName(name, /^(?:(?:font|fonts|family)-)+/).replace(/-(?:font|family)$/, '')];
      const names = role ? font(`var(${name})`) : null;
      if (role && names) add(`font.${role}`, name, 'fontFamily', names, ['font', role]);
      continue;
    }
    const step = stripName(name, /^(?:color|colors|clr)-/);
    if (!step || !/^[a-z][a-z0-9-]*$/.test(step)) continue;
    const hex = color(`var(${name})`);
    if (!hex) continue;
    const role = COLOR_ROLES[step];
    if (role) add(`color.${role}`, name, 'color', hex, ['color', role]);
    // A color of its own is offered only when it is not one already offered under a role (`--ink` beside the body's color).
    else if (own < MAX_OWN_COLORS && !seen.has(`color.${step}`) && !out.some((e) => e.type === 'color' && e.value === hex)) {
      seen.add(`color.${step}`);
      own++;
      out.push({ sourceId: `color.${step}`, path: name, segments: ['color', step], type: 'color', value: hex });
    }
  }
  return out;
}

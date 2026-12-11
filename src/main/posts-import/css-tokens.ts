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
/** The most declarations kept from a stylesheet, however many rules repeat them. */
const MAX_DECLS = 5_000;
/** The farthest a `(` looks for its `)`: an address with a `{` in it is skipped whole, but a stray `(` swallows no more than this. */
const MAX_PAREN = 2_000;
/** The most declarations of one property tried, best first, before it is given up on. */
const MAX_CANDIDATES = 4;
/** How many `var()` references are followed one from another before a value is given up on. */
const MAX_VAR_DEPTH = 100;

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
    } else if (c === '\\') {
      out += text.slice(i, i + 2);
      i += 2;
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
    else if (text[i] === '\n' || text[i] === '\r' || text[i] === '\f') return i;
  }
  return text.length;
}

/** The characters `parenEnd` may look through in one stylesheet, so a sheet of nothing but openers takes no longer than a plain one. */
const MAX_PAREN_WORK = 4_000_000;
let parenWork = 0;

/**
 * Where the `(` at `from` is closed, after its matching `)` (parentheses inside count); `from + 1` when it is not within
 * reach, and so is an ordinary character.
 */
function parenEnd(text: string, from: number): number {
  const stop = Math.min(text.length, from + MAX_PAREN);
  let depth = 1;
  for (let i = from + 1; i < stop; i++) {
    if (++parenWork > MAX_PAREN_WORK) return from + 1;
    const c = text[i];
    if (c === '"' || c === "'") {
      const end = stringEnd(text, i);
      parenWork += end - i;
      i = end - 1;
    } else if (c === '\\') i++;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i + 1;
  }
  return from + 1;
}

/** `text` split at the commas outside parentheses and strings. */
function splitTop(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") i = stringEnd(text, i) - 1;
    else if (c === '\\') i++;
    else if (c === '(') i = parenEnd(text, i) - 1;
    else if (c === ',') {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out;
}

/** The index of the `}` closing the block opened just before `from`, or the end of `text` when it never closes. */
function blockEnd(text: string, from: number): number {
  let depth = 1;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") i = stringEnd(text, i) - 1;
    else if (c === '\\') i++;
    else if (c === '(') i = parenEnd(text, i) - 1;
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
  const take = (end: number) => {
    const piece = body.slice(start, end);
    const colon = piece.indexOf(':');
    if (colon > 0) out.push([piece.slice(0, colon).trim(), piece.slice(colon + 1).trim()]);
  };
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '"' || c === "'") i = stringEnd(body, i) - 1;
    else if (c === '\\') i++;
    else if (c === '(') i = parenEnd(body, i) - 1;
    else if (c === '{') {
      if (depth === 0) start = i + 1; // what came before the `{` named a nested rule, not a declaration
      depth++;
    } else if (c === '}') {
      depth = Math.max(0, depth - 1);
      if (depth === 0) start = i + 1;
    } else if (c === ';' && depth === 0) {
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
  parenWork = 0;
  let text: string;
  try {
    text = withoutComments(css.length > MAX_CHARS ? css.slice(0, MAX_CHARS) : css);
  } catch {
    return { list };
  }
  let i = 0;
  let rules = 0;
  let prelude = 0;
  while (i < text.length && rules < MAX_RULES && list.length < MAX_DECLS) {
    const c = text[i];
    if (c === '"' || c === "'") {
      i = stringEnd(text, i);
    } else if (c === '\\') {
      i += 2;
    } else if (c === '(') {
      i = parenEnd(text, i);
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
        const places = [
          ...new Map(
            splitTop(head)
              .map(placeOf)
              .filter((p): p is NonNullable<typeof p> => !!p)
              .map((p) => [`${p.where}:${p.level}`, p])
          ).values()
        ];
        if (places.length) {
          for (const [name, raw] of declarationsOf(text.slice(i + 1, end))) {
            const important = /!\s*important\s*$/i.test(raw);
            const value = raw.replace(/!\s*important\s*$/i, '').trim();
            if (!value || value.length > MAX_VALUE) continue;
            const lower = name.toLowerCase();
            for (const p of places) {
              if (list.length >= MAX_DECLS) break;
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

/** The declarations of each (place, prop), best first: `!important` before plain, and within each the later before the earlier. */
function ranked(list: readonly Declared[]): Map<string, string[]> {
  const by = new Map<string, Declared[]>();
  for (const d of list) {
    const key = `${d.where}:${d.level}:${d.prop}`;
    const own = by.get(key);
    if (own) own.push(d);
    else by.set(key, [d]);
  }
  return new Map(
    [...by].map(([key, ds]) => [
      key,
      [...ds.filter((d) => d.important).reverse(), ...ds.filter((d) => !d.important).reverse()].map((d) => d.value)
    ])
  );
}

/** What a `var(--name, fallback)` names, or null when `value` is not exactly one. */
function varParts(value: string): { name: string; fallback?: string } | null {
  const v = value.trim();
  const m = /^var\(\s*(--[\w-]+)\s*/i.exec(v);
  if (!m || !v.endsWith(')')) return null;
  const rest = v.slice(m[0].length, -1);
  if (!rest.trim()) return { name: m[1] };
  if (!rest.startsWith(',')) return null;
  const fallback = rest.slice(1).trim();
  // The parentheses of the fallback close inside it.
  let depth = 0;
  for (const ch of fallback) {
    if (ch === '(') depth++;
    else if (ch === ')' && --depth < 0) return null;
  }
  return depth === 0 ? { name: m[1], ...(fallback ? { fallback } : {}) } : null;
}

type Vars = ReadonlyMap<string, readonly string[]>;
/** What following the `var()`s of one sheet remembers: each custom property's answer, and whether any chain was cut short by its depth. */
interface Followed {
  memo: Map<string, string | null>;
  cut: boolean;
}

/** `value` followed through the root's custom properties to a literal (a `var()` that is the whole value, its fallback used when it leads nowhere), or null. */
function resolveVar(value: string, vars: Vars, f: Followed, depth = 0): string | null {
  const parts = varParts(value);
  if (!parts) return /\b(?:var|env|attr|calc)\(/i.test(value) ? null : value.trim();
  if (depth >= MAX_VAR_DEPTH) {
    f.cut = true;
    return null;
  }
  // Each custom property is followed once: a loop leads nowhere (its entry is null while it is being followed), and many
  // properties naming the same one share its answer. An answer a depth cut-off made is not kept, as another way in may
  // reach the same property nearer the top.
  let got = f.memo.get(parts.name);
  if (got === undefined) {
    f.memo.set(parts.name, null);
    const wasCut = f.cut;
    f.cut = false;
    got = null;
    for (const candidate of (vars.get(parts.name) ?? []).slice(0, MAX_CANDIDATES)) {
      const lit = resolveVar(candidate, vars, f, depth + 1);
      if (lit !== null && !/^(?:initial|inherit|unset|revert(?:-layer)?)$/i.test(lit)) {
        got = lit;
        break;
      }
    }
    if (f.cut && got === null) f.memo.delete(parts.name);
    else f.memo.set(parts.name, got);
    f.cut = f.cut || wasCut;
  }
  if (got !== null) return got;
  return parts.fallback !== undefined ? resolveVar(parts.fallback, vars, f, depth + 1) : null;
}

/** A CSS color as `#rrggbb`, or null for one with see-through or one that isn't a color the parser reads. */
function hexOf(value: string): string | null {
  const c = parseColor(value);
  return c && c.a === 1 ? toHex6(c) : null;
}

/** The font names of a `font-family` value, quotes off: its generic names kept; null for a CSS-wide keyword, an empty name or a quote left open. */
function fontNames(value: string): string[] | null {
  if (/^(?:inherit|initial|unset|revert(?:-layer)?)$/i.test(value.trim())) return null;
  const names: string[] = [];
  for (const part of splitTop(value)) {
    const t = part.trim();
    const q = /^(["'])(.*)\1$/s.exec(t);
    const name = (q ? q[2] : t).trim();
    // An unquoted name is words: `12px` or `-1` is a size, not a family.
    if (!name || (!q && (/["']/.test(name) || /^[\d.+-]/.test(name)))) return null;
    names.push(name);
  }
  return names.length && names.length <= 12 ? names : null;
}

/** Custom properties that name a role, by their name less its `color` words: `--brand`, `--color-primary`. */
const COLOR_ROLES = new Map([
  ['brand', 'brand'],
  ['primary', 'brand'],
  ['brand-color', 'brand'],
  ['primary-color', 'brand'],
  ['accent', 'accent'],
  ['secondary', 'accent'],
  ['accent-color', 'accent'],
  ['secondary-color', 'accent']
]);
const FONT_ROLES = new Map<string, 'body' | 'display'>([
  ['body', 'body'],
  ['text', 'body'],
  ['base', 'body'],
  ['heading', 'display'],
  ['headings', 'display'],
  ['display', 'display'],
  ['title', 'display']
]);

/** A custom property's name less `prefix` and a trailing `-family`/`-font`, lowercase (`--font-heading` is `heading`). */
const stepOf = (name: string, prefix: RegExp): string =>
  name
    .slice(2)
    .toLowerCase()
    .replace(prefix, '')
    .replace(/-(?:family|font)$/, '');

/**
 * The colors and fonts `decls` declare, as the entries the saved styles import places (shared/dtcg.ts mapImportTokens):
 * the body's text color and background to the site's text and background colors, its font to the body font, a
 * heading's font to the display font, a root custom property named for the brand or its accent to those, and the other
 * colors and fonts the root declares as styles of their own. An explicit `body` or heading declaration wins over a
 * custom property that names the same role, and the first declaration that can be read wins within one.
 */
export function brandTokenEntries(decls: CssDeclarations): ImportEntry[] {
  const all = ranked(decls.list);
  const vars: Vars = new Map(
    [...all].flatMap(([key, values]) => (key.startsWith('root:0:--') ? [[key.slice('root:0:'.length), values] as const] : []))
  );
  const seen = new Set<string>();
  const followed: Followed = { memo: new Map(), cut: false };
  const out: ImportEntry[] = [];
  const add = (id: string, path: string, type: 'color' | 'fontFamily', value: unknown, steps: string[]) => {
    if (seen.has(id)) return;
    seen.add(id);
    out.push({ sourceId: id, path, segments: steps, type, value });
  };
  const color = (values: readonly string[] | undefined): string | null => {
    for (const v of (values ?? []).slice(0, MAX_CANDIDATES)) {
      const lit = resolveVar(v, vars, followed);
      const hex = lit === null ? null : hexOf(lit);
      if (hex) return hex;
    }
    return null;
  };
  const font = (values: readonly string[] | undefined): string[] | null => {
    for (const v of (values ?? []).slice(0, MAX_CANDIDATES)) {
      const lit = resolveVar(v, vars, followed);
      const names = lit === null ? null : fontNames(lit);
      if (names) return names;
    }
    return null;
  };
  /** The first heading level (h1 first) whose declarations of `role` `read` can use. */
  const heading = <T>(role: Role, read: (values: readonly string[] | undefined) => T | null): T | null => {
    for (let level = 1; level <= 6; level++) {
      const got = read(all.get(`heading:${level}:${role}`));
      if (got) return got;
    }
    return null;
  };

  const text = color(all.get('body:0:color'));
  if (text) add('color.text', 'body color', 'color', text, ['color', 'text']);
  const bg = color(all.get('body:0:background'));
  if (bg) add('color.background', 'body background-color', 'color', bg, ['color', 'background']);
  const bodyFont = font(all.get('body:0:font'));
  if (bodyFont) add('font.body', 'body font-family', 'fontFamily', bodyFont, ['font', 'body']);
  const headingFont = heading('font', font);
  if (headingFont) add('font.display', 'heading font-family', 'fontFamily', headingFont, ['font', 'display']);
  const headingColor = heading('color', color);
  if (headingColor) add('color.heading', 'heading color', 'color', headingColor, ['color', 'heading']);
  const headingBg = heading('background', color);
  if (headingBg) add('color.heading-background', 'heading background-color', 'color', headingBg, ['color', 'heading-background']);

  let own = 0;
  for (const name of vars.keys()) {
    const isFont = /(?:^|-)(?:font|fonts|family)(?:-|$)/i.test(name);
    if (isFont) {
      // `--font-size-lg` and its kind name sizes, weights and the like, not families.
      if (/(?:^|-)(?:size|sizes|weight|style|height|stretch|variant|spacing|feature|features|smoothing)(?:-|$)/i.test(name)) continue;
      const step = stepOf(name, /^(?:(?:font|fonts|family)-)+/);
      const names = font([`var(${name})`]);
      if (!names || !/^[a-z][a-z0-9-]*$/.test(step)) continue;
      const role = FONT_ROLES.get(step);
      if (role) add(`font.${role}`, name, 'fontFamily', names, ['font', role]);
      else if (own < MAX_OWN_COLORS && !seen.has(`font.${step}`)) {
        seen.add(`font.${step}`);
        own++;
        out.push({ sourceId: `font.${step}`, path: name, segments: ['font', step], type: 'fontFamily', value: names });
      }
      continue;
    }
    const step = stepOf(name, /^(?:color|colors|clr)-/);
    if (!/^[a-z][a-z0-9-]*$/.test(step)) continue;
    const hex = color([`var(${name})`]);
    if (!hex) continue;
    const role = COLOR_ROLES.get(step);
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

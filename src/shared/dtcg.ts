/**
 * Design tokens from a W3C DTCG (2025.10) file (#5371): read into the saved-styles shape (shared/style-preset.ts), so
 * the Site styles import reviews and applies them with the very path a saved style takes (`token.applyPreset`, one
 * change and one Undo), and says which of the file's tokens it left out and why.
 *
 * Read: sRGB colors (the 2025.10 object, or a hex string), font families (a name or a list of names), `px` and `rem`
 * dimensions under a spacing or corner-radius name, and typography made of those. Aliases (`{group.token}`) are
 * followed to their value, through any chain: one naming a token the file lacks, or going round in a loop, is left out
 * with the path it took. An alias to a token that becomes one of the author's own styles, of the same kind, stays a
 * link, so changing the one it follows changes it as well; applying leaves the alias out when that style is refused. An
 * alias to anything else takes the value: a theme style it named could be refused the file's value and keep its own.
 *
 * Where each goes: a token whose path names one of the theme's styles of the same kind (`color.brand`, or
 * `spacing.md` for `space.md`) gives that style its value; the rest become the author's own styles, under their kind
 * (`color.custom-palette-blue-500`). The file is bounded: a size, a nesting depth and a number of tokens past which it
 * is not read.
 */
import type { TokenDef, TokenGroup, TokenValue } from './types';
import type { PresetStyles } from './style-preset';
import { fontStackEntry } from './fonts';

/** The longest file read, in characters. */
export const DTCG_MAX_TEXT = 1_000_000;
/** The most tokens read from one file; the rest are left out, said once. */
export const DTCG_MAX_TOKENS = 2000;
/** How deep groups nest before the rest is left out. */
const MAX_DEPTH = 24;
/** The most of the author's own styles a project has (engine/apply-site.ts tokenCreate; shared/style-preset.ts). */
const MAX_CUSTOM = 200;
/** The longest style ID (shared/style-preset.ts isTokenId). */
const MAX_ID = 120;
const TOKEN_ID = /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)*$/;

/** A token of the file left out, and why. `path` is its name in the file, dotted. */
export interface DtcgSkip {
  path: string;
  reason: string;
}

/** A token of the file that comes in: the style it sets or adds. */
export interface DtcgMapped {
  path: string;
  id: string;
  group: TokenGroup;
  /** Whether it sets one of the theme's styles (else it is one of the author's own). */
  theme: boolean;
}

export interface DtcgImport {
  styles: PresetStyles;
  /** Every token the file holds that was read. */
  tokens: number;
  mapped: DtcgMapped[];
  skipped: DtcgSkip[];
}

/** One of the theme's styles, as the import matches a path against it. */
export type DtcgThemeToken = Pick<TokenDef, 'id' | 'group' | 'label'>;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The DTCG types read, and what each is called in a reason. */
const READ_TYPES = new Set(['color', 'fontFamily', 'dimension', 'typography']);
const TYPE_NAMES: Record<string, string> = {
  color: 'Colors',
  fontFamily: 'Font families',
  dimension: 'Sizes',
  typography: 'Typography',
  fontWeight: 'Font weights',
  number: 'Numbers',
  duration: 'Durations',
  cubicBezier: 'Easing curves',
  shadow: 'Shadows',
  border: 'Borders',
  strokeStyle: 'Stroke styles',
  transition: 'Transitions',
  gradient: 'Gradients'
};
const UNREAD = 'Only colors, font families, spacing and corner sizes, and typography are imported.';

// ---------------------------------------------------------------------------
// The file's tokens
// ---------------------------------------------------------------------------

interface RawToken {
  path: string;
  segments: string[];
  value: unknown;
  type?: string;
  description?: string;
}

/** A name a token or group may have: no braces or dots (which aliases use), and not empty. */
const goodName = (name: string) => !!name.trim() && !/[{}.]/.test(name);

function collect(root: Record<string, unknown>, skipped: DtcgSkip[]): RawToken[] {
  const out: RawToken[] = [];
  let over = false;
  const walk = (group: Record<string, unknown>, segments: string[], type: string | undefined, depth: number) => {
    const here = segments.join('.');
    if (Object.hasOwn(group, '$extends') || Object.hasOwn(group, '$ref')) {
      skipped.push({ path: here || '(the file)', reason: 'A group that extends another ($extends or $ref) is not imported.' });
      return;
    }
    const own = typeof group.$type === 'string' ? group.$type : type;
    for (const key of Object.keys(group)) {
      if (over) return;
      const node = group[key];
      // $root (2025.10) is the group's own token, at the group's path.
      const root = key === '$root';
      if (key.startsWith('$') && !root) continue;
      const path = root ? here : [...segments, key].join('.');
      if (!root && !goodName(key)) {
        skipped.push({ path, reason: 'Its name has a brace or a dot in it, which token names can’t have.' });
        continue;
      }
      if (!isRecord(node)) {
        skipped.push({ path, reason: 'It is neither a token (no $value) nor a group of tokens.' });
        continue;
      }
      if (Object.hasOwn(node, '$value')) {
        if (out.length >= DTCG_MAX_TOKENS) {
          over = true;
          skipped.push({ path, reason: `The file has more than ${DTCG_MAX_TOKENS} tokens: this one and the rest were not read.` });
          return;
        }
        if (root && !segments.length) {
          skipped.push({ path: '$root', reason: 'A $root token needs a group around it to name it.' });
          continue;
        }
        out.push({
          path,
          segments: root ? segments : [...segments, key],
          value: node.$value,
          ...(typeof node.$type === 'string' ? { type: node.$type } : own ? { type: own } : {}),
          ...(typeof node.$description === 'string' && node.$description.trim() ? { description: node.$description.trim() } : {})
        });
      } else if (root) {
        skipped.push({ path: `${here}.$root`, reason: 'A $root entry must be a token, with a $value.' });
      } else if (depth >= MAX_DEPTH) {
        skipped.push({ path, reason: `Groups nest more than ${MAX_DEPTH} deep here, so what is inside was not read.` });
      } else walk(node, [...segments, key], own, depth + 1);
    }
  };
  walk(root, [], undefined, 0);
  return out;
}

// ---------------------------------------------------------------------------
// Aliases
// ---------------------------------------------------------------------------

const ALIAS = /^\{([^{}]+)\}$/;
/** The path an alias names, or null when `v` is not one. */
const aliasOf = (v: unknown): string | null => (typeof v === 'string' ? (ALIAS.exec(v.trim())?.[1].trim() ?? null) : null);

type Resolved = { ok: true; value: unknown; type?: string } | { ok: false; reason: string };

/** Follows aliases from `path` to a value, with the type the chain gives it. */
function resolver(tokens: ReadonlyMap<string, RawToken>) {
  const memo = new Map<string, Resolved>();
  const resolve = (path: string, trail: string[]): Resolved => {
    // Only a value is kept: why one fails is said from where the chain was entered.
    const known = memo.get(path);
    if (known) return known;
    if (trail.includes(path)) {
      const loop = [...trail.slice(trail.indexOf(path)), path].map((p) => `{${p}}`).join(' → ');
      return { ok: false, reason: `It refers to itself in a loop: ${loop}.` };
    }
    const t = tokens.get(path)!;
    const target = aliasOf(t.value);
    let r: Resolved;
    if (target === null) r = isRecord(t.value) && Object.hasOwn(t.value, '$ref') ? refused() : { ok: true, value: t.value, type: t.type };
    else if (!tokens.has(target))
      r = {
        ok: false,
        reason: trail.length ? `It follows {${t.path}}, which follows {${target}}, which the file doesn’t have.` : missing(target)
      };
    else {
      const next = resolve(target, [...trail, path]);
      r = next.ok ? { ok: true, value: next.value, type: t.type ?? next.type } : next;
    }
    if (r.ok) memo.set(path, r);
    return r;
  };
  return (path: string) => resolve(path, []);
}
const missing = (target: string) => `It follows {${target}}, which the file doesn’t have.`;
const refused = (): Resolved => ({ ok: false, reason: 'A JSON Pointer reference ($ref) is not imported.' });

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

type Converted = { ok: true; value: string } | { ok: false; reason: string };

/** A number as CSS writes it: never in exponent form, and no longer than it needs to be. */
function cssNumber(n: number): string | null {
  if (!Number.isFinite(n)) return null;
  const s = String(Math.round(n * 10000) / 10000);
  return /e/i.test(s) ? null : s;
}

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** An sRGB color as CSS: `#rrggbb`, or `rgb(r g b / a)` when it is see-through. */
export function dtcgColor(v: unknown): Converted {
  if (typeof v === 'string') {
    const s = v.trim();
    return HEX.test(s)
      ? { ok: true, value: s.toLowerCase() }
      : { ok: false, reason: `"${s.slice(0, 40)}" is not a color the file format allows.` };
  }
  if (!isRecord(v)) return { ok: false, reason: 'Its value is not a color.' };
  const space = v.colorSpace;
  if (space !== 'srgb')
    return {
      ok: false,
      reason:
        typeof space === 'string'
          ? `Only sRGB colors are imported, and this one is in ${space.slice(0, 30)}.`
          : 'Its color has no color space.'
    };
  const comps = v.components;
  const alpha = v.alpha === undefined ? 1 : v.alpha;
  if (typeof alpha !== 'number' || !Number.isFinite(alpha) || alpha < 0 || alpha > 1)
    return { ok: false, reason: 'Its alpha must be a number from 0 to 1.' };
  let rgb: number[] | null = null;
  if (Array.isArray(comps) && comps.length === 3) {
    const nums = comps.map((c) => (c === 'none' ? 0 : c));
    if (nums.every((c) => typeof c === 'number' && Number.isFinite(c) && c >= 0 && c <= 1))
      rgb = (nums as number[]).map((c) => Math.round(c * 255));
  }
  // The hex the format gives beside the components, for when they are not readable.
  if (!rgb && typeof v.hex === 'string' && /^#[0-9a-f]{6}$/i.test(v.hex.trim())) {
    const hex = v.hex.trim();
    rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  }
  if (!rgb) return { ok: false, reason: 'Its sRGB components must be three numbers from 0 to 1.' };
  if (alpha >= 1) return { ok: true, value: `#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}` };
  return { ok: true, value: `rgb(${rgb.join(' ')} / ${cssNumber(alpha)})` };
}

/** A `px` or `rem` length as CSS. */
export function dtcgDimension(v: unknown): Converted {
  if (typeof v === 'string') {
    const m = /^(-?\d*\.?\d+)(px|rem)$/.exec(v.trim());
    return m
      ? { ok: true, value: `${cssNumber(parseFloat(m[1]))}${m[2]}` }
      : { ok: false, reason: `"${v.trim().slice(0, 40)}" is not a px or rem size.` };
  }
  if (!isRecord(v) || typeof v.value !== 'number') return { ok: false, reason: 'Its value is not a size.' };
  if (v.unit !== 'px' && v.unit !== 'rem')
    return { ok: false, reason: `Only px and rem sizes are imported${typeof v.unit === 'string' ? `, not ${v.unit.slice(0, 20)}` : ''}.` };
  const n = cssNumber(v.value);
  return n === null ? { ok: false, reason: 'Its size is not a number CSS can write.' } : { ok: true, value: `${n}${v.unit}` };
}

/** A font family, or a list of them, as a CSS font stack. */
export function dtcgFontFamily(v: unknown): Converted {
  const names = typeof v === 'string' ? [v] : Array.isArray(v) ? v : null;
  if (!names || !names.length || names.length > 12 || !names.every((n) => typeof n === 'string' && n.trim()))
    return { ok: false, reason: 'Its value is not a font family or a list of them.' };
  const out: string[] = [];
  for (const raw of names as string[]) {
    const name = raw.trim();
    if (name.length > 80 || !/^[\p{L}\p{N}_ .-]+$/u.test(name))
      return {
        ok: false,
        reason: `"${name.slice(0, 40)}" is not a font name that can be used: names take letters, numbers, spaces and hyphens.`
      };
    out.push(fontStackEntry(name));
  }
  return { ok: true, value: out.join(', ') };
}

/** Font weight names the format allows, as numbers. */
const WEIGHTS: Record<string, number> = {
  thin: 100,
  hairline: 100,
  'extra-light': 200,
  'ultra-light': 200,
  light: 300,
  normal: 400,
  regular: 400,
  book: 400,
  medium: 500,
  'semi-bold': 600,
  'demi-bold': 600,
  bold: 700,
  'extra-bold': 800,
  'ultra-bold': 800,
  black: 900,
  heavy: 900,
  'extra-black': 950,
  'ultra-black': 950
};

// ---------------------------------------------------------------------------
// Where each token goes
// ---------------------------------------------------------------------------

/** A name as a style ID's step: `brandPrimary` and `Brand Primary` both `brand-primary`. */
const idStep = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** First steps of a path that name a kind of style. */
const KIND_NAMES: Record<string, TokenGroup> = {
  color: 'color',
  colors: 'color',
  colour: 'color',
  colours: 'color',
  font: 'font',
  fonts: 'font',
  'font-family': 'font',
  'font-families': 'font',
  text: 'text',
  typography: 'text',
  'text-style': 'text',
  'text-styles': 'text',
  space: 'space',
  spacing: 'space',
  spacings: 'space',
  spaces: 'space',
  radius: 'radius',
  radii: 'radius',
  'border-radius': 'radius',
  'corner-radius': 'radius',
  corner: 'radius',
  corners: 'radius',
  rounded: 'radius',
  rounding: 'radius'
};
const RADIUS_WORDS = /^(radius|radii|corner|corners|rounded|rounding|border-radius|corner-radius)$/;
const SPACE_WORDS = /^(space|spaces|spacing|spacings|gap|gaps|gutter|gutters|padding|margin|margins|inset|stack|inline)$/;

/** The kind of style a token of `type` at `steps` (as ID steps) makes, or why it makes none. */
function groupOf(type: string, steps: string[], theme: ReadonlyMap<string, DtcgThemeToken>): { group: TokenGroup } | { reason: string } {
  if (type === 'color') return { group: 'color' };
  if (type === 'fontFamily') return { group: 'font' };
  if (type === 'typography') return { group: 'text' };
  // A size is spacing or a corner by what its path calls it, or by the theme's style it names.
  const named = theme.get(themeId(steps, 'space')) ?? theme.get(themeId(steps, 'radius'));
  if (named && (named.group === 'space' || named.group === 'radius')) return { group: named.group };
  if (steps.some((s) => RADIUS_WORDS.test(s))) return { group: 'radius' };
  if (steps.some((s) => SPACE_WORDS.test(s))) return { group: 'space' };
  return { reason: 'Only spacing and corner sizes are imported: put this size in a group named spacing or radius.' };
}

/** The ID of a theme style the path would name: its first step read as `group` when it names that kind. */
function themeId(steps: string[], group: TokenGroup): string {
  const [first, ...rest] = steps;
  return KIND_NAMES[first] === group ? [group, ...rest].join('.') : steps.join('.');
}

/** The path's steps without the first when it only names the style's kind. */
function ownSteps(steps: string[], group: TokenGroup): string[] {
  return KIND_NAMES[steps[0]] === group && steps.length > 1 ? steps.slice(1) : steps;
}

/** A style's name from its path: `palette.blue.500` is "Palette blue 500". */
function labelOf(segments: string[], group: TokenGroup): string {
  const words = (KIND_NAMES[idStep(segments[0])] === group && segments.length > 1 ? segments.slice(1) : segments)
    .join(' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const text = words ? words[0].toUpperCase() + words.slice(1).toLowerCase() : segments.join(' ');
  return text.length > 60 ? `${text.slice(0, 59).trimEnd()}…` : text;
}

// ---------------------------------------------------------------------------
// Reading a file
// ---------------------------------------------------------------------------

interface Candidate {
  token: RawToken;
  group: TokenGroup;
  id: string;
  theme: boolean;
  label: string;
  /** The literal value, aliases followed. */
  literal: TokenValue;
  /** The path its own value names, when it is an alias. */
  follows?: string;
  /** A typography's font family alias. */
  familyFollows?: string;
}

/**
 * The tokens of a DTCG file `text`, as saved styles for a site on a theme with styles `theme`, with what was left out;
 * or why the file can't be read at all.
 */
export function readDtcgTokens(text: string, theme: readonly DtcgThemeToken[]): DtcgImport | { error: string } {
  if (text.length > DTCG_MAX_TEXT)
    return { error: `The file is larger than ${Math.round(DTCG_MAX_TEXT / 1_000_000)} MB, so it was not read.` };
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch (e) {
    return { error: `The file is not JSON: ${(e as Error).message}` };
  }
  if (!isRecord(root)) return { error: 'The file is not a design tokens file: it should hold groups of tokens.' };
  const skipped: DtcgSkip[] = [];
  const raw = collect(root, skipped);
  if (!raw.length && !skipped.length) return { error: 'The file holds no design tokens.' };
  const byPath = new Map(raw.map((t) => [t.path, t]));
  const resolve = resolver(byPath);
  const themeById = new Map(theme.map((t) => [t.id, t]));

  const candidates: Candidate[] = [];
  const usedIds = new Set<string>();
  for (const t of raw) {
    const r = resolve(t.path);
    if (!r.ok) {
      skipped.push({ path: t.path, reason: r.reason });
      continue;
    }
    if (!r.type) {
      skipped.push({ path: t.path, reason: 'It has no $type, on it or a group around it.' });
      continue;
    }
    if (!READ_TYPES.has(r.type)) {
      skipped.push({ path: t.path, reason: `${TYPE_NAMES[r.type] ?? `"${r.type.slice(0, 30)}" tokens`} are not imported. ${UNREAD}` });
      continue;
    }
    const steps = t.segments.map(idStep);
    if (steps.some((s) => !s)) {
      skipped.push({ path: t.path, reason: 'Its name has no letters or numbers to name a style by.' });
      continue;
    }
    const kind = groupOf(r.type, steps, themeById);
    if ('reason' in kind) {
      skipped.push({ path: t.path, reason: kind.reason });
      continue;
    }
    const g = kind.group;
    let literal: TokenValue;
    let familyFollows: string | undefined;
    if (g === 'text') {
      const v = typography(r.value, byPath, resolve);
      if (!v.ok) {
        skipped.push({ path: t.path, reason: v.reason });
        continue;
      }
      literal = v.value;
      familyFollows = v.familyFollows;
    } else {
      const v = g === 'color' ? dtcgColor(r.value) : g === 'font' ? dtcgFontFamily(r.value) : dtcgDimension(r.value);
      if (!v.ok) {
        skipped.push({ path: t.path, reason: v.reason });
        continue;
      }
      literal = v.value;
    }
    const match = themeById.get(themeId(steps, g));
    let id: string;
    let isTheme = false;
    if (match && match.group === g && !usedIds.has(match.id)) {
      id = match.id;
      isTheme = true;
    } else {
      // Under a `custom-` step, as token.create names them, so a style a later theme adds never takes the name.
      const base = `${g}.custom-${ownSteps(steps, g).join('-')}`;
      id = base;
      for (let n = 2; usedIds.has(id) || themeById.has(id); n++) id = `${base}-${n}`;
    }
    if (id.length > MAX_ID || !TOKEN_ID.test(id)) {
      skipped.push({ path: t.path, reason: 'Its name is too long to name a style by.' });
      continue;
    }
    usedIds.add(id);
    candidates.push({
      token: t,
      group: g,
      id,
      theme: isTheme,
      label: isTheme ? match!.label : labelOf(t.segments, g),
      literal,
      ...(aliasOf(t.value) !== null ? { follows: aliasOf(t.value)! } : {}),
      ...(familyFollows ? { familyFollows } : {})
    });
  }

  // The author's own styles a project can take; the rest are left out, in the file's order.
  let custom = 0;
  const kept = candidates.filter((c) => {
    if (c.theme) return true;
    if (custom < MAX_CUSTOM) return ++custom > 0;
    skipped.push({ path: c.token.path, reason: `A project can have at most ${MAX_CUSTOM} of your own site styles.` });
    return false;
  });
  const keptByPath = new Map(kept.map((c) => [c.token.path, c]));
  /**
   * The style an alias stays a link to: the author's own its target became, of the same kind. Applying refuses the
   * alias when that one is refused, where a theme style refused the file's value would still give its own.
   */
  const linkTo = (follows: string | undefined, group: TokenGroup) => {
    const target = follows ? keptByPath.get(follows) : undefined;
    return target && !target.theme && target.group === group && group !== 'text' ? { token: target.id } : null;
  };

  const styles: PresetStyles = { overrides: {}, themeTokens: {}, custom: [] };
  const mapped: DtcgMapped[] = [];
  for (const c of kept) {
    let value: TokenValue = linkTo(c.follows, c.group) ?? c.literal;
    if (c.group === 'text' && c.familyFollows) {
      const family = linkTo(c.familyFollows, 'font');
      if (family) value = { ...(c.literal as Exclude<TokenValue, string | { token: string }>), family } as TokenValue;
    }
    if (c.theme) {
      styles.overrides[c.id] = value;
      styles.themeTokens[c.id] = { group: c.group, label: c.label };
    } else
      styles.custom.push({
        id: c.id,
        label: c.label,
        group: c.group,
        value,
        ...(c.token.description ? { description: c.token.description.slice(0, 200) } : {})
      });
    mapped.push({ path: c.token.path, id: c.id, group: c.group, theme: c.theme });
  }
  return { styles, tokens: raw.length, mapped, skipped };
}

/** A typography token's value as a text style, with the font family's alias when it names one. */
function typography(
  v: unknown,
  byPath: ReadonlyMap<string, RawToken>,
  resolve: (path: string) => Resolved
): { ok: true; value: TokenValue; familyFollows?: string } | { ok: false; reason: string } {
  if (!isRecord(v)) return { ok: false, reason: 'Its value is not a typography object.' };
  const part = (key: string): Resolved => {
    if (!Object.hasOwn(v, key)) return { ok: false, reason: `Its typography has no ${key}.` };
    const target = aliasOf(v[key]);
    if (target === null) return { ok: true, value: v[key] };
    if (!byPath.has(target)) return { ok: false, reason: `Its ${key} follows {${target}}, which the file doesn’t have.` };
    const r = resolve(target);
    return r.ok ? r : { ok: false, reason: `Its ${key} follows {${target}}: ${r.reason}` };
  };
  const family = part('fontFamily');
  const size = part('fontSize');
  const weight = part('fontWeight');
  const lineHeight = part('lineHeight');
  const tracking = part('letterSpacing');
  for (const p of [family, size, weight, lineHeight, tracking]) if (!p.ok) return p;
  const f = dtcgFontFamily((family as { value: unknown }).value);
  if (!f.ok) return { ok: false, reason: `Its font family: ${f.reason}` };
  const s = dtcgDimension((size as { value: unknown }).value);
  if (!s.ok) return { ok: false, reason: `Its font size: ${s.reason}` };
  const t = dtcgDimension((tracking as { value: unknown }).value);
  if (!t.ok) return { ok: false, reason: `Its letter spacing: ${t.reason}` };
  const w = (weight as { value: unknown }).value;
  const weightNum = typeof w === 'number' ? w : typeof w === 'string' ? WEIGHTS[w.trim().toLowerCase()] : undefined;
  if (weightNum === undefined || !Number.isFinite(weightNum) || weightNum < 1 || weightNum > 1000)
    return { ok: false, reason: 'Its font weight is not a number from 1 to 1000 or a weight name such as bold.' };
  const lh = (lineHeight as { value: unknown }).value;
  const line = typeof lh === 'number' ? cssNumber(lh) : null;
  if (line === null || (lh as number) <= 0) return { ok: false, reason: 'Its line height must be a number, such as 1.5.' };
  const familyFollows = aliasOf(v.fontFamily) ?? undefined;
  return {
    ok: true,
    value: { family: f.value, size: s.value, lineHeight: line, weight: weightNum, tracking: t.value } as unknown as TokenValue,
    ...(familyFollows ? { familyFollows } : {})
  };
}

/**
 * Design tokens from a W3C DTCG (2025.10) file (#5371): read into the saved-styles shape (shared/style-preset.ts), so
 * the Site styles import reviews and applies them with the very path a saved style takes (`token.applyPreset`, one
 * change and one Undo), and says which of the file's tokens it left out and why.
 *
 * Read: sRGB colors (the 2025.10 object, or a hex string), font families (a name or a list of names), `px` and `rem`
 * dimensions under a spacing or corner-radius name, and typography made of those. Aliases (`{group.token}`) are
 * followed to their value, through any chain, as is a whole-token `$ref`: one naming a token the file lacks, or going
 * round in a loop, is left out with the path it took. Each token comes in with its value: a link to another style could
 * be refused where the value is not (a style that takes no link, a project at its limit of styles).
 *
 * Where each goes: a token whose path names one of the theme's styles of the same kind (`color.brand`, or
 * `spacing.md` for `space.md`) gives that style its value; the rest become the author's own styles, under their kind
 * (`color.custom-palette-blue-500`). The file is bounded: a size, a nesting depth and a number of tokens past which it
 * is not read.
 */
import type { TokenDef, TokenGroup, TokenOrigin, TokenValue } from './types';
import { readPresetStyles, readTokenOrigin, type PresetStyles } from './style-preset';
import { MAX_FONT_STACK, fontStackEntry } from './fonts';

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
  /**
   * Set when only its value in one mode was left out (a Figma variable with no value in the mode picked for the dark
   * palette): that mode's name, and the style the rest of it came in as.
   */
  mode?: string;
  id?: string;
}

/** A token of the file that comes in: the style it sets or adds. */
export interface DtcgMapped {
  path: string;
  /** What names it in its source, for pairing with another of its values: its DTCG path, or a Figma variable's ID. */
  sourceId: string;
  id: string;
  group: TokenGroup;
  /** Whether it sets one of the theme's styles (else it is one of the author's own). */
  theme: boolean;
}

export interface DtcgImport {
  styles: PresetStyles;
  /** Every token found in the file, those left out included. */
  tokens: number;
  mapped: DtcgMapped[];
  skipped: DtcgSkip[];
  /** Present when a companion dark file was given: what of it matched the light file's colors. */
  dark?: DtcgDark;
}

/** What a companion dark-mode file came to (#5372). */
export interface DtcgDark {
  /** Tokens found in the dark file. */
  tokens: number;
  /** Dark colors that set a color of the light file, by the light file's path. */
  matched: { path: string; id: string }[];
  /** Tokens of the dark file left out, and why: a path the light file has no color at is one. */
  skipped: DtcgSkip[];
  /** Set when the dark file could not be read at all. */
  error?: string;
}

/**
 * The theme's styles as `overrides` (a project's tokens) leave them, for matching: a text style the file sets keeps the
 * casing and font settings the site gives it.
 */
export function dtcgThemeTokens(theme: readonly TokenDef[], overrides: Readonly<Record<string, TokenValue>>): DtcgThemeToken[] {
  return theme.map((t) => ({
    id: t.id,
    group: t.group,
    label: t.label,
    value: Object.hasOwn(overrides, t.id) ? overrides[t.id] : t.value
  }));
}

/** One of the theme's styles, as the import matches a path against it. */
export type DtcgThemeToken = Pick<TokenDef, 'id' | 'group' | 'label'> & { value?: TokenValue };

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
  /** Its name in the file, dotted: a group's own token ends `.$root`, as aliases name it. */
  path: string;
  /** The steps of the style it names: a `$root` token's are its group's. */
  segments: string[];
  value: unknown;
  /** The path a whole-token `$ref` names, in place of a value. */
  ref?: string;
  /** Its own `$type`, which comes before the type of a token it follows. */
  type?: string;
  /** The `$type` of the nearest group around it that has one, which comes after. */
  inherited?: string;
  description?: string;
}

/** A name a token or group may have: no braces or dots (which aliases use), and not empty. */
const goodName = (name: string) => !!name.trim() && !/[{}.]/.test(name);
/** The longest name of a token or group read, and the longest path: each child's path repeats its groups' names. */
const MAX_NAME = 100;
const MAX_PATH = 300;
/** The most entries (tokens, groups and anything else) looked at in one file, so what is said about it stays bounded. */
const MAX_ENTRIES = 5000;
/** Keys a token has beside its value: one with any other is a group. */
const TOKEN_KEYS = new Set(['$type', '$description', '$extensions', '$deprecated', '$ref', '$value']);

/** A path as a reason names it: a long one cut short, so a reason stays short whatever the file names. */
const named = (path: string) => `{${path.length > 80 ? `${path.slice(0, 79)}…` : path}}`;

/** The token path a local JSON Pointer (`#/color/sea/$value`) names, or why it names none this import reads. */
function pointerPath(ref: string): { path: string } | { reason: string } {
  // A pointer in a URI fragment may be percent-encoded (RFC 6901 section 6): decoded whole, so `%2F` parts steps as
  // `/` does, and `~1` stays the slash inside a name.
  let pointer = ref;
  if (ref.startsWith('#')) {
    try {
      pointer = `#${decodeURIComponent(ref.slice(1))}`;
    } catch {
      return { reason: 'Its $ref is not a pointer this import can read.' };
    }
  }
  if (!pointer.startsWith('#/')) return { reason: 'Its $ref points outside the file, which is not imported.' };
  const steps = pointer
    .slice(2)
    .split('/')
    .map((x) => x.replace(/~1/g, '/').replace(/~0/g, '~'));
  if (steps[steps.length - 1] === '$value') steps.pop();
  if (!steps.length || steps.some((x) => !x || (x.startsWith('$') && x !== '$root') || /[{}.]/.test(x)))
    return { reason: 'Its $ref points inside a value, or at no token: only a $ref to a whole token is imported.' };
  return { path: steps.join('.') };
}

function collect(root: Record<string, unknown>, skipped: DtcgSkip[]): { tokens: RawToken[]; count: number } {
  const out: RawToken[] = [];
  let over = false;
  let entries = 0;
  /** Tokens found, those left out on the way too. */
  let count = 0;
  const walk = (group: Record<string, unknown>, segments: string[], type: string | undefined, depth: number) => {
    const here = segments.join('.');
    if (Object.hasOwn(group, '$extends') || Object.hasOwn(group, '$ref')) {
      skipped.push({ path: here || '(the file)', reason: 'A group that extends another ($extends or $ref) is not imported.' });
      return;
    }
    const inherited = typeof group.$type === 'string' ? group.$type : type;
    for (const key of Object.keys(group)) {
      if (over) return;
      const node = group[key];
      // $root (2025.10) is the group's own token: aliases name it `{group.$root}`, and it sets the group's style.
      const root = key === '$root';
      if (key.startsWith('$') && !root) continue;
      if (++entries > MAX_ENTRIES) {
        over = true;
        skipped.push({ path: '(the file)', reason: `The file has more than ${MAX_ENTRIES} entries: the rest were not read.` });
        return;
      }
      if (!root && (key.length > MAX_NAME || here.length + 1 + key.length > MAX_PATH)) {
        skipped.push({
          path: `${(here ? `${here}.` : '').slice(0, 80)}${key.slice(0, 40)}…`,
          reason: 'Its name, or its groups’ names, are too long to read: what is inside was not read.'
        });
        continue;
      }
      const path = root ? `${here}.$root` : [...segments, key].join('.');
      if (!root && !goodName(key)) {
        skipped.push({ path, reason: 'Its name has a brace or a dot in it, which token names can’t have.' });
        continue;
      }
      if (!isRecord(node)) {
        skipped.push({ path, reason: 'It is neither a token (no $value) nor a group of tokens.' });
        continue;
      }
      // A whole-token $ref: a $ref beside nothing but a token's own keys (a group's has tokens beside it).
      const ref =
        !Object.hasOwn(node, '$value') && typeof node.$ref === 'string' && Object.keys(node).every((k) => TOKEN_KEYS.has(k))
          ? node.$ref
          : undefined;
      if (Object.hasOwn(node, '$value') || ref !== undefined) {
        if (out.length >= DTCG_MAX_TOKENS) {
          over = true;
          skipped.push({ path, reason: `The file has more than ${DTCG_MAX_TOKENS} tokens: this one and the rest were not read.` });
          return;
        }
        count++;
        if (root && !segments.length) {
          skipped.push({ path: '$root', reason: 'A $root token needs a group around it to name it.' });
          continue;
        }
        const target = ref === undefined ? null : pointerPath(ref);
        if (target && 'reason' in target) {
          skipped.push({ path, reason: target.reason });
          continue;
        }
        out.push({
          path,
          segments: root ? segments : [...segments, key],
          value: node.$value,
          ...(target ? { ref: target.path } : {}),
          ...(typeof node.$type === 'string' ? { type: node.$type } : {}),
          ...(inherited ? { inherited } : {}),
          ...(typeof node.$description === 'string' && node.$description.trim() ? { description: node.$description.trim() } : {})
        });
      } else if (root) {
        skipped.push({ path, reason: 'A $root entry must be a token, with a $value.' });
      } else if (depth >= MAX_DEPTH) {
        skipped.push({ path, reason: `Groups nest more than ${MAX_DEPTH} deep here, so what is inside was not read.` });
      } else walk(node, [...segments, key], inherited, depth + 1);
    }
  };
  walk(root, [], undefined, 0);
  return { tokens: out, count };
}

// ---------------------------------------------------------------------------
// Aliases
// ---------------------------------------------------------------------------

const ALIAS = /^\{([^{}]+)\}$/;
/** The path an alias names, or null when `v` is not one. */
const aliasOf = (v: unknown): string | null => (typeof v === 'string' ? (ALIAS.exec(v.trim())?.[1].trim() ?? null) : null);
/** The path a token follows, by an alias or a whole-token `$ref`, or null when it has a value of its own. */
const targetOf = (t: RawToken): string | null => t.ref ?? aliasOf(t.value);

type Resolved =
  | { ok: true; value: unknown; type?: string }
  /** `leads`: why a token following this one fails too, said shortly. */
  | { ok: false; reason: string; leads: string };

/** The most steps of a loop a reason names. */
const LOOP_SHOWN = 8;

/**
 * Follows aliases from a path to a value, with the type the chain gives it: a token's own `$type` first, then the type
 * of the token it follows, then its group's. Each token is walked once whatever the file holds: every answer, a
 * failure too, is kept, and a reason names a fixed number of steps.
 */
function resolver(tokens: ReadonlyMap<string, RawToken>) {
  const memo = new Map<string, Resolved>();
  return (start: string): Resolved => {
    const walk: string[] = [];
    const at = new Map<string, number>();
    let cur = start;
    for (;;) {
      if (memo.has(cur)) break;
      const seen = at.get(cur);
      if (seen !== undefined) {
        // A loop: each token on it says the loop from itself, and those leading into it come after.
        const loop = walk.slice(seen);
        loop.forEach((p, i) => {
          // The loop from `p` round to it again, or its first steps when it is long.
          const n = loop.length + 1;
          const shown = Array.from({ length: Math.min(n, LOOP_SHOWN) }, (_, k) => named(loop[(i + k) % loop.length]));
          if (n > LOOP_SHOWN) shown.push('…');
          memo.set(p, {
            ok: false,
            reason: `It refers to itself in a loop: ${shown.join(' → ')}.`,
            leads: `which leads into a loop through ${named(p)}`
          });
        });
        walk.length = seen;
        break;
      }
      const t = tokens.get(cur)!;
      const target = targetOf(t);
      if (target === null) {
        memo.set(
          cur,
          isRecord(t.value) && Object.hasOwn(t.value, '$ref')
            ? { ok: false, reason: 'A $ref inside a value is not imported.', leads: 'which has a $ref inside its value' }
            : { ok: true, value: t.value, type: t.type ?? t.inherited }
        );
        break;
      }
      if (!tokens.has(target)) {
        memo.set(cur, {
          ok: false,
          reason: `It follows ${named(target)}, which the file doesn’t have.`,
          leads: `which leads to ${named(target)}, which the file doesn’t have`
        });
        break;
      }
      at.set(cur, walk.length);
      walk.push(cur);
      cur = target;
    }
    // Each token walked follows the next: its answer is that one's.
    for (let i = walk.length - 1; i >= 0; i--) {
      const p = walk[i];
      const t = tokens.get(p)!;
      const next = memo.get(cur)!;
      memo.set(
        p,
        next.ok
          ? { ok: true, value: next.value, type: t.type ?? next.type ?? t.inherited }
          : { ok: false, reason: `It follows ${named(cur)}, ${next.leads}.`, leads: next.leads }
      );
      cur = p;
    }
    return memo.get(start)!;
  };
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

type Converted = { ok: true; value: string } | { ok: false; reason: string };

/** A number as CSS writes it: never in exponent form, and no longer than it needs to be. */
function cssNumber(n: number): string | null {
  if (!Number.isFinite(n)) return null;
  const r = Math.round(n * 10000) / 10000;
  const s = String(r);
  return Number.isFinite(r) && !/e/i.test(s) ? s : null;
}

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** An sRGB color as CSS: `#rrggbb`, or `rgb(r g b / a)` when it is see-through. */
export function dtcgColor(v: unknown): Converted {
  if (typeof v === 'string') {
    const s = v.trim();
    if (!HEX.test(s)) return { ok: false, reason: `"${s.slice(0, 40)}" is not a color the file format allows.` };
    // In its long form, as the 2025.10 object comes out: the same color written either way is the same style.
    const hex = s.length <= 5 ? `#${[...s.slice(1)].map((c) => c + c).join('')}` : s;
    return { ok: true, value: hex.toLowerCase().replace(/^(#[0-9a-f]{6})ff$/, '$1') };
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
    // Short, and read without backtracking: a long run of digits is never a size.
    const t = v.trim();
    const m = t.length <= 40 ? /^(-?(?:\d+(?:\.\d+)?|\.\d+))(px|rem)$/.exec(t) : null;
    if (!m) return { ok: false, reason: `"${v.trim().slice(0, 40)}" is not a px or rem size.` };
    return dtcgDimension({ value: parseFloat(m[1]), unit: m[2] });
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
  const stack = out.join(', ');
  return stack.length > MAX_FONT_STACK
    ? { ok: false, reason: `Its font list is longer than ${MAX_FONT_STACK} characters, more than a site style holds.` }
    : { ok: true, value: stack };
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

/** Why a size is left out when nothing places it as spacing or a corner. */
const UNPLACED_SIZE = 'Only spacing and corner sizes are imported: put this size in a group named spacing or radius.';

/**
 * The kind of style a token of `type` at `steps` (as ID steps) makes, or why it makes none. A size is spacing or a corner
 * by the theme's style its path names, then by what its path calls it, then by `hint` (what its source says it is for).
 */
function groupOf(
  type: string,
  steps: string[],
  theme: ReadonlyMap<string, DtcgThemeToken>,
  hint?: 'space' | 'radius',
  unplaced = UNPLACED_SIZE
): { group: TokenGroup } | { reason: string } {
  if (type === 'color') return { group: 'color' };
  if (type === 'fontFamily') return { group: 'font' };
  if (type === 'typography') return { group: 'text' };
  // A size is spacing or a corner by what its path calls it, or by the theme's style it names.
  const named = theme.get(themeId(steps, 'space')) ?? theme.get(themeId(steps, 'radius'));
  if (named && (named.group === 'space' || named.group === 'radius')) return { group: named.group };
  if (steps.some((s) => RADIUS_WORDS.test(s))) return { group: 'radius' };
  if (steps.some((s) => SPACE_WORDS.test(s))) return { group: 'space' };
  if (hint) return { group: hint };
  return { reason: unplaced };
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
function labelOf(segments: readonly string[], group: TokenGroup): string {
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
  token: ImportEntry;
  group: TokenGroup;
  steps: string[];
  /** The value, aliases followed. */
  value: TokenValue;
}

/** Text style settings a DTCG typography has no field for: a theme style keeps its own. */
const TEXT_EXTRAS = ['transform', 'features', 'variations'] as const;

/** Whether `v` passes the saved-styles reader as a value of `group` (shared/style-preset.ts), so applying never fails whole. */
function storable(id: string, group: TokenGroup, v: TokenValue, theme: boolean): boolean {
  const r = readPresetStyles(
    theme
      ? { overrides: { [id]: v }, themeTokens: { [id]: { group, label: 'x' } }, custom: [] }
      : { overrides: {}, themeTokens: {}, custom: [{ id, label: 'x', group, value: v }] }
  );
  // Kept, not dropped: the reader passes over a key such as `prototype` rather than refusing it.
  return !!r && (theme ? Object.hasOwn(r.overrides, id) : r.custom.length === 1);
}

/** A token, its aliases followed, as the import maps it onto Site styles: from a DTCG file, or a Figma variable. */
export interface ImportEntry {
  /** What names it in its source (`DtcgMapped.sourceId`). */
  sourceId: string;
  /** Its name as the review shows it. */
  path: string;
  /** The steps of the style it names. */
  segments: readonly string[];
  type: 'color' | 'fontFamily' | 'dimension' | 'typography';
  value: unknown;
  description?: string;
  /** What its source says a size is for, when neither the theme nor its path says. */
  hint?: 'space' | 'radius';
}

export interface MapOptions {
  /** What was left out before mapping, said first. */
  skipped?: DtcgSkip[];
  /** A typography value as a text style; without it, typography is left out. */
  typography?: (value: unknown) => { ok: true; value: TokenValue } | { ok: false; reason: string };
  /** Why a size nothing places as spacing or a corner is left out. */
  unplaced?: string;
}

/** A DTCG file's text parsed, or why it can't be. */
function parseDtcg(text: string): { root: unknown } | { error: string } {
  if (text.length > DTCG_MAX_TEXT)
    return { error: `The file is larger than ${Math.round(DTCG_MAX_TEXT / 1_000_000)} MB, so it was not read.` };
  try {
    return { root: JSON.parse(text) };
  } catch (e) {
    return { error: `The file is not JSON: ${(e as Error).message}` };
  }
}

/** What a parsed DTCG file's tokens come to before they are placed: each readable one, and each left out with why. */
function rootCandidates(
  root: unknown,
  themeById: ReadonlyMap<string, DtcgThemeToken>
): { error: string } | { candidates: Candidate[]; skipped: DtcgSkip[]; count: number } {
  if (!isRecord(root)) return { error: 'The file is not a design tokens file: it should hold groups of tokens.' };
  const skipped: DtcgSkip[] = [];
  const { tokens: raw, count } = collect(root, skipped);
  if (!raw.length && !skipped.length) return { error: 'The file holds no design tokens.' };
  const byPath = new Map(raw.map((t) => [t.path, t]));
  const resolve = resolver(byPath);
  const entries: (ImportEntry | DtcgSkip)[] = [];
  for (const t of raw) {
    const r = resolve(t.path);
    if (!r.ok) entries.push({ path: t.path, reason: r.reason });
    else if (!r.type) entries.push({ path: t.path, reason: 'It has no $type, on it or a group around it.' });
    else if (!READ_TYPES.has(r.type))
      entries.push({ path: t.path, reason: `${TYPE_NAMES[r.type] ?? `"${r.type.slice(0, 30)}" tokens`} are not imported. ${UNREAD}` });
    else
      entries.push({
        sourceId: t.path,
        path: t.path,
        segments: t.segments,
        type: r.type as ImportEntry['type'],
        value: r.value,
        ...(t.description ? { description: t.description } : {})
      });
  }
  const { candidates } = candidatesOf(entries, themeById, { skipped, typography: (v) => typography(v, byPath, resolve) });
  return { candidates, skipped, count };
}

/** What a DTCG file's text comes to before its tokens are placed. */
function readCandidates(
  text: string,
  themeById: ReadonlyMap<string, DtcgThemeToken>
): { error: string } | { candidates: Candidate[]; skipped: DtcgSkip[]; count: number } {
  const parsed = parseDtcg(text);
  return 'error' in parsed ? parsed : rootCandidates(parsed.root, themeById);
}

/** Each entry converted and given its kind of style, or left out with why (added to `options.skipped`, in order). */
function candidatesOf(
  entries: readonly (ImportEntry | DtcgSkip)[],
  themeById: ReadonlyMap<string, DtcgThemeToken>,
  options: MapOptions & { skipped: DtcgSkip[] }
): { candidates: Candidate[] } {
  const skipped = options.skipped;
  const candidates: Candidate[] = [];
  for (const e of entries) {
    if (!('sourceId' in e)) {
      skipped.push(e);
      continue;
    }
    const steps = e.segments.map(idStep);
    if (!steps.length || steps.some((x) => !x)) {
      skipped.push({ path: e.path, reason: 'Its name has no letters or numbers to name a style by.' });
      continue;
    }
    const kind = groupOf(e.type, steps, themeById, e.hint, options.unplaced);
    if ('reason' in kind) {
      skipped.push({ path: e.path, reason: kind.reason });
      continue;
    }
    const g = kind.group;
    const v =
      g === 'text'
        ? (options.typography?.(e.value) ?? { ok: false as const, reason: `Typography is not imported. ${UNREAD}` })
        : g === 'color'
          ? dtcgColor(e.value)
          : g === 'font'
            ? dtcgFontFamily(e.value)
            : dtcgDimension(e.value);
    if (!v.ok) {
      skipped.push({ path: e.path, reason: v.reason });
      continue;
    }
    candidates.push({ token: e, group: g, steps, value: v.value });
  }
  return { candidates };
}

/**
 * Tokens of a file (`entries`, with what was left out on the way in their place) as saved styles for a site on a
 * theme with styles `theme`: each converted, matched to a theme style its path names or added as the author's own,
 * and checked as the saved-styles reader checks it. `count` is every token the file had.
 */
export function mapImportTokens(
  entries: readonly (ImportEntry | DtcgSkip)[],
  count: number,
  theme: readonly DtcgThemeToken[],
  options: MapOptions = {}
): DtcgImport {
  const themeById = new Map(theme.map((t) => [t.id, t]));
  const skipped = [...(options.skipped ?? [])];
  const { candidates } = candidatesOf(entries, themeById, { ...options, skipped });
  return place(candidates, skipped, count, themeById);
}

/**
 * The tokens of a DTCG file `text`, as saved styles for a site on a theme with styles `theme`, with what was left out;
 * or why the file can't be read at all.
 */
export function readDtcgTokens(
  text: string,
  theme: readonly DtcgThemeToken[],
  dark?: { text: string; mode: 'system' | 'toggle' }
): DtcgImport | { error: string } {
  const parsed = parseDtcg(text);
  return 'error' in parsed ? parsed : readDtcgRoot(parsed.root, theme, dark);
}

/** The tokens of a DTCG file already parsed (`root`, its JSON), as `readDtcgTokens` reads them. */
export function readDtcgRoot(
  root: unknown,
  theme: readonly DtcgThemeToken[],
  dark?: { text: string; mode: 'system' | 'toggle' }
): DtcgImport | { error: string } {
  const themeById = new Map(theme.map((t) => [t.id, t]));
  const read = rootCandidates(root, themeById);
  if ('error' in read) return read;
  const out = place(read.candidates, read.skipped, read.count, themeById);
  if (dark) out.dark = readDark(dark, out.mapped, out.styles);
  return out;
}

/**
 * An import's styles as the file `from` names brings them (#5915): each it adds as the author's own keeps where it came
 * from, so the next version of the file is matched to it there.
 */
export function withTokenOrigins(read: Pick<DtcgImport, 'styles' | 'mapped'>, from: Omit<TokenOrigin, 'path'>): PresetStyles {
  const paths = new Map(read.mapped.filter((m) => !m.theme).map((m) => [m.id, m.path]));
  return {
    ...read.styles,
    custom: read.styles.custom.map((t) => {
      const path = paths.get(t.id);
      const origin = path === undefined ? null : readTokenOrigin({ ...from, file: from.file.slice(0, 255), path });
      return origin ? { ...t, origin } : t;
    })
  };
}

/** Candidates placed: each sets the theme style its path names, or is added as the author's own, as styles hold them. */
function place(
  candidates: readonly Candidate[],
  skipped: DtcgSkip[],
  count: number,
  themeById: ReadonlyMap<string, DtcgThemeToken>
): DtcgImport {
  // Theme styles: a path naming one exactly (`color.brand`) comes before one naming it by another word for its kind
  // (`colors.brand`), whatever order the file has them in; a second path for the same style is added as the author's own.
  const themed = new Map<Candidate, DtcgThemeToken>();
  const claimed = new Set<string>();
  for (const exact of [true, false])
    for (const c of candidates) {
      if (themed.has(c)) continue;
      const id = exact ? c.steps.join('.') : themeId(c.steps, c.group);
      const match = themeById.get(id);
      if (match && match.group === c.group && !claimed.has(id)) {
        themed.set(c, match);
        claimed.add(id);
      }
    }

  const styles: PresetStyles = { overrides: {}, themeTokens: {}, custom: [] };
  const mapped: DtcgMapped[] = [];
  for (const c of candidates) {
    const match = themed.get(c);
    let id: string;
    let value = c.value;
    if (match) {
      id = match.id;
      // A theme text style keeps its casing and font settings: the file's typography can't say them.
      const own = match.value;
      if (c.group === 'text' && own && typeof own === 'object' && !('token' in own)) {
        const extras = Object.fromEntries(TEXT_EXTRAS.filter((k) => own[k] !== undefined).map((k) => [k, own[k]]));
        value = { ...(value as object), ...extras } as TokenValue;
      }
    } else {
      // Under a `custom-` step, as token.create names them, so a style a later theme adds never takes the name; short
      // enough for this file's own numbering and then applying's to fit.
      const base = `${c.group}.custom-${ownSteps(c.steps, c.group).join('-')}`;
      if (base.length > MAX_ID - 10 || !TOKEN_ID.test(base)) {
        skipped.push({ path: c.token.path, reason: 'Its name is too long to name a style by.' });
        continue;
      }
      id = base;
      for (let n = 2; claimed.has(id) || themeById.has(id); n++) id = `${base}-${n}`;
      if (styles.custom.length >= MAX_CUSTOM) {
        skipped.push({ path: c.token.path, reason: `A project can have at most ${MAX_CUSTOM} of your own site styles.` });
        continue;
      }
    }
    if (!storable(id, c.group, value, !!match)) {
      skipped.push({ path: c.token.path, reason: 'Its value is longer or larger than a site style holds.' });
      continue;
    }
    claimed.add(id);
    if (match) {
      styles.overrides[id] = value;
      styles.themeTokens[id] = { group: c.group, label: match.label };
    } else
      styles.custom.push({
        id,
        label: labelOf(c.token.segments, c.group),
        group: c.group,
        value,
        ...(c.token.description ? { description: c.token.description.slice(0, 200) } : {})
      });
    mapped.push({ path: c.token.path, sourceId: c.token.sourceId, id, group: c.group, theme: !!match });
  }
  return { styles, tokens: count, mapped, skipped };
}

/** A typography token's value as a text style. */
function typography(
  v: unknown,
  byPath: ReadonlyMap<string, RawToken>,
  resolve: (path: string) => Resolved
): { ok: true; value: TokenValue } | { ok: false; reason: string } {
  if (!isRecord(v)) return { ok: false, reason: 'Its value is not a typography object.' };
  const part = (key: string, name: string): { ok: true; value: unknown } | { ok: false; reason: string } => {
    if (!Object.hasOwn(v, key)) return { ok: false, reason: `Its typography has no ${name}.` };
    const target = aliasOf(v[key]);
    if (target === null) return { ok: true, value: v[key] };
    if (!byPath.has(target)) return { ok: false, reason: `Its ${name} follows ${named(target)}, which the file doesn’t have.` };
    const r = resolve(target);
    return r.ok ? r : { ok: false, reason: `Its ${name} follows ${named(target)}, ${r.leads}.` };
  };
  const family = part('fontFamily', 'font family');
  if (!family.ok) return family;
  const f = dtcgFontFamily(family.value);
  if (!f.ok) return { ok: false, reason: `Its font family: ${f.reason}` };
  const size = part('fontSize', 'font size');
  if (!size.ok) return size;
  const s = dtcgDimension(size.value);
  if (!s.ok) return { ok: false, reason: `Its font size: ${s.reason}` };
  if (parseFloat(s.value) <= 0) return { ok: false, reason: 'Its font size must be larger than 0.' };
  const tracking = part('letterSpacing', 'letter spacing');
  if (!tracking.ok) return tracking;
  const t = dtcgDimension(tracking.value);
  if (!t.ok) return { ok: false, reason: `Its letter spacing: ${t.reason}` };
  const weight = part('fontWeight', 'font weight');
  if (!weight.ok) return weight;
  const w = weight.value;
  const weightNum = typeof w === 'number' ? w : typeof w === 'string' ? WEIGHTS[w.trim().toLowerCase()] : undefined;
  if (weightNum === undefined || !Number.isFinite(weightNum))
    return { ok: false, reason: 'Its font weight is not a number or a weight name such as bold.' };
  if (weightNum < 100 || weightNum > 900)
    return { ok: false, reason: `Its font weight is ${weightNum}: text styles take weights from 100 to 900.` };
  const lineHeight = part('lineHeight', 'line height');
  if (!lineHeight.ok) return lineHeight;
  const line = typeof lineHeight.value === 'number' ? cssNumber(lineHeight.value) : null;
  if (line === null || parseFloat(line) <= 0) return { ok: false, reason: 'Its line height must be a number larger than 0, such as 1.5.' };
  return {
    ok: true,
    value: { family: f.value, size: s.value, lineHeight: line, weight: weightNum, tracking: t.value } as unknown as TokenValue
  };
}

/**
 * A companion dark-mode file's colors, matched by token path to the colors the light file brings (their IDs are the
 * ones the plan assigned), written as the dark palette of `styles`. A dark color with no light color at its path is
 * reported and the rest still go in; a file that can't be read leaves the light import as it was.
 */
function readDark(dark: { text: string; mode: 'system' | 'toggle' }, mapped: readonly DtcgMapped[], styles: PresetStyles): DtcgDark {
  const read = readCandidates(dark.text, new Map());
  if ('error' in read) return { tokens: 0, matched: [], skipped: [], error: read.error };
  const light = new Map(mapped.filter((m) => m.group === 'color').map((m) => [m.path, m]));
  const skipped = [...read.skipped];
  const matched: DtcgDark['matched'] = [];
  const darkOverrides: NonNullable<PresetStyles['darkOverrides']> = {};
  const seen = new Set<string>();
  for (const c of read.candidates) {
    if (c.group !== 'color') {
      skipped.push({ path: c.token.path, reason: 'Only colors are read from the dark file.' });
      continue;
    }
    const to = light.get(c.token.path);
    if (!to) {
      skipped.push({ path: c.token.path, reason: 'The light file has no color at this path.' });
      continue;
    }
    if (seen.has(to.id) || !storable(to.id, 'color', c.value, to.theme)) {
      skipped.push({
        path: c.token.path,
        reason: seen.has(to.id) ? 'Another dark color already sets this one.' : 'Its value is longer or larger than a site style holds.'
      });
      continue;
    }
    seen.add(to.id);
    darkOverrides[to.id] = c.value as string;
    matched.push({ path: c.token.path, id: to.id });
  }
  if (matched.length) {
    styles.colorSchemeMode = dark.mode;
    styles.darkOverrides = darkOverrides;
  }
  return { tokens: read.count, matched, skipped };
}

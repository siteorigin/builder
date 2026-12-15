/**
 * A saved style (#5312): a project's Site styles kept in the author's personal library (`userData/saved-styles/`), so any
 * other project can take them on in one step. It holds what the author changed, not the theme's own values: the theme
 * styles' overrides, the author's own styles ("Yours"), the dark palette when visitors get one, the motion style, how
 * each font loads and the defaults for the site's elements (#5386). Applying it (engine/style-preset.ts) lays those over the site's styles, keeping the rest.
 *
 * Everything read from a file or an operation passes `readPresetStyles`, which keeps only what is well formed and within
 * bounds: a hand-edited file is left out of the list, never applied half read.
 */
import {
  ELEMENT_DEFAULT_TAGS,
  LINK_UNDERLINES,
  isAppearPreset,
  MOTION_SPEEDS,
  PAGE_TRANSITIONS,
  type DarkColorValue,
  type ElementDefault,
  type ElementDefaults,
  type FontDisplay,
  type SiteMotion,
  type TokenDef,
  type TokenGroup,
  type TokenOrigin,
  type TokenValue
} from './types';
import { FONT_DISPLAYS } from './fonts';
import { ELEMENT_DEFAULT_FIELDS } from './element-defaults';

export const TOKEN_GROUPS: readonly TokenGroup[] = ['color', 'font', 'text', 'space', 'container', 'radius', 'shadow', 'border'];

/** The styles a saved style lays over a site's. */
export interface PresetStyles {
  /** The theme styles' values, by ID, as the project it was saved from had them. */
  overrides: Record<string, TokenValue>;
  /** The kind and name of each theme style `overrides` and `darkOverrides` name, in the theme it was saved from. */
  themeTokens: Record<string, { group: TokenGroup; label: string }>;
  /** The author's own styles, in the order the project had them. */
  custom: TokenDef[];
  /** Present when visitors of the project it was saved from got a dark palette: how they got it. */
  colorSchemeMode?: 'system' | 'toggle';
  /** The dark palette's own colours, by colour ID: only with `colorSchemeMode`. */
  darkOverrides?: Record<string, DarkColorValue>;
  motion?: SiteMotion;
  fontDisplay?: Record<string, FontDisplay>;
  /** The defaults for the site's elements (#5386), their links by ID as the project it was saved from named its styles. */
  elementDefaults?: ElementDefaults;
}

/** What every entry of the personal style library has. */
interface SavedEntry {
  id: string;
  name: string;
  savedAt: string;
  /** The name of the project it was saved from. */
  from?: string;
  /** The theme of the project it was saved from. */
  theme: { id: string; name: string };
}

/** A site's styles as its file keeps them: laid over another site's with a review (token.applyPreset). */
export interface SavedSiteStyle extends SavedEntry {
  kind?: undefined;
  styles: PresetStyles;
}

/**
 * An author's own color scheme (#5601): every color of a theme as a site on it had them, shown among that theme's
 * style variations and chosen as one of them (token.applyColorScheme). A color is a value, or a link to another of the
 * theme's colors; a link to one of the site's own colors is saved as the color it led to, so the scheme looks the same
 * in a project whose own colors differ.
 */
export interface SavedColorScheme extends SavedEntry {
  kind: 'scheme';
  colors: SchemeColors;
}

/** A color scheme's colors, by the theme's color IDs. */
export type SchemeColors = Record<string, string | { token: string }>;

/** An entry of the personal style library as its file keeps it: a site's styles, or a color scheme. */
export type SavedStyle = SavedSiteStyle | SavedColorScheme;

export const isColorScheme = (s: SavedStyle): s is SavedColorScheme => s.kind === 'scheme';

/** A saved style's ID: also its file's name, so nothing else is ever accepted as one. */
const STYLE_ID = /^ss_[A-Za-z0-9]{8,32}$/;
export const isSavedStyleId = (id: unknown): id is string => typeof id === 'string' && STYLE_ID.test(id);
/** The longest name a saved style is given. */
export const SAVED_STYLE_NAME_MAX = 60;

/** A name as the library keeps it (runs of spaces as one, trimmed, at most SAVED_STYLE_NAME_MAX long), or null when there is none. */
export function savedStyleName(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const n = name.replace(/\s+/g, ' ').trim();
  return n ? n.slice(0, SAVED_STYLE_NAME_MAX).trim() : null;
}

/** A style's ID as a theme can write one (main/packs/manifest-schema.ts): dotted lowercase names. */
const TOKEN_ID = /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)*$/;
const MAX_OVERRIDES = 400;
const MAX_CUSTOM = 200;
const MAX_VALUE = 2000;
const TEXT_KEYS = ['family', 'size', 'lineHeight', 'weight', 'tracking', 'transform', 'features', 'variations'] as const;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isTokenId = (v: unknown): v is string => typeof v === 'string' && v.length <= 120 && TOKEN_ID.test(v);
/**
 * One of the author's own styles' IDs, under its kind as token.create and component imports name them, so the variables
 * it writes start with its kind's (`--so-color-…`), apart from those the generator writes for the site (`--so-grid-…`).
 */
const isCustomId = (id: string, group: TokenGroup) => isTokenId(id) && id.startsWith(`${group}.`);
const isGroup = (v: unknown): v is TokenGroup => typeof v === 'string' && (TOKEN_GROUPS as string[]).includes(v);
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
/** Keys a record may have: never one that changes what an object is. */
const ownKeys = (r: Record<string, unknown>) => Object.keys(r).filter((k) => k !== '__proto__' && k !== 'constructor' && k !== 'prototype');

const link = (v: unknown): { token: string } | null =>
  isRecord(v) && Object.keys(v).length === 1 && isTokenId(v.token) ? { token: v.token } : null;

/** The longest path, and name of a file or collection, an origin keeps (a token's path is at most 300: shared/dtcg.ts). */
const MAX_ORIGIN = 400;

/** Where a style came from in a design tokens file (#5915), or null when `v` doesn't say. */
export function readTokenOrigin(v: unknown): TokenOrigin | null {
  if (!isRecord(v) || (v.kind !== 'dtcg' && v.kind !== 'figma')) return null;
  const { kind, path, collection, file } = v;
  if (!text(path, MAX_ORIGIN) || !path || !text(file, MAX_ORIGIN)) return null;
  if (collection !== undefined && !text(collection, MAX_ORIGIN)) return null;
  return { kind, path, ...(collection !== undefined ? { collection } : {}), file };
}

/**
 * Whether two styles came from the same place in a design tokens file: the same path, of the same kind of file, and in
 * a Figma export the same collection. The file's own name doesn't count. One with no origin is from nowhere in common.
 */
export function sameOrigin(a: unknown, b: unknown): boolean {
  const [x, y] = [readTokenOrigin(a), readTokenOrigin(b)];
  return !!x && !!y && x.kind === y.kind && x.path === y.path && x.collection === y.collection;
}

/** A style's value, or null when it isn't one: a value, a link to another style, or a text style's metrics. */
function readValue(v: unknown): TokenValue | null {
  if (typeof v === 'string') return v.length <= MAX_VALUE ? v : null;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  const l = link(v);
  if (l) return l;
  if (!isRecord(v)) return null;
  const out: Record<string, unknown> = {};
  for (const k of TEXT_KEYS) {
    if (!Object.hasOwn(v, k)) continue;
    const x = v[k];
    if (k === 'family') {
      const fl = link(x);
      if (fl) out.family = fl;
      else if (text(x, 400)) out.family = x;
      else return null;
    } else if (k === 'weight' || k === 'size' || k === 'lineHeight' || k === 'tracking') {
      // A number is a value a metric is set to as well (token.set keeps it as given).
      if (typeof x === 'number' && Number.isFinite(x)) out[k] = x;
      else if (text(x, k === 'weight' ? 20 : MAX_VALUE)) out[k] = x;
      else return null;
    } else if (text(x, MAX_VALUE)) out[k] = x;
    else return null;
  }
  return ['family', 'size', 'lineHeight', 'weight', 'tracking'].every((k) => out[k] !== undefined) ? (out as unknown as TokenValue) : null;
}

function readMotion(v: unknown): SiteMotion | undefined | null {
  if (v === undefined) return undefined;
  if (!isRecord(v)) return null;
  const { entrance, speed, pageTransition } = v;
  if (!(entrance === 'none' || isAppearPreset(entrance))) return null;
  if (!(MOTION_SPEEDS as unknown[]).includes(speed)) return null;
  if (pageTransition !== undefined && !(PAGE_TRANSITIONS as unknown[]).includes(pageTransition)) return null;
  return {
    entrance,
    speed: speed as SiteMotion['speed'],
    ...(pageTransition === 'cross-fade' ? { pageTransition: 'cross-fade' as const } : {})
  };
}

/** The styles of a saved style, or null when they are damaged or not styles at all. */
export function readPresetStyles(v: unknown): PresetStyles | null {
  if (!isRecord(v) || !isRecord(v.overrides) || !isRecord(v.themeTokens) || !Array.isArray(v.custom)) return null;
  const overrides: Record<string, TokenValue> = {};
  const keys = ownKeys(v.overrides);
  if (keys.length > MAX_OVERRIDES) return null;
  for (const id of keys) {
    const value = readValue(v.overrides[id]);
    if (!isTokenId(id) || value === null) return null;
    overrides[id] = value;
  }
  const themeTokens: PresetStyles['themeTokens'] = {};
  const named = ownKeys(v.themeTokens);
  if (named.length > MAX_OVERRIDES * 2) return null;
  for (const id of named) {
    const t = v.themeTokens[id];
    if (!isTokenId(id) || !isRecord(t) || !isGroup(t.group) || !text(t.label, 200)) return null;
    themeTokens[id] = { group: t.group, label: t.label };
  }
  if (v.custom.length > MAX_CUSTOM) return null;
  const custom: TokenDef[] = [];
  const ids = new Set<string>();
  for (const t of v.custom) {
    if (!isRecord(t) || !isGroup(t.group) || typeof t.id !== 'string' || !isCustomId(t.id, t.group) || ids.has(t.id)) return null;
    if (!text(t.label, 60) || !t.label.trim()) return null;
    if (t.description !== undefined && !text(t.description, 200)) return null;
    const value = readValue(t.value);
    if (value === null) return null;
    ids.add(t.id);
    // An origin a hand edit spoiled says nothing of how the style looks: it is dropped, and the style kept.
    const origin = readTokenOrigin(t.origin);
    custom.push({
      id: t.id,
      label: t.label,
      group: t.group,
      value,
      ...(t.description ? { description: t.description } : {}),
      ...(origin ? { origin } : {})
    });
  }
  const out: PresetStyles = { overrides, themeTokens, custom };
  if (v.colorSchemeMode !== undefined) {
    if (v.colorSchemeMode !== 'system' && v.colorSchemeMode !== 'toggle') return null;
    out.colorSchemeMode = v.colorSchemeMode;
  }
  if (v.darkOverrides !== undefined) {
    if (!out.colorSchemeMode || !isRecord(v.darkOverrides)) return null;
    const dark: Record<string, DarkColorValue> = {};
    const darkKeys = ownKeys(v.darkOverrides);
    if (darkKeys.length > MAX_OVERRIDES) return null;
    for (const id of darkKeys) {
      const x = v.darkOverrides[id];
      const value = typeof x === 'string' && x.length <= 200 ? x : link(x);
      if (!isTokenId(id) || value === null) return null;
      dark[id] = value;
    }
    out.darkOverrides = dark;
  }
  const motion = readMotion(v.motion);
  if (motion === null) return null;
  if (motion) out.motion = motion;
  if (v.fontDisplay !== undefined) {
    if (!isRecord(v.fontDisplay)) return null;
    const fd: Record<string, FontDisplay> = {};
    const families = ownKeys(v.fontDisplay);
    if (families.length > 100) return null;
    for (const family of families) {
      const d = v.fontDisplay[family];
      if (!text(family, 80) || !family.trim() || !(FONT_DISPLAYS as unknown[]).includes(d)) return null;
      fd[family] = d as FontDisplay;
    }
    if (families.length) out.fontDisplay = fd;
  }
  if (v.elementDefaults !== undefined) {
    const read = readElementDefaults(v.elementDefaults);
    if (!read) return null;
    if (Object.keys(read).length) out.elementDefaults = read;
  }
  return out;
}

/** A saved style's element defaults: only the elements and fields shared/element-defaults.ts knows, in their one shape. */
function readElementDefaults(v: unknown): ElementDefaults | null {
  if (!isRecord(v)) return null;
  const out: ElementDefaults = {};
  for (const tag of ownKeys(v)) {
    if (!(ELEMENT_DEFAULT_TAGS as readonly string[]).includes(tag)) return null;
    const row = v[tag];
    if (!isRecord(row)) return null;
    const fields = ELEMENT_DEFAULT_FIELDS[tag as keyof typeof ELEMENT_DEFAULT_FIELDS] as readonly string[];
    const kept: Record<string, unknown> = {};
    for (const field of ownKeys(row)) {
      const x = row[field];
      if (!fields.includes(field)) return null;
      const value =
        field === 'textStyle' || field === 'color'
          ? link(x)
          : field === 'underline'
            ? (LINK_UNDERLINES as readonly unknown[]).includes(x)
              ? x
              : null
            : x === 'strong'
              ? x
              : null;
      if (value === null) return null;
      kept[field] = value;
    }
    if (Object.keys(kept).length) out[tag as keyof ElementDefaults] = kept as ElementDefault;
  }
  return out;
}

/** A saved style read from its file, or null when it is damaged or not one. */
export function readSavedStyle(v: unknown, id: string): SavedStyle | null {
  if (!isRecord(v) || v.id !== id || !isSavedStyleId(id)) return null;
  if (!text(v.name, SAVED_STYLE_NAME_MAX) || !v.name.trim() || !text(v.savedAt, 60)) return null;
  if (v.from !== undefined && !text(v.from, 200)) return null;
  const theme = v.theme;
  if (!isRecord(theme) || !text(theme.id, 100) || !text(theme.name, 200)) return null;
  const entry: SavedEntry = {
    id,
    name: v.name,
    savedAt: v.savedAt,
    ...(v.from ? { from: v.from } : {}),
    theme: { id: theme.id, name: theme.name }
  };
  if (v.kind === 'scheme') {
    const colors = readSchemeColors(v.colors);
    return colors ? { ...entry, kind: 'scheme', colors } : null;
  }
  if (v.kind !== undefined) return null;
  const styles = readPresetStyles(v.styles);
  return styles ? { ...entry, styles } : null;
}

/** The most colors a color scheme holds: far more than any theme has. */
const MAX_SCHEME_COLORS = 200;
/** The longest color value a scheme keeps: a `color-mix()` of a few colors fits many times over. */
export const SCHEME_VALUE_MAX = 400;

/**
 * A color scheme's colors read from a file or an operation, or null when they are not well formed: theme style IDs,
 * each a color as CSS text or a link to another of them. Whether the colors are ones the site's theme has, and whether
 * each value is a color, is the operation's to check against the site (engine/own-color-scheme.ts).
 */
export function readSchemeColors(v: unknown): SchemeColors | null {
  if (!isRecord(v)) return null;
  const keys = Object.keys(v);
  if (!keys.length || keys.length > MAX_SCHEME_COLORS) return null;
  const out: SchemeColors = {};
  for (const id of keys) {
    if (!isTokenId(id) || !id.startsWith('color.')) return null;
    const value = v[id];
    if (typeof value === 'string') {
      if (!value.trim() || value.length > SCHEME_VALUE_MAX) return null;
      out[id] = value;
      continue;
    }
    const l = link(value);
    if (!l || !l.token.startsWith('color.')) return null;
    out[id] = l;
  }
  return out;
}

/** Whether a saved style holds anything to lay over a site's styles. */
export const presetIsEmpty = (s: PresetStyles): boolean =>
  !Object.keys(s.overrides).length && !s.custom.length && !s.colorSchemeMode && !s.motion && !s.fontDisplay && !s.elementDefaults;

/**
 * A Webflow class's base styles, made into Builder styles (#5389). Designer keeps each class's CSS as `styleLess`, one
 * line of declarations, and names its pictures by asset (`@img_<id>`), its variables by ID (`@var_…`) and anything it
 * can't model as raw text (`@raw<|…|>`). The layout, gap, padding, type, colour, background, border and corner
 * declarations Builder has controls for come across as the values those controls take, checked as the Inspector
 * checks them; anything else (a variable, a unit or keyword Builder doesn't take, a property it has no control for) is
 * left out. A background picture is kept by its address, for the paste to bring into Assets first.
 *
 * Pure: the paste reads it (engine/webflow-paste). A combo class's, a breakpoint's and a state's styles stay out.
 */
import type { BackgroundRepeat, StyleValue } from '@shared/types';
import { STYLE_PROP_MAP, splitTop, styleSetFor, validateStyleValue } from '@shared/styles';
import { BORDER_LINES, formatBorder, parseBorder } from '@shared/css-parts';
import { parseFocus } from '@shared/focus';

/** The most declarations read from one class: far past any Designer writes. */
const MAX_DECLARATIONS = 400;
/** The longest value read: a grid's columns or a colour function are far shorter. */
const MAX_VALUE = 400;

/** A background picture a class names, by its address, sized and repeated as it was. */
export interface WebflowBackground {
  url: string;
  size?: 'cover' | 'contain' | 'tile';
  repeat?: BackgroundRepeat;
  position?: string;
}

/** A class's styles as Builder takes them: style ID to value, not yet sorted by what an element takes. */
export interface WebflowLook {
  styles: Record<string, StyleValue>;
  background?: WebflowBackground;
  /** The class's background is a picture of the site's that the copy doesn't say the address of: it can't come across. */
  lostPicture?: true;
}

/** How an element lays out its children by its Webflow type, before its class says anything: an H Flex's or V Flex's. */
export type WebflowFlex = 'row' | 'column';

/** What kind of Builder node a style goes on: a container, a heading or paragraph, or an image. */
export type WebflowStyleKind = 'element' | 'text' | 'image';

/**
 * `styleLess` as its declarations, property (in lower case) and value, in order: split at each semicolon that isn't
 * inside parentheses, quotes or Designer's raw text, so an address or a function never splits a declaration.
 */
export function parseStyleLess(text: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  let depth = 0;
  let quote = '';
  let raw = false;
  let start = 0;
  const take = (end: number) => {
    const decl = text.slice(start, end);
    start = end + 1;
    const colon = decl.indexOf(':');
    if (colon < 0) return;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const value = decl.slice(colon + 1).trim();
    if (/^-?[a-z][a-z-]*$/.test(prop) && value && out.length < MAX_DECLARATIONS) out.push([prop, value]);
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (raw) {
      if (ch === '|' && text[i + 1] === '>') raw = false;
    } else if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '<' && text[i + 1] === '|') raw = true;
    else if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ';' && depth === 0) take(i);
  }
  take(text.length);
  return out;
}

const SIDES = ['top', 'right', 'bottom', 'left'] as const;
type Side = (typeof SIDES)[number];
const CORNERS = ['top-left', 'top-right', 'bottom-right', 'bottom-left'] as const;
type Corner = (typeof CORNERS)[number];
/** Each side and corner as Builder names it, in the logical terms its controls use. */
const PADDING: Record<Side, string> = {
  top: 'paddingBlockStart',
  right: 'paddingInlineEnd',
  bottom: 'paddingBlockEnd',
  left: 'paddingInlineStart'
};
const BORDER: Record<Side, string> = {
  top: 'borderBlockStart',
  right: 'borderInlineEnd',
  bottom: 'borderBlockEnd',
  left: 'borderInlineStart'
};
const RADIUS: Record<Corner, string> = {
  'top-left': 'radiusStartStart',
  'top-right': 'radiusStartEnd',
  'bottom-right': 'radiusEndEnd',
  'bottom-left': 'radiusEndStart'
};

/** The words of a value, split at spaces outside functions. */
const words = (value: string) => splitTop(value.trim(), (ch) => /\s/.test(ch)).filter(Boolean);
/** One to four values for the four sides (or corners), as CSS spreads them. */
function fourWays(value: string): [string, string, string, string] | null {
  const w = words(value);
  if (!w.length || w.length > 4) return null;
  const [a, b = a, c = a, d = b] = w;
  return [a, b, c, d];
}
/**
 * Flexbox's and Grid's start and end, as Builder's controls name them. Space around and space evenly have no control:
 * spacing the children out, as space between does, is nearer than leaving them at the start.
 */
const placement = (v: string) =>
  v === 'flex-start' ? 'start' : v === 'flex-end' ? 'end' : v === 'space-around' || v === 'space-evenly' ? 'space-between' : v;
/** Every value of a shorthand that its own control takes, or null when one isn't (CSS ignores such a declaration whole). */
const each = (values: string[] | null, prop: string) => (values?.every((v) => validateStyleValue(prop, v) === null) ? values : null);
// Every line CSS draws, those without a field among them: a border in one of those is left out, never misread.
const LINE_WORDS = new Set<string>([...BORDER_LINES, 'none', 'hidden', 'groove', 'ridge', 'inset', 'outset']);
const WIDTH_KEYWORDS = new Set(['thin', 'medium', 'thick']);
/** CSS's keywords for a whole value; a border they name is taken as one CSS starts with: none. */
const WIDE_KEYWORDS = new Set(['initial', 'unset', 'inherit', 'revert', 'revert-layer']);
/**
 * A border shorthand's width, line and colour, each as CSS sets it when the shorthand leaves it out: no line, the
 * text's colour, and a keyword's width (left unset, which no field shows). Checked once the sides are put together.
 * Null when CSS would ignore the declaration (two colours, say), so what was said before it stands.
 */
function borderWords(value: string): { width?: string; style: string; color: string } | null {
  const out: { width?: string; style: string; color: string } = { style: 'none', color: 'currentcolor' };
  const all = words(value);
  if (all.length === 1 && WIDE_KEYWORDS.has(all[0].toLowerCase())) return out;
  const seen = new Set<string>();
  for (const word of all) {
    const lower = word.toLowerCase();
    if (WIDE_KEYWORDS.has(lower)) return null;
    const part = LINE_WORDS.has(lower) ? 'style' : /^[+-]?(?:\d|\.\d)/.test(word) || WIDTH_KEYWORDS.has(lower) ? 'width' : 'color';
    if (seen.has(part)) return null;
    seen.add(part);
    if (part === 'style') out.style = lower;
    else if (part === 'color') out.color = word;
    else if (!WIDTH_KEYWORDS.has(lower)) out.width = word;
  }
  return out;
}
/** A picture's address: Designer's asset reference, or one url(). */
function pictureOf(value: string, assetUrl: (id: string) => string | undefined): string | undefined {
  const s = value.trim();
  const asset = /^@img_([A-Za-z0-9_-]{1,64})$/.exec(s);
  if (asset) return assetUrl(asset[1]);
  const url = /^url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s"'()]*))\s*\)$/i.exec(s);
  const address = url ? (url[1] ?? url[2] ?? url[3] ?? '').trim() : '';
  return /^https?:\/\//i.test(address) ? address : undefined;
}

/**
 * A class's `styleLess` made into Builder styles: the later of two declarations for the same thing wins, as in CSS,
 * and a shorthand counts only when all of it can be read. `assetUrl` gives the address of the picture Designer names
 * by asset ID; `flex`, how the element lays out by its type. What Builder can't take is left out; nothing here is
 * checked against an element yet (see `stylesFor`).
 */
export function webflowLook(styleLess: string, assetUrl: (id: string) => string | undefined, flex?: WebflowFlex): WebflowLook {
  // An H Flex or V Flex is a flexbox by its type: its class's alignment and wrap count without saying so again.
  let display: string | undefined = flex ? 'flex' : undefined;
  let direction: string | undefined = flex;
  let lostPicture = false;
  let wrap: boolean | undefined;
  const plain: Record<string, string> = {};
  const gap: { row?: string; column?: string } = {};
  const padding: Partial<Record<Side, string>> = {};
  const border: Record<Side, { width?: string; style?: string; color?: string }> = { top: {}, right: {}, bottom: {}, left: {} };
  const radius: Partial<Record<Corner, string>> = {};
  let background: { url?: string; size?: string; repeat?: string; position?: string } = {};

  for (const [prop, value] of parseStyleLess(styleLess)) {
    // Designer's variables and raw text name nothing Builder has; nor does a value this long or marked important.
    if (value.length > MAX_VALUE || /@var_|@raw<\||var\(|!\s*important\s*$/i.test(value)) continue;
    const v = value.toLowerCase();
    const side = /^(?:padding|border)-(top|right|bottom|left)(?:-(width|style|color))?$/.exec(prop);
    const corner = /^border-(top-left|top-right|bottom-right|bottom-left)-radius$/.exec(prop);
    if (prop === 'display') display = v;
    else if (prop === 'flex-direction') direction = v;
    else if (prop === 'flex-wrap') wrap = v === 'wrap' ? true : v === 'nowrap' ? false : undefined;
    else if (prop === 'align-items') plain.align = placement(v);
    else if (prop === 'justify-content') plain.justify = placement(v);
    else if (prop === 'grid-template-columns') plain.gridTemplate = value;
    else if (prop === 'grid-template-rows') plain.gridTemplateRows = value;
    else if (prop === 'gap' || prop === 'grid-gap') {
      const w = each(words(value), 'gap');
      if (w && (w.length === 1 || w.length === 2)) [gap.row, gap.column] = [w[0], w[1] ?? w[0]];
    } else if (prop === 'row-gap' || prop === 'grid-row-gap') gap.row = value;
    else if (prop === 'column-gap' || prop === 'grid-column-gap') gap.column = value;
    else if (prop === 'padding') {
      const four = each(fourWays(value), PADDING.top);
      if (four) SIDES.forEach((s, i) => (padding[s] = four[i]));
    } else if (side && prop.startsWith('padding')) padding[side[1] as Side] = value;
    else if (prop === 'max-width') plain.maxWidth = value;
    else if (prop === 'min-height') plain.minHeight = value;
    else if (prop === 'font-size') plain.fontSize = value;
    else if (prop === 'line-height') plain.lineHeight = value;
    else if (prop === 'font-weight') plain.fontWeight = v === 'normal' ? '400' : v === 'bold' ? '700' : v;
    else if (prop === 'font-style') plain.fontStyle = v;
    else if (prop === 'letter-spacing') plain.letterSpacing = value;
    else if (prop === 'text-align') plain.textAlign = v === 'left' ? 'start' : v === 'right' ? 'end' : v;
    else if (prop === 'text-transform') plain.textTransform = v;
    else if (prop === 'color') plain.color = value;
    else if (prop === 'background-color') plain.background = value;
    else if (prop === 'background-image') {
      // One picture: several layers, or a picture with a gradient, are left out whole. Its size and place stay.
      const url = v === 'none' ? undefined : pictureOf(value, assetUrl);
      background = { ...background, url };
      lostPicture = !url && /^@img_/i.test(value.trim());
    } else if (prop === 'background-size') background.size = v;
    else if (prop === 'background-repeat') background.repeat = v;
    else if (prop === 'background-position') background.position = v;
    else if (prop === 'border') {
      const parts = borderWords(value);
      if (parts) for (const s of SIDES) border[s] = { ...parts };
    } else if (prop === 'border-width' || prop === 'border-style' || prop === 'border-color') {
      const four = fourWays(value);
      const key = prop.slice(7) as 'width' | 'style' | 'color';
      if (four) SIDES.forEach((s, i) => (border[s][key] = four[i]));
    } else if (side && side[2]) border[side[1] as Side][side[2] as 'width' | 'style' | 'color'] = value;
    else if (side) {
      const parts = borderWords(value);
      if (parts) border[side[1] as Side] = parts;
    } else if (prop === 'border-radius') {
      // Elliptical corners (a slash between their two radii) have no control.
      const four = splitTop(value, (ch) => ch === '/').length > 1 ? null : fourWays(value);
      if (four) CORNERS.forEach((c, i) => (radius[c] = four[i]));
    } else if (corner) radius[corner[1] as Corner] = words(value).length === 1 ? value : '';
  }

  const styles: Record<string, StyleValue> = { ...plain };
  if (display === 'flex') {
    styles.layout = direction === 'column' || direction === 'column-reverse' ? 'stack' : 'row';
    if (wrap !== undefined) styles.wrap = wrap;
  } else if (display === 'grid') styles.layout = 'grid';
  else if (display === 'block') styles.layout = 'block';
  // Alignment and columns mean something only in the layout that reads them.
  if (display !== 'flex' && display !== 'grid') {
    delete styles.align;
    delete styles.justify;
  }
  if (display !== 'grid') {
    delete styles.gridTemplate;
    delete styles.gridTemplateRows;
  }
  if (gap.row !== undefined && gap.row === gap.column) styles.gap = gap.row;
  else {
    if (gap.row !== undefined) styles.rowGap = gap.row;
    if (gap.column !== undefined) styles.columnGap = gap.column;
  }
  for (const s of SIDES) if (padding[s] !== undefined) styles[PADDING[s]] = padding[s]!;
  // A border Builder's fields can show: a width, a line and a colour, all four sides alike as one.
  const edges = SIDES.map((s): string | null | undefined => {
    const b = border[s];
    if (b.style === undefined && b.width === undefined && b.color === undefined) return undefined;
    if (b.style === 'none' || b.style === 'hidden') return null;
    const parts = parseBorder([b.width ?? '', b.style ?? '', b.color ?? ''].join(' ').trim());
    return parts ? formatBorder(parts) : undefined;
  });
  if (edges.every((e) => e !== undefined && e === edges[0]) && edges[0] !== null) styles.border = edges[0]!;
  else SIDES.forEach((s, i) => edges[i] && (styles[BORDER[s]] = edges[i]!));
  const corners = CORNERS.map((c) => radius[c]);
  if (corners.every((c) => c && c === corners[0])) styles.radius = corners[0]!;
  else CORNERS.forEach((c, i) => corners[i] && (styles[RADIUS[c]] = corners[i]!));

  const look: WebflowLook = { styles, ...(lostPicture ? { lostPicture: true as const } : {}) };
  if (background.url) {
    const size =
      background.size === 'cover' || background.size === 'contain' ? background.size : background.size === 'auto' ? 'tile' : undefined;
    const declared = (['repeat', 'repeat-x', 'repeat-y', 'no-repeat'] as const).find((r) => r === background.repeat);
    const placed = background.position && parseFocus(background.position) !== null ? background.position : undefined;
    // CSS draws a picture at its own size, from the top left corner and tiled, unless the class says otherwise; a
    // picture Builder fits to the box it centres once, so a fitted one says where CSS would have put it.
    const fitted = size === 'cover' || size === 'contain';
    const repeat = declared ?? (size === 'contain' ? 'repeat' : undefined);
    const position = placed ?? (fitted && background.position === undefined ? '0% 0%' : undefined);
    look.background = {
      url: background.url,
      size: size ?? 'tile',
      ...(repeat ? { repeat } : {}),
      ...(position ? { position } : {})
    };
  }
  return look;
}

/**
 * The styles of `styles` a node of `kind` takes, each a value its control takes: a font size on a container, or
 * padding on an image, is left out, as is any value Builder would refuse.
 */
export function stylesFor(kind: WebflowStyleKind, styles: Record<string, StyleValue>): Record<string, StyleValue> {
  const takes = new Set(styleSetFor({ kind }) ?? []);
  const out: Record<string, StyleValue> = {};
  for (const [prop, value] of Object.entries(styles))
    if (takes.has(prop) && Object.hasOwn(STYLE_PROP_MAP, prop) && validateStyleValue(prop, value) === null) out[prop] = value;
  return out;
}

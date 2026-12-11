import type {
  ComponentDefinition,
  GraphNode,
  InstanceNode,
  NodeTree,
  OwnerRef,
  ProjectState,
  ResponsiveStyles,
  StyleProps,
  StyleValue,
  TokenDef
} from '@shared/types';
import { RESPONSIVE_SCOPES, SCREEN_SIZES, scopeAppliesAt, type ScreenSize } from '@shared/responsive-scopes';
import { linkedPresets, presetRules } from '@shared/element-presets';
import { TEXT_TAGS, conditionRef, isBinding, isStateRef, parseStyleScopeKey, repeatProp, slotChildren, slotFallback } from '@shared/types';
import {
  cascadeStyles,
  followedText,
  isGradient,
  isStylePropRef,
  linkOf,
  parseCustomCss,
  styleBindingProblem,
  textMetrics,
  styleToCss,
  tokenVar,
  INSET_SIDES,
  type StyleLayer
} from '@shared/styles';
import { axesOf, designLayers, selectedVariants } from '@shared/variants';
import { itemOverrideClass, liveItemStyles } from '@shared/item-styles';
import { INTERACTION_GROUP_CLASS, isInteractionGroup } from '@shared/interaction-groups';
import { evaluate, rendersIn, type Scope } from '@generator/checks';
import { parseColor, type Rgba } from '@shared/color';
import { compositeOver, contrastBetween, formatRatio, relativeLuminance, TEXT_CONTRAST } from '@shared/contrast';
import { hasDarkPalette, type PaletteScheme } from '@shared/color-scheme';
import { isImageBlock, richTextToPlain, toRichText, type RichBlock } from '@shared/richtext';
import { siteTheme } from '@catalogue/index';
import { showsPart } from '@shared/page-shell';
import { effectiveTokens } from '@engine/effective-tokens';
import { elementDefaults, elementTextStyle } from '@shared/element-defaults';
import { keepWeakerHides } from '@engine/design-styles';
import { detachedClasses, nodeAxes, nodeClass, overrideClass, pageNodeClass, variantClass } from '@shared/component-names';
import { placementStart } from './detach';
import { paintStyles, type PaintNode } from '@shared/section-paint';
import { bundledPaint } from '@engine/shipped-copy';
import { paintsPicture } from '@generator/background';
import { DEFAULT_CLIP, DEFAULT_ORIGIN, imageLayers, isBackgroundImageValue, topOverlay } from '@shared/background-image';
import { scrimColor } from '@shared/scrim-color';
import { photoVariants } from '@generator/photo-tone';
import { displayName } from '@engine/tree';
import {
  rulesOf,
  themeFontRules,
  themePaintRules,
  outweighs,
  themePropertyRules,
  type FontRules,
  type PropertyLookup,
  type PropertyRules,
  type ThemeLayoutRules
} from '@engine/theme-layout-rules';
import { siteGlobalCss } from '@shared/site-code';
import type { Diagnostic } from './validate';
import type { Keeper } from '@engine/validation-cache';
import { itemHeadingFor } from '@shared/item-heading';

/*
 * Text an element's own colours make hard to read (#1489): a text colour picked in the Inspector that disappears into
 * the background behind it, or text over a background picture that nothing makes readable. The theme's own colour
 * pairs are checked in Site styles; this reads the colours a page's (or the header's and footer's) own elements end up
 * with, at each screen size, and in the dark palette too when visitors can see it.
 *
 * - The text colour is the text's own, or the nearest one around it; the background is what is painted behind it, the
 *   text's own and every element's around it, a see-through colour laid over what is beneath.
 * - Over a background picture, the overlay is what the text sits on: a solid one is checked as a colour; a see-through
 *   one could show any part of the picture, so the text is checked against every colour it can make of one, from it
 *   over black to it over white, and is said to need checking when any may be hard to read. A picture with no overlay, or a gradient one, can't be measured,
 *   so its text is said to need checking rather than passed. Text no strength of its overlay makes readable (dark text
 *   under one that darkens the picture) is told to change colour instead (#4089); a Centered hero over a darkened
 *   picture is read in the Dark tone it shows (generator/photo-tone.ts).
 * - Only what is known for certain is measured, since a wrong warning is worse than a missed one. The page starts
 *   with the theme's text colour on its page background; inside a placed code component, whose own markup and
 *   stylesheet may paint anything, nothing is known until an element of the page sets a colour or a background again.
 *   A section a bundled theme ships, exactly as it ships, is read as its release declares it paints (#2200, #3809,
 *   shared/section-paint.ts): its own colours for the options chosen, then the placement's changes to its parts and their items, down to the words it
 *   shows and what is placed in its slots. Its own colours alone choose nothing.
 *   A placed managed component's design is read as its placement renders it (#1893): its elements' styles, the chosen
 *   options and the placement's own changes, cascaded as the stylesheet does, with each site style property at the
 *   token the placement chose, its values deciding its conditions and its lists' items. What is placed in its slots
 *   sits where the design shows them. A component placed inside the design, and a part its UI state decides, are not
 *   read. A finding there names the placement, and the property its colour comes from when there is one. A theme
 *   rule that may paint an element, custom CSS that may, a width range of its container, a fade (opacity), an inset
 *   shadow or a colour this cannot read leaves its text unmeasured; an element positioned or moved away from where it
 *   sits leaves what is behind it unknown. Text that may not render (a condition, a collection's items, a bound text)
 *   is not read, nor are hover, focus and press states.
 * - Text is measured only where an element sets a text colour, a background or a picture on the way to it: the theme's
 *   own colours alone are its pairs' to check.
 * - Text this size needs 4.5:1; text that may be large (a heading, or a size that reaches 24px, or 18.66px bold) 3:1.
 */

type Size = ScreenSize;
const SIZES: readonly Size[] = SCREEN_SIZES;
/** The minimum for large text (WCAG 2.2 AA, 1.4.3). */
const LARGE_TEXT_CONTRAST = 3;
const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 };
const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 };

/**
 * The opaque colours behind text: one colour (`lo` and `hi` the same), or, over a picture a see-through overlay covers,
 * the darkest and lightest the overlay can make of it (painted over black and over white).
 */
interface Ground {
  lo: Rgba;
  hi: Rgba;
  /** False over a picture: the colour behind the text is somewhere between `lo` and `hi`. */
  exact: boolean;
}

/** Why text over a picture can't be measured. */
type Picture = 'bare' | 'gradient';
/** A picture: any colour at all may be behind the text. */
const ANY: Ground = { lo: BLACK, hi: WHITE, exact: false };

/** What paints the text at one screen size in one palette. */
interface Paint {
  /** Nothing shows here: hidden, or inside something that is. Also set where nothing inside can be read (a fade). */
  off: boolean;
  /** The text colour, possibly see-through; null when not known. */
  fg: Rgba | null;
  /** What is behind; null when not known. */
  ground: Ground | null;
  /** A background picture behind with no overlay, or a gradient one: what this can't measure. */
  picture: Picture | null;
  /**
   * Over a picture under an overlay: the ground it makes, and the colour that ground tends to as the overlay gets
   * stronger (the overlay as if it covered the picture, with any see-through colour laid over it since). Read only while
   * the ground is still that one.
   */
  overlay?: { cover: Rgba; ground: Ground };
  /** An element on the way set a text colour, a background or a picture. */
  chosen: boolean;
  /**
   * An element on the way set the author's text colour, which the stylesheet hands down (generator/style-rules.ts
   * handInk): a heading or paragraph inside shows the colour around it, never the site's default for its tag (#5386).
   */
  handed?: boolean;
  /**
   * The colour the theme draws text in on the ground around (`--so-surface-ink`: its dark and brand tones), which a
   * heading or paragraph shows in place of the site's default for its tag: none when undefined, not known when null.
   */
  surface?: Rgba | null;
  /** The text size set on the way, in CSS pixels at most; undefined for the theme's own, null for one this can't read. */
  px: number | null | undefined;
  /** The weight set on the way; undefined for the theme's own, null for one this can't read. */
  weight: number | null | undefined;
  /** The size is the one the site's text style for its tag gives it, nothing of its own setting one (#5386). */
  sized?: boolean;
  /** The placement's site style property the text colour comes from, inside a managed design. */
  fgProp?: string;
  /** The placement's site style property the background comes from, inside a managed design. */
  bgProp?: string;
}

type Key = `${Size}|${PaletteScheme}`;
type Paints = Map<Key, Paint>;

/** Style properties that decide what this reads: set in a container width range, they leave it unknown. */
const READ_PROPS = new Set([
  'color',
  'background',
  'backgroundImage',
  'backgroundClip',
  'opacity',
  'hidden',
  'customCss',
  'textStyle',
  'fontSize',
  'fontWeight',
  'backdropBlur',
  'filter',
  'mixBlendMode',
  'shadow',
  'position',
  ...INSET_SIDES,
  'translateX',
  'translateY',
  'rotate',
  'scale',
  'transform'
]);
/** Custom CSS that may paint text, or what is behind it, or change its size. */
const PAINT_CSS =
  /^(color|-webkit-text-fill-color|background(-[a-z-]+)?|opacity|filter|backdrop-filter|-webkit-backdrop-filter|mix-blend-mode|box-shadow|font(-size|-weight)?|display|visibility|content-visibility|position|inset|top|bottom|left|right|transform|translate|rotate|scale|margin(-[a-z-]+)?)$/;
/** The resting rules: what shows before any hover, focus or press. */
const RESTING = RESPONSIVE_SCOPES;

/** The most CSS pixels a size can be: a length, or the upper end of a clamp(); null for one this can't read. */
function maxPx(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  const clamp = /^clamp\((.*)\)$/s.exec(s);
  if (clamp) {
    const parts = clamp[1].split(',');
    return parts.length === 3 ? maxPx(parts[2]) : null;
  }
  const m = /^(\d+(?:\.\d+)?|\.\d+)(px|rem)$/.exec(s);
  return m ? Number(m[1]) * (m[2] === 'rem' ? 16 : 1) : null;
}

/** A colour style's value as one colour (a token followed, at its strength), or null when it can't be known. */
function colorReader(tokens: TokenDef[]) {
  const byId = new Map(tokens.map((t) => [t.id, t]));
  const memo = new Map<string, Rgba | null>();
  const token = (id: string): Rgba | null => {
    if (memo.has(id)) return memo.get(id)!;
    let out: Rgba | null = null;
    const seen = new Set<string>();
    for (let cur: string | null = id; cur && !seen.has(cur);) {
      seen.add(cur);
      const t = byId.get(cur);
      if (!t || t.group !== 'color') break;
      const next = linkOf(t.value, 'color');
      if (next) cur = next;
      else {
        out = typeof t.value === 'string' ? parseColor(t.value) : null;
        break;
      }
    }
    memo.set(id, out);
    return out;
  };
  return (v: StyleValue | undefined): Rgba | null => {
    if (typeof v === 'string') return parseColor(v);
    if (!v || typeof v !== 'object' || typeof (v as { token?: unknown }).token !== 'string') return null;
    const ref = v as { token: string; alpha?: number };
    const c = token(ref.token);
    if (!c) return null;
    // As generated CSS mixes it with transparent: the channels stay, the alpha scales (see colorAtStrength).
    return typeof ref.alpha === 'number' && ref.alpha < 1
      ? { ...c, a: c.a * (Math.round(Math.min(1, Math.max(0, ref.alpha)) * 10000) / 10000) }
      : c;
  };
}

/** `top` over a ground, as a ground: an opaque colour covers it; a see-through one is laid over both its ends. */
function over(top: Rgba, ground: Ground | null): Ground | null {
  if (top.a >= 1) return { lo: top, hi: top, exact: true };
  if (top.a <= 0) return ground;
  return ground ? { lo: compositeOver(top, ground.lo), hi: compositeOver(top, ground.hi), exact: ground.exact } : null;
}

/** Where over a picture the text reads worst: its light parts, its dark parts, or those close to the text's colour. */
type Worst = 'light' | 'dark' | 'close';

/** The lowest contrast `fg` can have over a ground, and where over a picture that is. */
function lowest(fg: Rgba, ground: Ground): { ratio: number; at: Worst } {
  const lo = contrastBetween(compositeOver(fg, ground.lo), ground.lo);
  if (ground.exact) return { ratio: lo, at: 'dark' };
  const hi = contrastBetween(compositeOver(fg, ground.hi), ground.hi);
  // Every colour between the ends is as light as some ground between them: text of that lightness (see-through or not,
  // since it then shows as nearly that ground) can't be told from it there.
  if (fg.a >= 1) {
    const l = relativeLuminance(fg);
    if (l >= relativeLuminance(ground.lo) && l <= relativeLuminance(ground.hi)) return { ratio: 1, at: 'close' };
    return hi < lo ? { ratio: hi, at: 'light' } : { ratio: lo, at: 'dark' };
  }
  // See-through text shows some of the ground in it: measured over the greys between the ends, each a ground the
  // picture can give, so the lowest found is one it can have.
  let worst = hi < lo ? { ratio: hi, at: 'light' as Worst } : { ratio: lo, at: 'dark' as Worst };
  for (let i = 1; i < 32; i++) {
    const t = i / 32;
    const g: Rgba = {
      r: ground.lo.r + (ground.hi.r - ground.lo.r) * t,
      g: ground.lo.g + (ground.hi.g - ground.lo.g) * t,
      b: ground.lo.b + (ground.hi.b - ground.lo.b) * t,
      a: 1
    };
    const ratio = contrastBetween(compositeOver(fg, g), g);
    if (ratio < worst.ratio) worst = { ratio, at: 'close' };
  }
  return worst;
}

/**
 * The text an overlay calls for when no strength of it makes `fg` readable over a picture (#4089): what the ground
 * tends to as the overlay covers more of the picture (`cover`, opaque) still has under `min` contrast with the text.
 * Light text over an overlay that darkens the picture, dark over one that lightens it. Undefined when a stronger
 * overlay would do.
 */
function overlayCalls(fg: Rgba, cover: Rgba, min: number): 'light' | 'dark' | undefined {
  if (contrastBetween(compositeOver(fg, cover), cover) >= min) return undefined;
  return contrastBetween(WHITE, cover) > contrastBetween(BLACK, cover) ? 'light' : 'dark';
}

const HEADING = /^h[1-6]$/;
/** The elements rich text renders its words in (shared/richtext.ts, the runtime's SoRichText). */
const RICH_TAGS = ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'strong', 'em', 'a'];
/** The most nodes one placement's check reads, its design's list items and slots included: past it, the rest is not read. */
const MAX_WORK = 20_000;
const TEXT_TAG_SET = new Set<string>(TEXT_TAGS);

/** One element of a managed design as its placement renders it (see `inside`). */
interface DesignView {
  /** The classes its markup carries, which a theme's rules may name, and those around it a shipped section's rules may. */
  classes: string[];
  /** Its own classes alone, when `classes` holds those around it too. */
  own?: string[];
  /** The classes of the elements around it inside a shipped section, which its stylesheet's rules may name. */
  around?: string[];
  /** A shipped section's own rules for the theme's ink for text (see Paint.surface). */
  surface?: PropertyRules;
  /** The tag it renders with; anything else (undefined) when that is not known. */
  tag: unknown;
  /** Its rules, weakest first: the design's own and its options', then the placement's changes. */
  layers: StyleLayer[];
  /** The token a site style property of the design paints in this placement. */
  follow: (prop: string) => string | undefined;
  /**
   * Where the layers the author chose start: those before it are a shipped section's own stylesheet (see
   * shared/section-paint.ts), whose colours alone are the theme's pairs' to check. All of them when undefined.
   */
  authored?: number;
}

/**
 * A text as it renders: a page's text node as it is, or a design's with its words and tag at the values its placement
 * gives them.
 */
interface TextView {
  text: unknown;
  rich: boolean;
  /** Its tag, or anything else (a binding left unresolved) when that is not known. */
  tag: unknown;
  name?: string;
}

const pageText = (n: GraphNode & { kind: 'text' }): TextView => ({ text: n.text, rich: !!n.rich, tag: n.tag, name: n.name });

/**
 * A shipped section's rule for a property and the theme's, as the browser weighs them: the section's scoped by Svelte,
 * which adds a class to its selector. The one that outweighs the other for certain decides; when neither does (as
 * strong, or one not known that may be stronger), the value is not known. Undefined when neither sets it.
 */
export function strongest(section: PropertyLookup, theme: PropertyLookup): string | null | undefined {
  const all = [section && { ...section, weight: section.weight + 1 }, theme].filter((r) => r !== undefined);
  if (!all.length) return undefined;
  const won = all.find((a) => all.every((b) => b === a || outweighs(a, b)));
  return !won || 'unknown' in won ? null : won.value;
}

/** Rules that could not be read: whatever they set is not known. */
const NOT_READ: PropertyRules = {
  valueFor: () => null,
  lookup: () => ({ unknown: true, important: true, weight: Infinity })
};

const sameRgba = (a: Rgba | null, b: Rgba | null) => !!a && !!b && a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a;

/** Each shipped section's own rules for the theme's ink for text, read from its stylesheet once. */
const sectionInk = new WeakMap<ComponentDefinition, PropertyRules>();
function sectionInkRules(def: ComponentDefinition): PropertyRules {
  let rules = sectionInk.get(def);
  if (!rules) {
    const source = (def as { source?: unknown }).source;
    const css = [...(typeof source === 'string' ? source : '').matchAll(/<style(?=[\s/>])[^>]*>([\s\S]*?)<\/style\s*>/gi)]
      .map((m) => m[1])
      .join('\n');
    try {
      rules = themePropertyRules(css, '--so-surface-ink');
    } catch {
      rules = NOT_READ;
    }
    sectionInk.set(def, rules);
  }
  return rules;
}

/** The tags whose site default colour reaches them (#5386, generator/element-defaults.ts). */
const INK_TAGS: ReadonlySet<string> = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p']);

/**
 * The theme's ink for text a rule's value for `--so-surface-ink` gives (see Paint.surface): none for one that puts it
 * back, the colour of the site style it names, the ink around for one that keeps it; null when it can't be known.
 */
function surfaceInk(
  value: string | null,
  tokens: readonly TokenDef[],
  read: ReturnType<typeof colorReader>,
  around: Rgba | null | undefined
): Rgba | null | undefined {
  if (value === null) return null;
  const v = value.replace(/!\s*important$/i, '').trim();
  // The property inherits: only `initial` puts it back.
  if (/^initial$/i.test(v)) return undefined;
  if (/^(inherit|unset|revert)$/i.test(v)) return around;
  const name = /^var\(\s*(--[\w-]+)\s*\)$/.exec(v)?.[1];
  const token = name ? tokens.find((t) => t.group === 'color' && tokenVar(t.id) === name) : undefined;
  return token ? read({ token: token.id }) : null;
}

/**
 * The headings rich text holds, by tag, and whether anything else in it shows words (a paragraph, a list, a caption),
 * which show in its own colour; null when it can't be read.
 */
function richBlocks(n: TextView): { heads: Set<string>; body: boolean } | null {
  try {
    const heads = new Set<string>();
    let body = false;
    for (const b of toRichText(n.text) as RichBlock[]) {
      // The words it shows: a picture's caption alone, never its description.
      const shows = isImageBlock(b) ? !!b.caption?.trim() : richTextToPlain([b]).trim() !== '';
      if (!shows) continue;
      if (/^h[1-6]$/.test(b.type)) heads.add(b.type);
      else body = true;
    }
    return { heads, body };
  } catch {
    return null;
  }
}

/** Whether rich text holds a heading, which its own style sizes. */
function richHeading(n: TextView): boolean {
  if (!n.rich) return false;
  try {
    return toRichText(n.text).some((b) => /^h[1-6]$/.test(String((b as { type?: unknown }).type)));
  } catch {
    return true;
  }
}

/**
 * Whether text may be large enough to need only 3:1. Rich text holding a heading is held to one measure: large only
 * while every part of it that shows words may be. Its headings may be unless `headsLarge` says one is sized small (by its
 * tag's site text style), whatever size is set around them, which their own rule sizes. Its paragraphs may be, as before,
 * unless `body` says the site's text style for paragraphs sizes them: then they are read at that size.
 */
function mayBeLarge(n: TextView, p0: Paint, headsLarge = true, body = false): boolean {
  if (richHeading(n) && (!headsLarge || !body || !p0.sized)) return headsLarge;
  // Bold words in rich text are bold, whatever weight is set around them.
  const p = n.rich && JSON.stringify(n.text ?? null).includes('"strong":true') ? { ...p0, weight: null } : p0;
  const heading = typeof n.tag !== 'string' || HEADING.test(n.tag);
  // The theme's own size, made bold by a rule this can't read, may be large enough (a 20px body text).
  if (p.px === undefined) return heading || p.weight === null;
  if (p.px === null) return true;
  return p.px >= 24 || (p.px >= 18.66 && (p.weight === undefined ? heading : p.weight === null || p.weight >= 700));
}

/** Whether a text shows any text. */
function showsText(n: TextView): boolean {
  // Bound text may be empty.
  if (isBinding(n.text)) return false;
  if (n.rich) {
    try {
      return richTextToPlain(toRichText(n.text)).trim() !== '';
    } catch {
      return false;
    }
  }
  return typeof n.text === 'string' && n.text.trim() !== '';
}

/** A few words of what a text says, to name it by; `kind` names it when it says nothing that can be quoted. */
function quote(n: TextView, kind: () => string): string {
  if (n.name) return `“${n.name}”`;
  let text = '';
  try {
    text = isBinding(n.text) ? '' : n.rich ? richTextToPlain(toRichText(n.text)) : typeof n.text === 'string' ? n.text : '';
  } catch {
    /* named by its kind */
  }
  const words = text.replace(/\s+/g, ' ').trim();
  if (!words) return `the ${kind().toLowerCase()}`;
  return `the text “${words.length > 40 ? `${words.slice(0, 40).trimEnd()}…` : words}”`;
}

const SIZE_WORDS: Record<Size, string> = { phone: 'phones', tablet: 'tablets', desktop: 'desktops', wide: 'wide screens' };
const andList = (words: string[]) =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
const sizesText = (sizes: Size[]) => (sizes.length === SIZES.length ? '' : `on ${andList(sizes.map((s) => SIZE_WORDS[s]))}`);

/**
 * Where a finding holds, as a lead for its message ("On phones in the dark palette, "), or nothing where it holds at
 * every size in every palette read.
 */
function whereText(keys: Key[], schemes: PaletteScheme[]): string {
  const sizesIn = (scheme: PaletteScheme) => SIZES.filter((s) => keys.includes(`${s}|${scheme}`));
  const per = schemes.map((scheme) => ({ scheme, sizes: sizesIn(scheme) })).filter((x) => x.sizes.length);
  const same = per.length === schemes.length && per.every((x) => x.sizes.join() === per[0].sizes.join());
  const parts = same
    ? [sizesText(per[0].sizes)]
    : per.map((x) => [sizesText(x.sizes), `in the ${x.scheme} palette`].filter(Boolean).join(' '));
  const text = parts.filter(Boolean).join(', and ');
  return text ? `${text[0].toUpperCase()}${text.slice(1)}, ` : '';
}

/** Filter functions at the amount that leaves every colour and pixel as it was. */
const NEUTRAL_FILTERS =
  /(?:brightness|contrast|saturate)\(1\)|(?:grayscale|sepia)\(0\)|hue-rotate\((?:0|-?360)deg\)|blur\(0(?:\.0+)?(?:px|r?em)?\)/g;

/**
 * Whether a theme's stylesheet paints the page as contrast.ts assumes: its `body` rule sets the page background and the
 * text colour from the site's Background and Primary text styles.
 */
export function bodyPaints(css: string): boolean {
  // Read in one pass (rulesOf), so no stylesheet a theme can ship slows validation down.
  const all = rulesOf(css);
  const rules = all.filter((r) => /\bbody\b/i.test(r.selector));
  // One rule, for the body alone, outside any at-rule: another (in a media query, say) may paint it otherwise. A rule
  // nested in it closes just before it, and may too; so may a quoted value, which this reading does not take apart.
  if (rules.length !== 1 || rules[0].depth !== 0 || rules[0].selector.trim().toLowerCase() !== 'body') return false;
  const at = all.indexOf(rules[0]);
  if ((at > 0 && all[at - 1].depth > 0) || /["']/.test(rules[0].body)) return false;
  let background: string | undefined;
  let color: string | undefined;
  for (const d of rules[0].body.split(';')) {
    const colon = d.indexOf(':');
    if (colon < 0) continue;
    const prop = d.slice(0, colon).trim().toLowerCase();
    const value = d.slice(colon + 1).replace(/\s+/g, '');
    if (prop !== 'background' && prop !== 'background-color' && prop !== 'color') continue;
    // An important declaration wins wherever it is written: not read.
    if (/!important/i.test(value)) return false;
    if (prop === 'color') color = value;
    else background = value;
  }
  return background === `var(${tokenVar('color.background')})` && color === `var(${tokenVar('color.text')})`;
}

/** What text over an overlay calls for: a stronger overlay, or light or dark text (overlayCalls). */
type Calls = 'stronger' | 'light' | 'dark';

interface Finding {
  code: 'TEXT_CONTRAST_LOW' | 'TEXT_CONTRAST_UNVERIFIED';
  /** The node it is reported on: the text, or the page's placement whose design shows it. */
  nodeId: string;
  /** What kind of finding it is, for telling them apart. */
  kind: string;
  /** Where it is, for telling it apart (Diagnostic.site): the text's node, or the placement's, its design's node and the list items it is in. */
  site: string;
  /** The text as it renders, to name it by. */
  view: TextView;
  /** What the text is called when it says nothing that can be quoted. */
  kindName: () => string;
  /** The placement whose design shows the text, and the property each place's colours came from. */
  placement?: { label: string; def: ComponentDefinition; props: Array<{ fg?: string; bg?: string }> };
  keys: Key[];
  /** The lowest contrast found, where over a picture it was, and the highest minimum any of its places needs. */
  worst?: { ratio: number; min: number; at: Worst; calls?: Calls };
  /** Over an overlay, what each place calls for: a stronger overlay, or text of the other lightness (overlayCalls). */
  calls?: Set<Calls>;
  /** The highest contrast found where it holds, to say when the lowest is only one of several. */
  best?: number;
}

/** The rules a stylesheet may set text's size and weight by (see FontRules): the theme's and the site's own together. */
type Fonts = { theme: FontRules; site: FontRules };

/** What every tree's check reads of the site: its stylesheets, palettes, and whether the page starts as contrast.ts assumes. */
interface Context {
  theme: ThemeLayoutRules;
  /** What the author's own stylesheet may paint. */
  sitePaint: ThemeLayoutRules;
  fonts: Fonts;
  schemes: PaletteScheme[];
  palettes: Array<{ scheme: PaletteScheme; tokens: TokenDef[]; read: ReturnType<typeof colorReader> }>;
  /** In each palette, the colour the site's element defaults give a heading or paragraph tag (#5386). */
  inks: Map<PaletteScheme, Map<string, Rgba | null>>;
  /** The size and weight of the text style the site's element defaults give a heading or paragraph tag (#5386). */
  typeOf: Map<string, NonNullable<ReturnType<typeof textMetrics>>>;
  /** Which elements the theme's rules give their own ink for text, and which put it back (see Paint.surface). */
  surfaceRules: PropertyRules;
  /** How a page's content starts, and the shared header's and footer's (outside the main landmark). */
  page: Start;
  shell: Start;
}

/** How a tree starts: on the theme's colours (see bodyPaints), and whether the author's stylesheet sizes or weighs its text. */
interface Start {
  body: boolean;
  sizes: boolean;
  weighs: boolean;
}

/** A stylesheet with its comments taken out and its strings emptied, so neither can hide or fake a rule. */
function cssPlain(css: string): string {
  let out = '';
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end < 0 ? css.length : end + 1;
      out += ' ';
    } else if (ch === '"' || ch === "'") {
      let k = i + 1;
      while (k < css.length && css[k] !== ch && css[k] !== '\n') k += css[k] === '\\' ? 2 : 1;
      out += ch + ch;
      i = k;
    } else out += ch;
  }
  return out;
}

/** A selector list split at its own commas, not those inside `:is()` and the like. */
function selectorsOf(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < list.length; i++) {
    const ch = list[i];
    if (ch === '(' || ch === '[') depth++;
    else if ((ch === ')' || ch === ']') && depth > 0) depth--;
    else if (ch === ',' && depth === 0) {
      out.push(list.slice(from, i));
      from = i + 1;
    }
  }
  out.push(list.slice(from));
  return out.map((x) => x.trim()).filter(Boolean);
}

/** What the author's stylesheet sets on the page as a whole: on the document (and so the shared header and footer), or on the main landmark around a page's content. */
interface PageRules {
  /** A colour or background. */
  paints: boolean;
  /** A font size, or a weight: what text inherits. */
  sizes: boolean;
  weighs: boolean;
}

/**
 * What a stylesheet (cssPlain) sets on the document and on the main landmark: rules whose subject is the document, the
 * body, `:root` or every element, or the main landmark, read anywhere in their block (a media query nested in it too).
 */
function pageRules(css: string): { doc: PageRules; main: PageRules } {
  const doc: PageRules = { paints: false, sizes: false, weighs: false };
  const main: PageRules = { paints: false, sizes: false, weighs: false };
  const open: Array<{ selector: string; start: number }> = [];
  let from = 0;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === '{') {
      open.push({ selector: css.slice(from, i).trim(), start: i + 1 });
      from = i + 1;
    } else if (ch === '}') {
      const block = open.pop();
      from = i + 1;
      if (!block || block.selector.startsWith('@')) continue;
      const body = css.slice(block.start, i);
      const set = (prop: string) => new RegExp(`(^|[;{\\s])(${prop})\\s*:`, 'i').test(body);
      for (const one of selectorsOf(block.selector)) {
        // The subject: what comes after the last combinator outside brackets.
        let depth = 0;
        let cut = 0;
        for (let k = 0; k < one.length; k++) {
          const c = one[k];
          if (c === '(' || c === '[') depth++;
          else if ((c === ')' || c === ']') && depth > 0) depth--;
          else if (depth === 0 && /[\s>+~]/.test(c)) cut = k + 1;
        }
        const subject = one.slice(cut);
        const hit = [
          [doc, /(^|[^\w-])(html|body)(?![\w-])|:root|^\*/i],
          [main, /(^|[^\w-])main(?![\w-])|#main(?![\w-])/i]
        ] as const;
        for (const [into, re] of hit) {
          if (!re.test(subject)) continue;
          into.paints ||= set('color|background(-color|-image)?');
          into.sizes ||= set('font|font-size|zoom');
          into.weighs ||= set('font|font-weight');
        }
      }
    } else if (ch === ';') from = i + 1;
  }
  return { doc, main };
}

/**
 * Text an element's colours make hard to read, in every page and the shared header and footer. A session's validation
 * keeps what it worked out while what that read is the same (#4292): the stylesheets and palettes while the theme, the
 * author's stylesheet and the site styles are, and each tree's findings while the tree, its name, those, the components
 * and the library are, unless the tree places a managed design, whose placement may read any other document (its
 * connected lists, feeds and conditions).
 */
export function elementContrastDiagnostics(state: ProjectState, keep?: Keeper): Diagnostic[] {
  const shared = (): Context | null => {
    const css = siteTheme(state).baseCss ?? '';
    // The author's own stylesheet, as the site ships it, loaded after every other (SiteDoc.globalCss).
    const site = siteGlobalCss(state.site);
    // One that sets a site style's variable paints every colour that follows it otherwise than the palette says: nothing
    // is measured.
    const plain = cssPlain(site);
    if (/--so-[\w-]*\s*:/.test(plain)) return null;
    let theme: ThemeLayoutRules;
    let sitePaint: ThemeLayoutRules;
    let fonts: Fonts;
    let surfaceRules: PropertyRules;
    try {
      surfaceRules = themePropertyRules(css, '--so-surface-ink');
      theme = themePaintRules(css);
      sitePaint = themePaintRules(site);
      fonts = { theme: themeFontRules(css), site: themeFontRules(site) };
    } catch {
      surfaceRules = NOT_READ;
      theme = sitePaint = { page: true, reaches: () => true };
      fonts = {
        theme: { size: theme, weight: theme, anySize: theme, anyWeight: theme },
        site: { size: theme, weight: theme, anySize: theme, anyWeight: theme }
      };
    }
    const schemes: PaletteScheme[] = hasDarkPalette(state.tokens) ? ['light', 'dark'] : ['light'];
    const palettes = schemes.map((scheme) => {
      const tokens = effectiveTokens(state, scheme);
      return { scheme, tokens, read: colorReader(tokens) };
    });
    // The page starts as the theme paints it, unless the author's stylesheet paints the page (or every element) too.
    // The page starts as the theme paints it, unless the author's stylesheet paints the document (or, for a page's
    // content, the main landmark around it) too; and at the theme's own size, unless it sizes them.
    const { doc, main } = pageRules(plain);
    const themed = bodyPaints(css);
    const either = (a: PageRules, b: PageRules): PageRules => ({
      paints: a.paints || b.paints,
      sizes: a.sizes || b.sizes,
      weighs: a.weighs || b.weighs
    });
    const starts = (rules: PageRules) => ({ body: themed && !rules.paints, sizes: rules.sizes, weighs: rules.weighs });
    const inks = new Map(
      palettes.map(({ scheme, tokens, read }) => {
        const d = elementDefaults(state.tokens, tokens);
        const own = new Map<string, Rgba | null>();
        for (const tag of INK_TAGS) {
          const id = (d as Partial<Record<string, { color?: { token: string } }>>)[tag]?.color?.token;
          if (id) own.set(tag, read({ token: id }));
        }
        return [scheme, own] as const;
      })
    );
    const typeOf = new Map<string, NonNullable<ReturnType<typeof textMetrics>>>();
    const light = effectiveTokens(state);
    for (const tag of INK_TAGS) {
      const id = elementTextStyle(state.tokens, light, tag);
      const m = id ? textMetrics(light, id) : null;
      if (m) typeOf.set(tag, m);
    }
    return { theme, sitePaint, fonts, schemes, palettes, inks, typeOf, surfaceRules, page: starts(either(doc, main)), shell: starts(doc) };
  };
  const out: Diagnostic[] = [];
  try {
    // The release the theme's stylesheet and palette come from too (#5351): a project that takes a newer one reads its own.
    const styles = [state.site.themeId, siteTheme(state), state.site.globalCss, state.tokens];
    const context = keep ? keep.sharedReading('elementContrast', styles, shared) : shared();
    if (!context) return out;
    const reads = [...styles, state.components, state.assets];
    // The shared header and footer, while a page or a collection's pages show them.
    const pages = state.site.pageOrder.filter((id) => Object.hasOwn(state.pages, id)).map((id) => state.pages[id]);
    const shown = (part: 'header' | 'footer') => Object.keys(state.collections ?? {}).length > 0 || pages.some((p) => showsPart(p, part));
    const trees: Array<{ owner: OwnerRef; tree: NodeTree; label: string }> = [];
    if (shown('header')) trees.push({ owner: { kind: 'shell', id: 'header' }, tree: state.site.shell.header, label: 'Header' });
    if (shown('footer')) trees.push({ owner: { kind: 'shell', id: 'footer' }, tree: state.site.shell.footer, label: 'Footer' });
    for (const id of state.site.pageOrder)
      if (Object.hasOwn(state.pages, id)) trees.push({ owner: { kind: 'page', id }, tree: state.pages[id], label: state.pages[id].title });
    for (const t of trees) {
      const run = (): TreeContrast => {
        try {
          return treeContrast(state, t.owner, t.tree, t.label, context);
        } catch {
          /* a document damaged by hand: the structural checks say what is wrong with it */
          return { found: [], local: false };
        }
      };
      const { found } = keep ? keep.treeReading(t, 'elementContrast', reads, run, (r) => r.local) : run();
      for (const d of found) out.push(d);
    }
  } catch {
    /* a project damaged by hand (its page order, say): the structural checks say what is wrong with it */
  }
  return out;
}

/**
 * One tree's findings, and whether they read nothing of the state but the tree, the stylesheets and palettes, the
 * components and the library: false once a managed design placed in it is read as its placement renders it.
 */
interface TreeContrast {
  found: Diagnostic[];
  local: boolean;
}

function treeContrast(
  state: ProjectState,
  owner: OwnerRef,
  tree: NodeTree,
  label: string,
  { theme, sitePaint, fonts, schemes, palettes, inks, typeOf, surfaceRules, page: pageStart, shell: shellStart }: Context
): TreeContrast {
  if (!tree || typeof tree !== 'object' || !tree.nodes || !Array.isArray(tree.rootIds)) return { found: [], local: true };
  let local = true;
  const found = new Map<string, Finding>();
  const record = (f: Omit<Finding, 'keys' | 'worst' | 'best'>, key: Key, worst?: Finding['worst'], p?: Paint) => {
    const id = `${f.code}|${f.site}`;
    const kept =
      found.get(id) ?? found.set(id, { ...f, ...(f.placement ? { placement: { ...f.placement, props: [] } } : {}), keys: [] }).get(id)!;
    kept.keys.push(key);
    kept.placement?.props.push({ fg: p?.fgProp, bg: p?.bgProp });
    if (worst && (!kept.worst || worst.ratio < kept.worst.ratio)) kept.worst = { ...worst, min: Math.max(worst.min, kept.worst?.min ?? 0) };
    else if (worst && kept.worst) kept.worst.min = Math.max(kept.worst.min, worst.min);
    if (worst && (kept.best === undefined || worst.ratio > kept.best)) kept.best = worst.ratio;
    if (worst?.calls) (kept.calls ??= new Set()).add(worst.calls);
  };

  /**
   * The page as it starts: the theme's text colour on its page background, when its stylesheet paints the page with
   * them (as contrast.ts reads its pairs on that background); otherwise nothing is known.
   */
  const start: Paints = new Map();
  const { body, sizes, weighs } = owner.kind === 'shell' ? shellStart : pageStart;
  for (const { scheme, read } of palettes) {
    const fg = body ? read({ token: 'color.text' }) : null;
    const page = body ? read({ token: 'color.background' }) : null;
    for (const size of SIZES)
      start.set(`${size}|${scheme}`, {
        off: false,
        fg,
        ground: page && page.a >= 1 ? over(page, null) : null,
        picture: null,
        chosen: false,
        px: sizes ? null : undefined,
        weight: weighs ? null : undefined
      });
  }
  /**
   * Inside a placed component: nothing is known of what paints it but where it is hidden. Text placed in it keeps the
   * size it would have, since a component's stylesheet sizes its own text, not what is placed in its slots.
   */
  /** Nodes read so far, bounded so no tree (lists inside lists, content shown in each of many items) slows validation. */
  let work = 0;
  /** How many placements deep the walk is, counting those placed in a placement's slots. */
  let depth = 0;
  const unknown = (p: Paint): Paint => ({
    ...p,
    fg: null,
    // Its own stylesheet may give its text the theme's ink, or put it back.
    surface: null,
    ground: null,
    picture: null,
    chosen: false,
    fgProp: undefined,
    bgProp: undefined
  });

  /**
   * The paints inside an element, from the ones around it; null when nothing inside can be read. A page's element is
   * read from its own styles; a design's from `design`: the classes and tag it renders with, its layers of rules, and
   * what each site style property it follows paints in its placement.
   */
  const inside = (n: GraphNode & { kind: 'element' | 'text' }, around: Paints, design?: DesignView): Paints | null => {
    const tag = design ? design.tag : n.tag;
    // A card renders as the runtime's link while its destination resolves; one with an action, inside one.
    const acts = n.kind === 'element' && n.action !== undefined && n.action !== null;
    const linked = acts || (n.kind === 'element' && n.link !== undefined && n.link !== null);
    const renders = typeof tag === 'string' ? [tag, ...(linked ? ['a'] : [])] : undefined;
    const runtime = acts ? ['so-card-link', 'so-action', 'so-action--image'] : linked ? ['so-card-link'] : [];
    const classes = [...(design ? design.classes : [pageNodeClass(n.id), ...detachedClasses(n)]), ...runtime];
    // Rich text renders in the runtime's wrapper, whose class comes before the node's: the theme's rules on it style what
    // is inside (its links), the author's may paint or size the text.
    const rich = n.kind === 'text' && !!n.rich;
    const siteClasses = rich ? ['so-rich', ...classes] : classes;
    // Its paragraphs, headings and lists are elements of their own, which the author's rules by tag may paint or size.
    const siteTags = rich && renders ? [...renders, ...RICH_TAGS] : renders;
    if (theme.reaches(classes, renders) || sitePaint.reaches(siteClasses, siteTags)) return null;
    // Rules that may make its text larger or bolder than its own styles say: how large it is, is not known. A plain rule
    // by tag does so only where its own styles set none.
    // The theme's plain rules by tag are its own sizes; the author's may make text larger than its own styles say.
    const fontReach = {
      size: fonts.theme.size.reaches(classes, renders) || fonts.site.size.reaches(siteClasses, siteTags),
      weight: fonts.theme.weight.reaches(classes, renders) || fonts.site.weight.reaches(siteClasses, siteTags),
      anySize: fonts.site.anySize.reaches(siteClasses, siteTags),
      anyWeight: fonts.site.anyWeight.reaches(siteClasses, siteTags)
    };
    // The style presets it links (#5388) come first, as the stylesheet writes them: its own rules win over them.
    const layers: StyleLayer[] = design
      ? design.layers
      : [
          ...linkedPresets(state.tokens, n).map(({ preset }) => ({ styles: { base: presetRules(preset) }, strength: 1 })),
          { styles: n.styles, strength: 1 }
        ];
    /** The sizes custom CSS may paint at: nothing inside can be read there. */
    const custom = new Set<Size>();
    for (const layer of layers) {
      const styles = layer.styles && typeof layer.styles === 'object' ? layer.styles : {};
      for (const [scope, props] of Object.entries(styles)) {
        const parsed = parseStyleScopeKey(scope);
        if (!parsed || parsed.state || !props || typeof props !== 'object') continue;
        const resting = (RESTING as readonly string[]).includes(parsed.scope);
        // A container's width this can't know decides it.
        if (!resting && Object.keys(props).some((p) => READ_PROPS.has(p))) return null;
        const css = (props as StyleProps).customCss;
        if (
          typeof css === 'string' &&
          parseCustomCss(css).decls.some((d) => PAINT_CSS.test(d.slice(0, d.indexOf(':')).trim().toLowerCase()))
        )
          for (const size of parsed.scope === 'base' || !resting ? SIZES : SIZES.filter((z) => scopeAppliesAt(parsed.scope as Size, z)))
            custom.add(size);
      }
    }
    const won = cascadeStyles(layers);
    // The theme's ink for text this element gives or puts back, and the tag whose site default colours it (#5386): rich
    // text's wrapper takes the paragraphs' (generator/element-defaults.ts). A linked one renders as the runtime's link
    // while its destination resolves, which takes the colour around it, and as itself otherwise: which it shows is not
    // known, unless the author's colour is handed down. An action wraps an element and leaves its tag.
    const ownClasses = design ? (design.own ?? design.classes) : classes;
    // A shipped section's rules and the theme's, as the browser weighs them. The theme's may name elements around it
    // outside the section too, which are not known here.
    const surfaceRule = strongest(design?.surface?.lookup(ownClasses, design.around), surfaceRules.lookup(ownClasses));
    const inkTag = rich ? 'p' : typeof tag === 'string' && INK_TAGS.has(tag) ? tag : undefined;
    const inkUnknown = linked && !acts;
    // The text style the site gives its tag, where nothing of its own sets one (rich text's paragraphs', which the site's
    // rule gives the rich text itself): a shipped section's stylesheet sizes its text by rules this doesn't read.
    const typed = !inkUnknown && design?.authored === undefined && inkTag !== undefined ? typeOf.get(inkTag) : undefined;
    /** What the author's layers set at each size, where a shipped section's own rules come before them. */
    const mine = design?.authored ? cascadeStyles(layers.slice(design.authored)) : undefined;
    const picked = (size: Size, prop: string) => !mine || (mine[size] ?? {})[prop] !== undefined;
    const out: Paints = new Map();
    for (const { scheme, tokens, read } of palettes)
      for (const size of SIZES) {
        const key: Key = `${size}|${scheme}`;
        const p = around.get(key)!;
        // A rule following a site style property paints the token its placement chose for it.
        const followed: Record<string, string> = {};
        const at: StyleProps = { ...(won[size] ?? {}) };
        for (const [prop, v] of Object.entries(at)) {
          if (!isStylePropRef(v)) continue;
          const token = design?.follow(v.$prop);
          if (token) {
            at[prop] = { token };
            followed[prop] = v.$prop;
          } else delete at[prop];
        }
        if (p.off || at.hidden === true) {
          out.set(key, { ...p, off: true });
          continue;
        }
        const next: Paint = { ...p };
        if (surfaceRule !== undefined) next.surface = surfaceInk(surfaceRule, tokens, read, p.surface);
        const opacity = at.opacity;
        // Faded, the text and what is behind it blend with whatever is beneath: nothing inside can be read.
        if (custom.has(size) || (opacity !== undefined && !(Number(opacity) >= 1))) next.off = true;
        const blur = at.backdropBlur;
        if (blur !== undefined && blur !== 'none' && Number.parseFloat(String(blur)) !== 0) next.off = true;
        // Filtered or blended, it shows other colours than the ones set.
        const [filter] = at.filter === undefined ? [] : styleToCss('filter', at.filter);
        // A layer set to change nothing (brightness at 100%) leaves them as set.
        const changes = filter?.replace(NEUTRAL_FILTERS, '').replace(/ /g, '');
        if (
          (changes && !/^filter:(none)?$/.test(changes)) ||
          (at.mixBlendMode !== undefined && String(at.mixBlendMode).trim() !== 'normal')
        )
          next.off = true;
        // Placed or moved away from where it sits, it may be over anything.
        const position = at.position === undefined ? undefined : String(at.position).trim();
        const offset =
          position !== undefined &&
          position !== 'static' &&
          INSET_SIDES.some((side) => at[side] !== undefined && String(at[side]).trim() !== 'auto');
        if (
          position === 'absolute' ||
          position === 'fixed' ||
          offset ||
          ['translateX', 'translateY', 'rotate', 'scale'].some((t) => at[t] !== undefined) ||
          // A stack moves it unless nothing in it shows (every layer hidden, or none).
          (at.transform !== undefined && styleToCss('transform', at.transform)[0] !== 'transform: none')
        )
          [next.ground, next.picture] = [null, null];
        /** A shipped section's own rule paints an opaque background here, covering what the author chose around it. */
        let coveredOwn = false;
        if (at.background !== undefined) {
          if (picked(size, 'background')) next.chosen = true;
          next.bgProp = followed.background;
          const bg = typeof at.background === 'string' && isGradient(at.background) ? null : read(at.background);
          coveredOwn = !!mine && !picked(size, 'background') && !!bg && bg.a >= 1;
          // A colour over a bare picture covers it, or lets it show through: either way it is measured as it is. Over a
          // gradient overlay, only one that covers it can be.
          const under = next.ground;
          next.ground = !bg ? null : next.picture === 'gradient' && bg.a < 1 ? null : over(bg, next.picture === 'bare' ? ANY : next.ground);
          if (!bg || bg.a >= 1 || (bg.a > 0 && next.picture === 'bare')) next.picture = null;
          // A see-through colour laid over the overlay is part of what a stronger overlay leaves to read on.
          if (bg && next.ground && p.overlay && p.overlay.ground === under && next.ground !== under)
            next.overlay = { cover: compositeOver(bg, p.overlay.cover), ground: next.ground };
        }
        const image = at.backgroundImage;
        // One the site can't paint writes nothing, so a picture set elsewhere for this size may still show.
        if (image !== undefined) next.bgProp = undefined;
        if (image !== undefined && isBackgroundImageValue(image) && !imageLayers(image).length) {
          // Colours and gradients alone, or none (which turns off this element's layers and leaves what is beneath):
          // laid over what is beneath from the bottom layer up, as a background colour is. A gradient, or a layer cut
          // to less than the whole box, could be any colour where the text sits, until an opaque colour above covers it.
          if (picked(size, 'backgroundImage')) next.chosen = true;
          for (const layer of [...image.layers].reverse()) {
            const boxed = (layer.origin ?? DEFAULT_ORIGIN) !== DEFAULT_ORIGIN || (layer.clip ?? DEFAULT_CLIP) !== DEFAULT_CLIP;
            const solid = layer.type === 'color' && !boxed ? scrimColor(layer.color, tokens) : null;
            // As a gradient background does, it hides what is beneath without being a colour to measure against.
            if (!solid) {
              [next.ground, next.picture] = [null, null];
              continue;
            }
            next.ground = next.picture === 'gradient' && solid.a < 1 ? null : over(solid, next.picture === 'bare' ? ANY : next.ground);
            if (solid.a >= 1 || (solid.a > 0 && next.picture === 'bare')) next.picture = null;
          }
        } else if (image !== undefined && !paintsPicture(image, state.assets.assets)) [next.ground, next.picture] = [null, null];
        else if (image !== undefined) {
          if (picked(size, 'backgroundImage')) next.chosen = true;
          // The top layer is what the text reads against first: a picture bare, or a colour or gradient over it.
          const scrim = isBackgroundImageValue(image) ? topOverlay(image) : null;
          const solid = scrim && !isGradient(scrim) ? scrimColor(scrim, tokens) : null;
          if (scrim === '') [next.ground, next.picture] = [null, 'bare'];
          else if (!solid) [next.ground, next.picture] = [null, 'gradient'];
          else {
            // The picture may be any colour where the text sits: an overlay over it is between its own colour over
            // black and over white.
            next.ground = over(solid, ANY);
            next.picture = null;
            if (next.ground && solid.a > 0) next.overlay = { cover: { ...solid, a: 1 }, ground: next.ground };
          }
        }
        // Cut to its letters, the background paints the text itself over what is around it: neither is known here.
        if (at.backgroundClip !== undefined && String(at.backgroundClip).trim() === 'text') [next.ground, next.picture] = [null, null];
        // An inset shadow paints over the background, beneath the text.
        const shadow = at.shadow;
        const shadowCss =
          typeof shadow === 'string' ? shadow : linkOf(shadow, 'shadow') ? followedText(tokens, linkOf(shadow, 'shadow')!) : '';
        if (/\binset\b/i.test(shadowCss) || (shadow !== undefined && typeof shadow !== 'string' && !shadowCss))
          [next.ground, next.picture] = [null, null];
        if (at.color !== undefined) {
          if (picked(size, 'color')) next.chosen = next.handed = true;
          next.fg = read(at.color);
          next.fgProp = followed.color;
        } else if (inkTag) {
          // A heading or paragraph with no colour of its own takes the site's default for its tag, and hands it to what is
          // inside, unless the author's colour around is handed down or the theme draws its text in its own ink there.
          const ink = inks.get(scheme)?.get(inkTag);
          if (ink !== undefined && !next.handed) {
            const shown = next.surface === undefined ? ink : next.surface;
            // Linked, it shows that colour or the one around it: known only where they are the same.
            next.fg = !inkUnknown || sameRgba(shown, p.fg) ? shown : null;
            next.fgProp = undefined;
          }
        }
        next.sized = false;
        if (at.textStyle !== undefined && (at.fontSize !== undefined || at.fontWeight !== undefined)) {
          // Which of them wins depends on where each is set: the size and weight are not known.
          next.px = null;
          next.weight = null;
        } else if (at.textStyle !== undefined) {
          const raw = at.textStyle;
          const id =
            linkOf(raw, 'text') ?? (typeof raw === 'string' && tokens.some((t) => t.id === raw && t.group === 'text') ? raw : null);
          const m = id ? textMetrics(tokens, id) : null;
          next.px = m ? maxPx(m.size) : null;
          next.weight = m ? m.weight : undefined;
        } else {
          if (at.fontSize !== undefined) next.px = maxPx(at.fontSize);
          else if (typed) [next.px, next.sized] = [maxPx(typed.size), true];
          if (at.fontWeight !== undefined) {
            const w = Number(at.fontWeight);
            next.weight = Number.isFinite(w) ? w : 700;
          } else if (typed) next.weight = typed.weight;
        }
        // Repainted by its own rules alone, text colour and background both (a section's panel), its text shows nothing
        // the author chose around it: the theme's own colours are its pairs' to check.
        if (coveredOwn && at.color !== undefined && !picked(size, 'color') && !picked(size, 'backgroundImage')) next.chosen = false;
        if (fontReach.size || (fontReach.anySize && at.fontSize === undefined && at.textStyle === undefined)) next.px = null;
        if (fontReach.weight || (fontReach.anyWeight && at.fontWeight === undefined && at.textStyle === undefined)) next.weight = null;
        out.set(key, next);
      }
    return out;
  };

  /**
   * Measure a text where it renders. `at` is where it is reported: the text itself, or the page's placement whose design
   * shows it, with that design's node and the list items it is shown for.
   */
  const check = (
    n: GraphNode & { kind: 'text' },
    view: TextView,
    paints: Paints,
    at?: { inst: InstanceNode; def: ComponentDefinition; label: string; items: string[] }
  ) => {
    if (!showsText(view)) return;
    const kindName = () => displayName(state, n);
    const placed = at ? { label: at.label, def: at.def, props: [] } : undefined;
    const base = { nodeId: at ? at.inst.id : n.id, view, kindName, ...(placed ? { placement: placed } : {}) };
    const site = (kind: string) => JSON.stringify(at ? [at.inst.id, n.id, ...(at.items.length ? [at.items] : []), kind] : [n.id, kind]);
    const blocks = view.rich ? richBlocks(view) : null;
    /**
     * Whether a heading of rich text may be large: at the size of its tag's site text style where it has one (the site's
     * rule sizes rich text's headings, #5386), else as the theme's rule for it sizes it, which may be large.
     */
    const largeHead = (h: string): boolean => {
      const m = typeOf.get(h);
      const px = m ? maxPx(m.size) : null;
      return !m || px === null || px >= 24 || (px >= 18.66 && m.weight >= 700);
    };
    // Rich text holding headings is held to large text's measure only while every one of them may be large, and its
    // paragraphs too (mayBeLarge).
    const headsLarge = !blocks || [...blocks.heads].every(largeHead);
    /** Rich text's colours: its paragraphs' (the wrapper's), and each heading's, its tag's site default where it has one. */
    const richColours = (b: NonNullable<typeof blocks>, p: Paint, scheme: PaletteScheme): Array<Rgba | null> => [
      ...(b.body ? [p.fg] : []),
      ...[...b.heads].map((h) => {
        const ink = inks.get(scheme)?.get(h);
        return ink === undefined || p.handed ? p.fg : p.surface === undefined ? ink : p.surface;
      })
    ];
    for (const [key, p] of paints) {
      if (p.off || !p.chosen) continue;
      if (p.picture) {
        record({ ...base, code: 'TEXT_CONTRAST_UNVERIFIED', kind: p.picture, site: site(p.picture) }, key, undefined, p);
        continue;
      }
      if (!p.ground) continue;
      // The colours its words show in, the lowest measure of them counting: its own, or rich text's paragraphs' and each
      // of its headings'.
      let worst: { fg: Rgba; ratio: number; at: Worst } | undefined;
      for (const fg of blocks ? richColours(blocks, p, key.split('|')[1] as PaletteScheme) : [p.fg]) {
        if (!fg) continue;
        const measured = lowest(fg, p.ground);
        if (!worst || measured.ratio < worst.ratio) worst = { fg, ...measured };
      }
      if (!worst) continue;
      const min = mayBeLarge(view, p, headsLarge, blocks?.body) ? LARGE_TEXT_CONTRAST : TEXT_CONTRAST;
      const { fg, ratio, at: where } = worst;
      if (ratio >= min) continue;
      if (p.ground.exact) record({ ...base, code: 'TEXT_CONTRAST_LOW', kind: 'low', site: site('low') }, key, { ratio, min, at: where }, p);
      else {
        // Only over the overlay alone: a see-through colour laid on it makes a ground a stronger overlay may still fix.
        const calls = p.overlay?.ground === p.ground ? overlayCalls(fg, p.overlay.cover, min) : undefined;
        record(
          { ...base, code: 'TEXT_CONTRAST_UNVERIFIED', kind: 'overlay', site: site('overlay') },
          key,
          { ratio, min, at: where, calls: calls ?? 'stronger' },
          p
        );
      }
    }
  };

  /**
   * A page's placement of a managed component, its design read as the placement renders it (see the comment at the
   * top), or of a section a bundled theme ships, read from how it declares it paints its text (bundledPaint). False
   * for any other code component's, or when its design can't be read.
   */
  const placement = (inst: InstanceNode, outside: Paints, pagePath: ReadonlySet<string>): boolean => {
    const def = Object.hasOwn(state.components, inst.definitionId) ? state.components[inst.definitionId] : undefined;
    const design = def?.kind === 'managed' ? def.tree : undefined;
    const shipped = def?.kind === 'code' ? bundledPaint(def) : undefined;
    if (!def || (!shipped && (!design || !design.nodes || !Array.isArray(design.rootIds) || design.rootIds.length !== 1))) return false;
    // Each placement on the page gets its own share of the work, so a long one leaves the rest of the page read; those
    // placed in its slots share it.
    if (depth === 0) work = 0;
    // A managed design's placement reads its values as the site renders them, which may come from any document.
    if (!shipped) local = false;
    depth++;
    try {
      return shipped ? walkShipped(inst, def, shipped, outside, pagePath) : walkPlacement(inst, def, design!, outside, pagePath);
    } finally {
      depth--;
    }
  };
  /**
   * A section a bundled theme ships, read as it paints its text: each element on the way from its root, with its own rules
   * for the options chosen, then the placement's change to its part and to the part's item, as strong as the generated
   * stylesheet makes them. False, for the opaque reading, when an option is bound.
   */
  const walkShipped = (
    inst: InstanceNode,
    def: ComponentDefinition,
    model: PaintNode,
    outside: Paints,
    pagePath: ReadonlySet<string>
  ): boolean => {
    // The options as the site renders them: a light tone shows as the Dark one over a darkened picture (#4089).
    const chosen = selectedVariants(def, photoVariants(state, def, inst));
    if (Object.values(chosen).some((v) => typeof v !== 'string')) return false;
    const option = (axis: string) => (Object.hasOwn(chosen, axis) ? (chosen[axis] as string) : '');
    const around: Paints = new Map([...outside].map(([key, p]) => [key, { ...p, fgProp: undefined, bgProp: undefined }]));
    const slotPath = new Set(pagePath).add(inst.id);
    const label = inst.name ?? def.name;
    const value = (prop: string) =>
      Object.hasOwn(inst.props ?? {}, prop)
        ? inst.props[prop]
        : Object.hasOwn(def.properties, prop)
          ? def.properties[prop].default
          : undefined;
    type Item = { list: string; id: string; row: Record<string, unknown> };
    /** The root's option classes, which the stylesheets' rules name around its elements (`.hero--tone-inverse .hero__lead`). */
    const optionClasses = axesOf(def).map(([axis]) => `${model.classes[0]}--${axis}-${option(axis)}`);
    /**
     * `above` is the classes of the elements around: a rule may name one of them around this element, which the reach
     * checks read only on the element itself, so they are given it too (it then only reads as reached more often).
     */
    const walk = (node: PaintNode, paints: Paints, root: boolean, above: string[], item?: Item): void => {
      if (++work > MAX_WORK) return;
      if (node.each && item?.list !== node.each) {
        // A list of the placement's own items; one filled from a collection or computed (posts) comes and goes.
        const list = node.each;
        const schema = Object.hasOwn(def.properties, list) ? def.properties[list] : undefined;
        if (schema?.type !== 'list' || schema.feed || Object.hasOwn(inst.listSources ?? {}, list)) return;
        const rows = value(list);
        for (const row of Array.isArray(rows) ? rows : []) {
          if (work > MAX_WORK) return;
          if (row && typeof row === 'object' && typeof (row as { id?: unknown }).id === 'string')
            walk(node, paints, root, above, { list, id: (row as { id: string }).id, row: row as Record<string, unknown> });
        }
        return;
      }
      const own = paintStyles(node.rules, option);
      if (!own) return;
      // The classes the markup writes: its own, the options' at the root, then the hooks the placement gives its part.
      const classes = [...node.classes, ...(root ? optionClasses : [])];
      const layers: StyleLayer[] = [{ styles: own, strength: 1 }];
      const pid = node.part;
      if (pid && Object.hasOwn(inst.overrides ?? {}, pid)) {
        classes.push(overrideClass(inst.id, pid));
        layers.push({ styles: inst.overrides![pid], strength: 3, wideColumns: true, unhides: [own] });
      }
      const entry = pid && item ? liveItemStyles(def, inst, pid) : undefined;
      const mine = entry && entry.list === item!.list && Object.hasOwn(entry.items, item!.id) ? entry.items[item!.id] : undefined;
      if (mine && typeof mine === 'object') {
        classes.push(itemOverrideClass(inst.id, pid!, item!.id));
        layers.push({
          styles: keepWeakerHides(def, inst, pid!, mine),
          strength: 4,
          wideColumns: true,
          unhides: [own, inst.overrides?.[pid!]]
        });
      }
      if (root) classes.push(...detachedClasses(inst));
      const reach = [
        ...classes,
        ...above.filter((c) => !classes.includes(c)),
        ...(root ? [] : optionClasses.filter((c) => !above.includes(c)))
      ];
      const picked = node.text?.tagProp
        ? value(node.text.tagProp)
        : node.text?.itemHeading
          ? itemHeadingFor(value('headingLevel'))
          : node.tag;
      const tag = typeof picked === 'string' && (!node.text || TEXT_TAG_SET.has(picked)) ? picked : undefined;
      const rich = !!node.text?.rich;
      const el = (
        node.text
          ? { id: node.classes[0], kind: 'text', tag: tag ?? node.tag, text: '', rich }
          : { id: node.classes[0], kind: 'element', tag: node.tag, children: [] }
      ) as GraphNode & { kind: 'element' | 'text' };
      const paints2 = inside(el, paints, {
        classes: reach,
        own: classes,
        around: above,
        surface: sectionInkRules(def),
        tag,
        layers,
        follow: () => undefined,
        authored: 1
      });
      if (!paints2 || [...paints2.values()].every((p) => p.off)) return;
      if (node.text) {
        const words = node.text.field ? item?.row[node.text.field] : node.text.prop ? value(node.text.prop) : undefined;
        return check(el as GraphNode & { kind: 'text' }, { text: words, rich, tag }, paints2, {
          inst,
          def,
          label,
          items: item ? [item.id] : []
        });
      }
      if (node.slot) return slotChildren(inst, node.slot).forEach((c) => visit(c, paints2, slotPath));
      node.children?.forEach((c) => walk(c, paints2, false, reach, item));
    };
    walk(model, around, true, []);
    return true;
  };
  const walkPlacement = (
    inst: InstanceNode,
    def: ComponentDefinition,
    design: NodeTree,
    outside: Paints,
    pagePath: ReadonlySet<string>
  ): boolean => {
    // A property around it (the placement whose slot this is) is another placement's to change.
    const around: Paints = new Map([...outside].map(([key, p]) => [key, { ...p, fgProp: undefined, bgProp: undefined }]));
    const slotPath = new Set(pagePath).add(inst.id);
    const rootId = design.rootIds[0];
    const label = inst.name ?? def.name;
    const start = placementStart(state, def, inst);
    const chosen = selectedVariants(def, inst.variants);
    // Only a declared part's changes reach the markup, as the class it is given (the generator's classExpr).
    const partNode = (pid: string) => (Object.hasOwn(def.parts ?? {}, pid) ? def.parts[pid]?.nodeId : undefined);
    const overrides = Object.keys(inst.overrides ?? {});
    const itemParts = Object.keys(inst.itemOverrides ?? {});
    /** The token a site style property paints in this placement: the one it chose, or the property's default. */
    const follow = (prop: string): string | undefined => {
      const schema = Object.hasOwn(def.properties, prop) ? def.properties[prop] : undefined;
      if (schema?.type !== 'token') return undefined;
      return linkOf(Object.hasOwn(start.scope.props, prop) ? start.scope.props[prop] : undefined) ?? linkOf(schema.default) ?? undefined;
    };
    /**
     * Rules, less those following a property they can't (the generator writes nothing for them): a design's own rule may
     * follow one of its properties, a placement's change never.
     */
    const followable = (node: GraphNode, rs: ResponsiveStyles | undefined, designed = true): ResponsiveStyles | undefined => {
      if (!rs || typeof rs !== 'object') return rs;
      const out: Record<string, unknown> = {};
      for (const [key, rules] of Object.entries(rs)) {
        if (!rules || typeof rules !== 'object') continue;
        out[key] = Object.fromEntries(
          Object.entries(rules as StyleProps).filter(
            ([prop, v]) => !isStylePropRef(v) || (designed && !styleBindingProblem(def, node, prop, v))
          )
        );
      }
      return out as ResponsiveStyles;
    };
    /** One of the design's elements as this placement renders it: its classes, its tag, and its rules, weakest first. */
    const view = (n: GraphNode & { kind: 'element' | 'text' }, scope: Scope, items: Record<string, string>, path: string[]): DesignView => {
      const layers: StyleLayer[] = designLayers(def, n.id, inst.variants).map((l) => ({ ...l, styles: followable(n, l.styles) }));
      const designed = layers.map((l) => l.styles);
      const root = n.id === rootId;
      // The classes in the order the generated markup writes them (the generator's classExpr), since a rule may match
      // how the class list starts: the node's, its group's, each part's change and its item's, the options', and at the
      // root what the page gives the placement.
      const classes = [nodeClass(def, n.id), ...(isInteractionGroup(n) ? [INTERACTION_GROUP_CLASS] : []), ...detachedClasses(n)];
      const option = (axis: string) =>
        typeof chosen[axis] === 'string' ? (chosen[axis] as string) : (def.variantAxes?.[axis]?.default ?? '');
      for (const pid of Object.keys(def.parts ?? {})) {
        if (partNode(pid) !== n.id) continue;
        if (Object.hasOwn(inst.overrides ?? {}, pid)) classes.push(overrideClass(inst.id, pid));
        const item = path.at(-1);
        if (item !== undefined && Object.hasOwn(liveItemStyles(def, inst, pid)?.items ?? {}, item))
          classes.push(itemOverrideClass(inst.id, pid, item));
      }
      for (const axis of root ? axesOf(def).map(([a]) => a) : nodeAxes(def, n.id)) classes.push(variantClass(def, axis, option(axis)));
      if (root) classes.push(...detachedClasses(inst));
      for (const pid of overrides)
        if (partNode(pid) === n.id)
          layers.push({ styles: followable(n, inst.overrides![pid], false), strength: 3, wideColumns: true, unhides: designed });
      for (const pid of itemParts) {
        if (partNode(pid) !== n.id) continue;
        const entry = liveItemStyles(def, inst, pid);
        const item = entry ? items[entry.list] : undefined;
        const mine = entry && item !== undefined && Object.hasOwn(entry.items, item) ? entry.items[item] : undefined;
        if (!mine || typeof mine !== 'object') continue;
        layers.push({
          styles: followable(n, keepWeakerHides(def, inst, pid, mine), false),
          strength: 4,
          wideColumns: true,
          unhides: [...designed, inst.overrides?.[pid]]
        });
      }
      // A tag a property chooses, as it chooses it here: one that is not a text's tag is not known.
      const tag = isBinding(n.tag) ? evaluate(n.tag, scope) : n.tag;
      return { classes, tag: n.kind === 'text' && !TEXT_TAG_SET.has(tag as string) ? undefined : tag, layers, follow };
    };
    /** Whether a condition reads the design's UI state, which a visitor changes. */
    const stateful = (c: unknown) => c !== undefined && isStateRef(conditionRef(c));
    const walk = (id: string, paints: Paints, scope: Scope, items: Record<string, string>, path: string[], ancestors: Set<string>) => {
      const n = Object.hasOwn(design.nodes, id) ? design.nodes[id] : undefined;
      if (!n || ancestors.has(id) || ++work > MAX_WORK) return;
      if (stateful((n as { when?: unknown }).when) || stateful((n as { unless?: unknown }).unless) || !rendersIn(state, design, scope, n))
        return;
      const inner = new Set(ancestors).add(id);
      switch (n.kind) {
        case 'element':
        case 'text': {
          const v = view(n, scope, items, path);
          const paints2 = inside(n, paints, v);
          // Nothing inside shows, or can be read, anywhere: not walked.
          if (!paints2 || [...paints2.values()].every((p) => p.off)) return;
          if (n.kind === 'element') return n.children.forEach((c) => walk(c, paints2, scope, items, path, inner));
          const words = evaluate(n.text, scope);
          return check(n, { text: words, rich: !!n.rich, tag: v.tag, name: n.name }, paints2, { inst, def, label, items: path });
        }
        case 'repeat': {
          // A list of the placement's own items; one filled from a collection or computed (posts) comes and goes.
          const list = repeatProp(n);
          const schema = list !== undefined && Object.hasOwn(def.properties, list) ? def.properties[list] : undefined;
          if (schema?.type !== 'list' || schema.feed || Object.hasOwn(inst.listSources ?? {}, list!)) return;
          const rows = evaluate(n.list, scope);
          for (const item of Array.isArray(rows) ? rows : []) {
            if (work > MAX_WORK) return;
            if (!item || typeof item !== 'object' || typeof (item as { id?: unknown }).id !== 'string') continue;
            const itemId = (item as { id: string }).id;
            const at: Scope = { ...scope, item: item as Record<string, unknown>, fields: schema.fields, list };
            n.children.forEach((c) => walk(c, paints, at, { ...items, [list!]: itemId }, [...path, itemId], inner));
          }
          return;
        }
        case 'slot': {
          // What the page placed in the slot sits where the design shows it; left empty, the design's own content does.
          const content = slotChildren(inst, n.slot);
          // Each place the design shows it is read: the same content may sit on another background in the next.
          if (content.length) content.forEach((c) => visit(c, paints, slotPath));
          else slotFallback(n).forEach((c) => walk(c, paints, scope, items, path, inner));
          return;
        }
        default:
          // A component placed in the design, a link or a picture: not read.
          return;
      }
    };
    walk(rootId, around, start.scope, {}, [], new Set());
    return true;
  };

  const seen = new Set<string>();
  /**
   * A node of the tree inside the paints around it. `path` is the tree's nodes it is inside, for content a design shows
   * through its slots, which is read at each place it shows; anything else is read once.
   */
  const visit = (id: string, around: Paints, path?: ReadonlySet<string>) => {
    const n = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
    if (!n || (path ? path.has(id) : seen.has(id)) || (depth > 0 && ++work > MAX_WORK)) return;
    seen.add(id);
    const inner = path ? new Set(path).add(id) : undefined;
    // What renders only under a condition, or once per item of a list that may be empty, may never show.
    if (n.kind === 'repeat' || (n as { when?: unknown }).when !== undefined || (n as { unless?: unknown }).unless !== undefined) return;
    if (n.kind === 'element' || n.kind === 'text') {
      const paints = inside(n, around);
      if (!paints) return;
      if (n.kind === 'text') return check(n, pageText(n), paints);
      return n.children.forEach((c) => visit(c, paints, inner));
    }
    if (n.kind !== 'instance') return;
    // A managed design is read as the placement renders it. What the page placed in a slot the design does not show
    // where it can be read (one handed on to a component inside it, or not shown at all) is not read.
    if (placement(n, around, path ?? new Set())) return;
    // A placed code component's markup and stylesheet are its own: what is placed in its slots starts from nothing
    // known, though it stays hidden wherever the placement is. A part of it hidden at some size may hold the slot:
    // nothing placed in it is read then.
    const hides = (rs: unknown) =>
      !!rs && typeof rs === 'object' && Object.values(rs).some((props) => !!props && typeof props === 'object' && 'hidden' in props);
    if (Object.entries(n.overrides ?? {}).some(([part, rs]) => part !== 'root' && hides(rs))) return;
    if (Object.values(n.itemOverrides ?? {}).some((io) => Object.values(io?.items ?? {}).some(hides))) return;
    const root = cascadeStyles([{ styles: n.overrides?.root, strength: 1 }]);
    const fresh: Paints = new Map(
      [...around].map(([key, p]) => [key, unknown({ ...p, off: p.off || root[key.split('|')[0] as Size]?.hidden === true })])
    );
    for (const ids of Object.values(n.slots ?? {})) if (Array.isArray(ids)) ids.forEach((c) => visit(c, fresh, inner));
  };
  tree.rootIds.forEach((id) => visit(id, start));

  const out: Diagnostic[] = [];
  for (const f of found.values()) {
    const quoted = quote(f.view, f.kindName);
    const name = f.placement ? `${quoted} in “${f.placement.label}”` : quoted;
    const where = whereText(f.keys, schemes);
    const subject = where ? name : `${name[0].toUpperCase()}${name.slice(1)}`;
    // The placement's property every place it holds took the text colour from, else the background.
    const control = f.placement ? controlOf(f.placement) : undefined;
    const w = f.worst;
    const keyRatios = w ? formatRatio(w.ratio) : '';
    // One measure everywhere it holds, or the lowest of several.
    const asLittle = w && f.best !== undefined && formatRatio(f.best) !== keyRatios ? 'as little as ' : '';
    let message: string;
    const choose = control
      ? `Choose another ${control.label} for this placement, one that stands further apart from ${control.which === 'fg' ? 'the background' : 'the text color'}.`
      : 'Choose a text color or a background that stands further apart.';
    if (f.kind === 'low')
      message = `${label}: ${where}${subject} is hard to read: its color has ${asLittle}${keyRatios}:1 contrast with the background behind it, and text ${w!.min === TEXT_CONTRAST ? 'this size' : 'even this large'} needs at least ${w!.min}:1. ${choose}`;
    else if (f.kind === 'overlay') {
      // A stronger overlay helps only text that stands apart from the overlay's own colour (#4089): said only where
      // every place it holds agrees.
      const calls = f.calls?.size === 1 ? [...f.calls][0] : f.calls?.size ? 'mixed' : 'stronger';
      const advice =
        calls === 'light' || calls === 'dark'
          ? `A stronger overlay won’t make this text readable, since it takes what’s behind the text toward a ${calls === 'light' ? 'dark' : 'light'} color: choose a ${calls} text color, and check that the text reads well across the picture.`
          : calls === 'mixed'
            ? 'Choose a text color that stands further apart from the overlay’s color, or make the overlay stronger where that helps, and check that the text reads well across the picture.'
            : 'Make the overlay stronger, or check that the text reads well across the picture.';
      message = `${label}: ${where}${subject} sits on a background picture that shows through the color over it, so where the picture is ${w!.at === 'close' ? 'close to the text’s color' : w!.at} it has as little as ${keyRatios}:1 contrast, and text ${w!.min === TEXT_CONTRAST ? 'this size' : 'even this large'} needs at least ${w!.min}:1. ${advice}`;
    } else if (f.kind === 'gradient')
      message = `${label}: ${where}${subject} sits on a background picture with a gradient overlay, so its contrast can’t be measured. Check that the text reads well across the picture, or choose a solid overlay.`;
    else
      message = `${label}: ${where}${subject} sits on a background picture with no overlay, so its contrast can’t be measured, and text is hard to read wherever the picture is close to its color. Add an overlay to the picture (Darken, say), or check that the text reads well across it.`;
    out.push({
      severity: 'warning',
      code: f.code,
      message,
      owner,
      nodeId: f.nodeId,
      site: f.site,
      ...(control ? { prop: control.prop } : {})
    });
  }
  return { found: out, local };
}

/**
 * The placement's site style property a finding's colours came from, wherever it holds: the text colour's, else the
 * background's. None when they came from the design's own colours, or from different properties in different places.
 */
function controlOf(placed: NonNullable<Finding['placement']>): { prop: string; label: string; which: 'fg' | 'bg' } | undefined {
  for (const which of ['fg', 'bg'] as const) {
    const prop = placed.props[0]?.[which];
    if (prop === undefined || !placed.props.every((p) => p[which] === prop)) continue;
    const schema = Object.hasOwn(placed.def.properties, prop) ? placed.def.properties[prop] : undefined;
    if (schema) return { prop, label: schema.label, which };
  }
  return undefined;
}

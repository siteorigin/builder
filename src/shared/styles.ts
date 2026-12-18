import { isVariableCss } from './part-variables';
import { cssLiteralProblem } from './css-literals';
import { isFocusValue } from './focus';
import { normalSettings } from './font-features';
import { HEX_COLOR_RE, isNamedColor } from './color-names';
import { backgroundImageError, backgroundLonghands, canonicalBackgroundImage, isBackgroundImageValue } from './background-image';
import { canonicalFilter, filterCss, filterError, isFilterLength, isFilterValue } from './filters';
import { canonicalTransform, isOperand, isOriginValue, isTransformValue, isZero, transformCss, transformError } from './transforms';
import { canonicalTextShadow, isTextShadowValue, textShadowCss, textShadowError } from './text-shadows';
import { PRESET_PROPERTIES, canonicalTransition, isTransitionValue, transitionCss, transitionError } from './transitions';
import { areaNameError, canonicalGridAreas, parseGridAreas } from './grid-areas';
import { canonicalClipPath, clipPathError } from './clip-path';
import { easingCss, easingError, easingFallbackCss } from './easing';
import { parseRatioPair } from './ratio';
import type {
  ComponentDefinition,
  ContainerScope,
  FilterValue,
  TransformValue,
  TextShadowValue,
  ResponsiveScope,
  ResponsiveStyles,
  StyleScope,
  StyleProps,
  StylePropRef,
  StyleState,
  StyleTokenRef,
  StyleValue,
  TextStyleValue,
  TokenDef,
  TokenGroup,
  TokenValue
} from './types';
import { isContainerScope, parseStyleScopeKey, STYLE_STATES, styleScopeKey } from './types';
import {
  BUCKET_ORDER,
  MEDIA_QUERIES,
  RESPONSIVE_SCOPES,
  SCREEN_SIZES,
  TABLET_AND_UP,
  responsiveScopesAt,
  scopeAppliesAt,
  scopeForWidth,
  screenBucketAppliesAt,
  type ScreenBucket,
  type ScreenSize
} from './responsive-scopes';
import { SITE_GRID_COUNT, SITE_GRID_GAP, SITE_GRID_PRESET, SITE_GRID_TRACKS, isGroupValue, namedInGroup } from './site-grid';

/**
 * The finite set of visual style properties the editor and AI can set.
 * Anything outside this list belongs in a code component.
 */

export type StyleValueKind =
  | 'length'
  | 'color'
  | 'enum'
  | 'number'
  | 'boolean'
  | 'ratio'
  | 'focus'
  | 'textStyle'
  | 'font'
  | 'shadow'
  | 'border'
  | 'css'
  | 'tracks'
  | 'media'
  | 'filter'
  | 'areas'
  | 'area'
  | 'fontFeatures'
  | 'fontVariations'
  | 'clipPath'
  | 'transform'
  | 'origin'
  | 'easing'
  | 'textShadow'
  | 'transition';

export interface StylePropDef {
  id: string;
  label: string;
  group: 'layout' | 'spacing' | 'size' | 'typography' | 'multicol' | 'appearance' | 'position' | 'motion' | 'visibility' | 'custom';
  kind: StyleValueKind;
  /** Token group whose tokens can be linked. */
  tokenGroup?: TokenGroup | TokenGroup[];
  /** Of the container tokens, only these may be linked: padding takes the page gutter, never a page width. */
  containerTokens?: string[];
  /** Token groups or ids the property's menu does not list, though a style may still link them. */
  menuHides?: string[];
  /**
   * The text style metric a length can follow by its variable (#4530): Size reads a text style's size as
   * `var(--so-text-h1-size)`, never the whole text style, which writes every metric at once.
   */
  tokenMetric?: TokenMetric;
  /**
   * A length typed in its own field (#4530): its site styles are chosen with the field's connect button rather than
   * listed in a menu first, so a size is typed straight away.
   */
  fieldFirst?: boolean;
  options?: Array<{ value: string; label: string }>;
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  description?: string;
  /** Whole numbers only. */
  integer?: boolean;
  /** The unit a number is written in (deg, ms), shown beside its range. */
  unit?: string;
  /** Less common: kept behind "More style options" until it has a value. */
  advanced?: boolean;
}

/** A text style's metric a length can follow by its variable: its size, its line height or its letter spacing. */
type TokenMetric = 'size' | 'line-height' | 'tracking';
/** A whole value that is one metric of a text style and nothing else: `var(--so-text-h1-size)` for Size. */
const metricVarRe = (metric: TokenMetric) => new RegExp(`^var\\(\\s*--so-text-[a-z0-9-]+-${metric}\\s*\\)$`, 'i');

/** How far a shift can move an element, by unit. */
export const TRANSLATE_LIMITS = { px: 500, rem: 32, em: 32, '%': 100 } as const;
/** How strong a backdrop blur can be, by unit: a wider blur costs every frame that scrolls beneath it. */
export const BLUR_LIMITS = { px: 64, rem: 4, em: 4 } as const;
/** How wide an outline can be, and how far off its element, by unit. */
export const OUTLINE_LIMITS = { px: 64, rem: 4, em: 4 } as const;
const BLEND_MODES = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
  'plus-lighter'
];
/**
 * The CSS cursor keywords the Cursor picker offers, in the groups it lists them under (the inspector draws each its
 * own glyph, lib/cursor-glyphs). `auto` lets the browser choose (a text cursor over text, an arrow elsewhere).
 */
export const CURSOR_GROUPS = ['General', 'Links and status', 'Text and selection', 'Drag and zoom', 'Resize'] as const;
export const CURSORS: ReadonlyArray<{ value: string; label: string; group: (typeof CURSOR_GROUPS)[number] }> = [
  { value: 'auto', label: 'Auto', group: 'General' },
  { value: 'default', label: 'Arrow', group: 'General' },
  { value: 'none', label: 'Hidden', group: 'General' },
  { value: 'pointer', label: 'Pointing hand', group: 'Links and status' },
  { value: 'help', label: 'Help', group: 'Links and status' },
  { value: 'wait', label: 'Busy', group: 'Links and status' },
  { value: 'progress', label: 'Working in the background', group: 'Links and status' },
  { value: 'not-allowed', label: 'Not allowed', group: 'Links and status' },
  { value: 'text', label: 'Text', group: 'Text and selection' },
  { value: 'crosshair', label: 'Crosshair', group: 'Text and selection' },
  { value: 'cell', label: 'Cell', group: 'Text and selection' },
  { value: 'copy', label: 'Copy', group: 'Drag and zoom' },
  { value: 'move', label: 'Move', group: 'Drag and zoom' },
  { value: 'grab', label: 'Grab', group: 'Drag and zoom' },
  { value: 'grabbing', label: 'Grabbing', group: 'Drag and zoom' },
  { value: 'zoom-in', label: 'Zoom in', group: 'Drag and zoom' },
  { value: 'zoom-out', label: 'Zoom out', group: 'Drag and zoom' },
  { value: 'n-resize', label: 'Resize up', group: 'Resize' },
  { value: 's-resize', label: 'Resize down', group: 'Resize' },
  { value: 'w-resize', label: 'Resize left', group: 'Resize' },
  { value: 'e-resize', label: 'Resize right', group: 'Resize' },
  { value: 'nw-resize', label: 'Resize up and left', group: 'Resize' },
  { value: 'ne-resize', label: 'Resize up and right', group: 'Resize' },
  { value: 'sw-resize', label: 'Resize down and left', group: 'Resize' },
  { value: 'se-resize', label: 'Resize down and right', group: 'Resize' },
  { value: 'ns-resize', label: 'Resize up and down', group: 'Resize' },
  { value: 'ew-resize', label: 'Resize left and right', group: 'Resize' },
  { value: 'nesw-resize', label: 'Resize diagonally, rising', group: 'Resize' },
  { value: 'nwse-resize', label: 'Resize diagonally, falling', group: 'Resize' },
  { value: 'col-resize', label: 'Resize column', group: 'Resize' },
  { value: 'row-resize', label: 'Resize row', group: 'Resize' }
];
/** Browsers only transform boxes: an inline run of text has none of its own. */
const INLINE_NOTE = ' Plain inline text, such as a link inside a sentence, does not move.';

/** The most tracks a column-size list can make, and the most rows an item can span. */
export const MAX_GRID_TRACKS = 12;
export const MAX_ROW_SPAN = 6;

/**
 * Pinned in view while the content beside it scrolls past, clear of the site's sticky header: the header publishes the
 * height it takes up as --so-header-offset (0 when it does not stick), and 1.5rem more keeps the two apart. Released
 * at the end of its parent. Print shows it in its place (base.css).
 */
export const STICKY_BELOW_HEADER = {
  position: 'sticky',
  top: 'calc(var(--so-header-offset, 4.5rem) + 1.5rem)',
  alignSelf: 'start'
} as const;
const GRID_TEMPLATE_HELP =
  'Overrides Columns. A preset, or your own list of up to 12 column widths: fr shares, lengths, auto, minmax(min, max) and repeat(count, …), ' +
  'such as "16rem 1fr 14rem" or "2fr repeat(2, 1fr)". For as many columns as fit, give the narrowest a column may get: ' +
  '"repeat(auto-fit, minmax(18rem, 1fr))", or auto-fill to keep empty columns. Match site grid lays it out on the site\'s own columns and the gutter between them ' +
  '(Site styles, Layout), up to 8 of them on a tablet. Applies from tablet up unless a phone value is set.';

const GRID_AREAS_HELP =
  'Named regions of this grid, each a rectangle of cells, that its items take by name with Grid area whatever their order in the page. ' +
  'Columns the areas reach past the column sizes are sized to fit their content. Applies from tablet up unless a phone value is set.';

const GRID_AUTO_ROWS_HELP =
  'How tall the rows a grid makes for its items are, past any Row sizes. A preset, or up to 12 row sizes used in turn: lengths, auto, min-content, max-content, fr shares or minmax(min, max) with a min that is not fr, ' +
  'such as "minmax(12rem, auto)", which keeps every row at least 12rem and lets it grow with its content. A fixed length lets taller content spill out of its row.';

const GRID_TEMPLATE_ROWS_HELP =
  'The heights of this grid\'s first rows, in order: up to 12 of fr shares, lengths, auto, minmax(min, max) and repeat(count, …), such as "auto 1fr auto". ' +
  'Rows past them take Row heights: the grid adds rows as needed for its items.';

const GRID_AUTO_COLUMNS_HELP =
  'How wide the columns a grid makes past its Column sizes are, for items placed beyond them: up to 12 sizes used in turn, ' +
  'such as "minmax(12rem, 1fr)". Columns the sizes and areas set are not changed.';

/**
 * Parallax: the picture drifts inside its frame as the frame crosses the screen, drawn slightly larger than the frame
 * so the drift never shows an edge. `shift` is how far it travels each way, as a share of the frame's height, and
 * `scale` how much larger it is drawn: half of the extra (4% and 7%) is more than the shift, so the frame stays
 * covered. None draws it at its own size, still, for a size or a placement that turns a design's parallax off.
 */
export const PARALLAX_PRESETS = {
  none: { shift: '0%', scale: 1 },
  subtle: { shift: '3%', scale: 1.08 },
  standard: { shift: '6%', scale: 1.14 }
} as const;
/** The variables a parallax preset sets on its frame, read by the moving picture inside it (generator/parallax.ts). */
export const PARALLAX_VARS = { shift: '--so-px-shift', scale: '--so-px-scale' } as const;
const PARALLAX_HELP =
  "An image cropped to a frame, or a box's background image set to fill it, drifts gently inside its frame as the page scrolls past: drawn slightly larger, it moves within the crop while the frame and everything around it stay put. " +
  "Pure CSS, in browsers with scroll-driven animations; elsewhere, in print and for visitors who ask for reduced motion, the picture stays still and framed as set. None turns a design's parallax off.";

/**
 * How far a positioned element sits from each edge, one property per side so a size, a look or a placement changes one
 * without restating the others. Physical, not logical: a corner an element is pinned to stays that corner on a
 * right-to-left page.
 */
export const INSET_SIDES = ['top', 'right', 'bottom', 'left'] as const;
export type InsetSide = (typeof INSET_SIDES)[number];
export const isInsetSide = (id: string): id is InsetSide => (INSET_SIDES as readonly string[]).includes(id);

const insetSide = (id: InsetSide, label: string): StylePropDef => ({
  id,
  label,
  group: 'position',
  kind: 'length',
  tokenGroup: 'space',
  placeholder: '0',
  description: `Distance from the ${id} edge: one length such as 0, 12px or 10%, or auto to leave that side free.`
});

const GUTTER_ONLY = ['container.gutter'];
const edge = (
  id: string,
  label: string,
  group: StylePropDef['group'],
  kind: 'length' | 'border',
  tokenGroup: TokenGroup | TokenGroup[],
  placeholder: string,
  containerTokens?: string[]
): StylePropDef => ({ id, label, group, kind, tokenGroup, ...(containerTokens ? { containerTokens } : {}), placeholder, advanced: true });

/**
 * One corner's own radius, listed under Corner radius. Logical like the sides, so a corner stays against its border
 * on a right-to-left page.
 */
export const RADIUS_CORNERS = ['radiusStartStart', 'radiusStartEnd', 'radiusEndStart', 'radiusEndEnd'];
/** Corner radius and its corners, as a list of controls offers them together. */
const RADII = ['radius', ...RADIUS_CORNERS];

/** A list of controls with the corners after Corner radius, wherever it offers that. */
export function withRadiusCorners(list: string[]): string[] {
  const at = list.indexOf('radius');
  if (at < 0) return list;
  return [...list.slice(0, at + 1), ...RADIUS_CORNERS.filter((c) => !list.includes(c)), ...list.slice(at + 1)];
}

/** Border's four sides, each its own property drawn over Border. Logical like the corners. */
export const BORDER_SIDES = ['borderBlockStart', 'borderBlockEnd', 'borderInlineStart', 'borderInlineEnd'];
/** A shorthand whose parts are each their own property, written after it in one rule: Border's sides, Corner radius's corners. */
export type PartShorthand = 'border' | 'radius';
export const SHORTHAND_PARTS: Readonly<Record<PartShorthand, readonly string[]>> = { border: BORDER_SIDES, radius: RADIUS_CORNERS };
/** The shorthand a side or corner is drawn by when it has no value of its own: Border for a side, Corner radius for a corner. */
export const partShorthand = (id: string): PartShorthand | null =>
  RADIUS_CORNERS.includes(id) ? 'radius' : BORDER_SIDES.includes(id) ? 'border' : null;

/**
 * Rules with each `short` (Border or Corner radius) also given to the parts its rule leaves alone, as the one CSS
 * shorthand sets them, so a side or corner can be looked up through the cascade like any property. A part `beside` sets
 * in the same rule (a design's original under its changes) keeps it.
 */
export function partRules(
  styles: ResponsiveStyles | undefined,
  beside: ResponsiveStyles | undefined,
  short: PartShorthand
): ResponsiveStyles | undefined {
  if (!styles) return styles;
  return Object.fromEntries(
    Object.entries(styles).map(([key, rule]) => {
      if (rule?.[short] === undefined) return [key, rule];
      const kept = (beside as Record<string, StyleProps | undefined> | undefined)?.[key];
      const given = SHORTHAND_PARTS[short].filter((c) => rule[c] === undefined && kept?.[c] === undefined);
      return [key, { ...rule, ...Object.fromEntries(given.map((c) => [c, rule[short]!])) }];
    })
  ) as ResponsiveStyles;
}
/** Rules with each Corner radius also given to the corners its rule leaves alone (see partRules). */
export const cornerRules = (styles: ResponsiveStyles | undefined, beside?: ResponsiveStyles) => partRules(styles, beside, 'radius');

export const STYLE_PROPS: StylePropDef[] = [
  {
    id: 'layout',
    label: 'Layout',
    group: 'layout',
    kind: 'enum',
    options: [
      { value: 'block', label: 'Flow' },
      { value: 'stack', label: 'Vertical stack' },
      { value: 'row', label: 'Horizontal stack' },
      { value: 'grid', label: 'Grid' }
    ]
  },
  { id: 'columns', label: 'Columns', group: 'layout', kind: 'number', min: 1, max: 12, step: 1 },
  {
    id: 'align',
    label: 'Align items',
    group: 'layout',
    kind: 'enum',
    options: [
      { value: 'start', label: 'Start' },
      { value: 'center', label: 'Center' },
      { value: 'end', label: 'End' },
      { value: 'stretch', label: 'Stretch' },
      { value: 'baseline', label: 'Baseline' }
    ]
  },
  {
    id: 'justify',
    label: 'Distribute',
    group: 'layout',
    kind: 'enum',
    options: [
      { value: 'start', label: 'Start' },
      { value: 'center', label: 'Center' },
      { value: 'end', label: 'End' },
      { value: 'space-between', label: 'Space between' }
    ]
  },
  {
    id: 'order',
    label: 'Order',
    group: 'layout',
    kind: 'number',
    min: -10,
    max: 10,
    step: 1,
    integer: true,
    description:
      'Where this shows in its grid or stack: lower numbers come first, and anything not set is 0. Reading and keyboard order do not change.'
  },
  { id: 'wrap', label: 'Wrap', group: 'layout', kind: 'boolean' },
  {
    id: 'gridTemplate',
    label: 'Column sizes',
    group: 'layout',
    kind: 'tracks',
    placeholder: '16rem 1fr 14rem',
    description: GRID_TEMPLATE_HELP,
    options: [
      { value: SITE_GRID_PRESET, label: 'Match site grid' },
      { value: '1fr 1fr', label: 'Equal halves' },
      { value: '1fr 2fr', label: 'Narrow, wide' },
      { value: '2fr 1fr', label: 'Wide, narrow' },
      { value: '1fr 1.5fr', label: 'Slightly wider second' },
      { value: '1.5fr 1fr', label: 'Slightly wider first' },
      { value: 'auto-fit-sm', label: 'As many as fit (small)' },
      { value: 'auto-fit-md', label: 'As many as fit (medium)' }
    ]
  },
  {
    id: 'gridTemplateRows',
    label: 'Row sizes',
    group: 'layout',
    kind: 'tracks',
    advanced: true,
    placeholder: 'auto 1fr auto',
    description: GRID_TEMPLATE_ROWS_HELP
  },
  {
    id: 'gridAutoFlow',
    label: 'Grid packing',
    group: 'layout',
    kind: 'enum',
    description:
      'How items fill the grid. Pack gaps tightly lets a later item move up into a hole a wider or taller one left, so items can show out of their order; keyboard and screen reader order does not change.',
    options: [
      { value: 'row', label: 'Keep order' },
      { value: 'dense', label: 'Pack gaps tightly' }
    ]
  },
  {
    id: 'gridAutoRows',
    label: 'Row heights',
    group: 'layout',
    kind: 'tracks',
    placeholder: 'minmax(12rem, auto)',
    description: GRID_AUTO_ROWS_HELP,
    options: [
      { value: 'auto', label: 'Fit each row' },
      { value: '1fr', label: 'All equal' },
      { value: 'minmax(8rem, auto)', label: 'At least 8rem' },
      { value: 'minmax(12rem, auto)', label: 'At least 12rem' },
      { value: 'minmax(16rem, auto)', label: 'At least 16rem' }
    ]
  },
  {
    id: 'gridAutoColumns',
    label: 'Extra column widths',
    group: 'layout',
    kind: 'tracks',
    advanced: true,
    placeholder: 'minmax(12rem, 1fr)',
    description: GRID_AUTO_COLUMNS_HELP
  },
  {
    id: 'gridTemplateAreas',
    label: 'Named areas',
    group: 'layout',
    kind: 'areas',
    placeholder: '"hero hero" "side main"',
    description: GRID_AREAS_HELP
  },
  {
    id: 'containerType',
    label: 'Query container',
    group: 'layout',
    kind: 'enum',
    advanced: true,
    description:
      "Makes this box the width its contents' container rules (narrow, medium, wide) read, so a card in a narrow column can stack while the same card in a wide one stays side by side. Use it on a box its parent sizes, such as a grid column or a stretched stack: inside one sized to its content (a horizontal stack without grow, Fit content) it shrinks to nothing.",
    options: [
      { value: 'inline-size', label: 'Its width' },
      { value: 'normal', label: 'None' }
    ]
  },
  { id: 'gap', label: 'Gap', group: 'layout', kind: 'length', tokenGroup: 'space', placeholder: '24px' },
  { id: 'rowGap', label: 'Row gap', group: 'layout', kind: 'length', tokenGroup: 'space', placeholder: '24px', advanced: true },
  { id: 'columnGap', label: 'Column gap', group: 'layout', kind: 'length', tokenGroup: 'space', placeholder: '24px', advanced: true },
  {
    id: 'gridArea',
    label: 'Grid area',
    group: 'layout',
    kind: 'area',
    advanced: true,
    placeholder: 'main',
    description:
      'The named area of its grid this fills, wherever it comes in the page; Auto places it by its order again. Reading and keyboard order do not change. Column start, Column span and Row span set alongside it still move its edges. Applies from tablet up unless a phone value is set.'
  },
  {
    id: 'columnStart',
    label: 'Column start',
    group: 'layout',
    kind: 'enum',
    advanced: true,
    description:
      'Grid column line this starts on inside a grid; Auto places it in the next free spot. A line applies from tablet up unless a phone value is set, and Full width always starts on line 1. Reading and keyboard order do not change.',
    options: [{ value: 'auto', label: 'Auto' }, ...Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }))]
  },
  {
    id: 'columnSpan',
    label: 'Column span',
    group: 'layout',
    kind: 'enum',
    advanced: true,
    description: 'Columns this takes up inside a grid. Applies from tablet up unless a phone value is set.',
    options: [
      ...Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) })),
      { value: 'full', label: 'Full width' }
    ]
  },
  {
    id: 'rowSpan',
    label: 'Row span',
    group: 'layout',
    kind: 'enum',
    advanced: true,
    description: 'Rows this takes up inside a grid, for a tall featured card. Applies from tablet up unless a phone value is set.',
    options: Array.from({ length: MAX_ROW_SPAN }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }))
  },
  {
    id: 'alignSelf',
    label: 'Align self',
    group: 'layout',
    kind: 'enum',
    advanced: true,
    description: 'Overrides how its parent aligns this one item.',
    options: [
      { value: 'auto', label: 'Auto' },
      { value: 'start', label: 'Start' },
      { value: 'center', label: 'Center' },
      { value: 'end', label: 'End' },
      { value: 'stretch', label: 'Stretch' }
    ]
  },
  {
    id: 'flexGrow',
    label: 'Grow',
    group: 'layout',
    kind: 'number',
    min: 0,
    max: 12,
    step: 1,
    advanced: true,
    description: 'How much of the spare room in a stack this takes.'
  },
  {
    id: 'flexShrink',
    label: 'Shrink',
    group: 'layout',
    kind: 'number',
    min: 0,
    max: 12,
    step: 1,
    advanced: true,
    description: 'How much this gives up when a stack runs out of room.'
  },
  {
    id: 'paddingBlock',
    label: 'Vertical padding',
    description: 'Space inside, above and below the content.',
    group: 'spacing',
    kind: 'length',
    tokenGroup: 'space',
    placeholder: '64px'
  },
  {
    id: 'paddingInline',
    label: 'Side padding',
    description: 'Space inside, left and right of the content.',
    group: 'spacing',
    kind: 'length',
    tokenGroup: ['space', 'container'],
    containerTokens: GUTTER_ONLY,
    placeholder: '24px'
  },
  edge('paddingBlockStart', 'Padding top', 'spacing', 'length', 'space', '64px'),
  edge('paddingBlockEnd', 'Padding bottom', 'spacing', 'length', 'space', '64px'),
  edge('paddingInlineStart', 'Padding left', 'spacing', 'length', ['space', 'container'], '24px', GUTTER_ONLY),
  edge('paddingInlineEnd', 'Padding right', 'spacing', 'length', ['space', 'container'], '24px', GUTTER_ONLY),
  { id: 'marginBlockStart', label: 'Space above', group: 'spacing', kind: 'length', tokenGroup: 'space', placeholder: '0' },
  { id: 'marginBlockEnd', label: 'Space below', group: 'spacing', kind: 'length', tokenGroup: 'space', placeholder: '0' },
  edge('marginInlineStart', 'Space left', 'spacing', 'length', 'space', '0'),
  edge('marginInlineEnd', 'Space right', 'spacing', 'length', 'space', '0'),
  {
    id: 'width',
    label: 'Width',
    group: 'size',
    kind: 'length',
    options: [
      { value: 'fill', label: 'Fill' },
      { value: 'fit', label: 'Fit content' },
      { value: 'auto', label: 'Auto' }
    ],
    placeholder: 'fill'
  },
  {
    id: 'maxWidth',
    label: 'Max width',
    group: 'size',
    kind: 'length',
    tokenGroup: ['container', 'space'],
    // The menu offers the page widths only: the spacing sizes and the gutter are for padding and gaps.
    menuHides: ['space', 'container.gutter'],
    placeholder: '1200px'
  },
  {
    id: 'minWidth',
    label: 'Min width',
    group: 'size',
    kind: 'length',
    tokenGroup: 'space',
    fieldFirst: true,
    placeholder: '0',
    advanced: true
  },
  {
    id: 'height',
    label: 'Height',
    group: 'size',
    kind: 'length',
    tokenGroup: 'space',
    fieldFirst: true,
    placeholder: 'auto',
    advanced: true
  },
  { id: 'minHeight', label: 'Min height', group: 'size', kind: 'length', tokenGroup: 'space', fieldFirst: true, placeholder: '0' },
  {
    id: 'maxHeight',
    label: 'Max height',
    group: 'size',
    kind: 'length',
    tokenGroup: 'space',
    fieldFirst: true,
    placeholder: '480px',
    advanced: true
  },
  {
    id: 'marginInline',
    label: 'Placement',
    description: 'Where it sits horizontally when narrower than its container.',
    group: 'size',
    kind: 'enum',
    options: [
      { value: 'auto', label: 'Centered' },
      { value: '0', label: 'Start' }
    ]
  },
  {
    id: 'aspectRatio',
    label: 'Aspect ratio',
    group: 'size',
    kind: 'ratio',
    options: [
      { value: 'auto', label: 'Auto' },
      { value: '2.39/1', label: 'Cinema 2.39:1' },
      { value: '2/1', label: '2:1' },
      { value: '16/9', label: '16:9' },
      { value: '3/2', label: '3:2' },
      { value: '4/3', label: '4:3' },
      { value: '1/1', label: 'Square' },
      { value: '4/5', label: 'Portrait 4:5' },
      { value: '3/4', label: 'Portrait 3:4' },
      { value: '2/3', label: 'Portrait 2:3' },
      { value: '9/16', label: 'Portrait 9:16' }
    ]
  },
  {
    id: 'objectFit',
    label: 'Image fit',
    group: 'size',
    kind: 'enum',
    options: [
      { value: 'cover', label: 'Cover' },
      { value: 'contain', label: 'Contain' },
      { value: 'fill', label: 'Stretch' },
      { value: 'none', label: 'Original size' },
      { value: 'scale-down', label: 'Scale down' }
    ]
  },
  {
    id: 'objectPosition',
    label: 'Image focus',
    group: 'size',
    kind: 'focus',
    description: 'Which part stays in view when the image is cropped: a keyword, or "X% Y%" across and down the picture.',
    options: [
      { value: 'top', label: 'Top' },
      { value: 'center', label: 'Center' },
      { value: 'bottom', label: 'Bottom' },
      { value: 'left', label: 'Left' },
      { value: 'right', label: 'Right' }
    ]
  },
  {
    id: 'overflow',
    label: 'Overflow',
    group: 'size',
    kind: 'enum',
    advanced: true,
    description: 'Clip lets rounded corners cut off what sits inside them.',
    options: [
      { value: 'visible', label: 'Visible' },
      { value: 'hidden', label: 'Hidden' },
      { value: 'clip', label: 'Clip' }
    ]
  },
  { id: 'textStyle', label: 'Text style', group: 'typography', kind: 'textStyle', tokenGroup: 'text' },
  { id: 'fontFamily', label: 'Font', group: 'typography', kind: 'font', tokenGroup: 'font' },
  { id: 'fontSize', label: 'Size', group: 'typography', kind: 'length', tokenMetric: 'size', placeholder: '1rem' },
  {
    id: 'fontWeight',
    label: 'Weight',
    group: 'typography',
    kind: 'enum',
    options: [
      { value: '100', label: 'Thin' },
      { value: '200', label: 'Extra light' },
      { value: '300', label: 'Light' },
      { value: '400', label: 'Regular' },
      { value: '500', label: 'Medium' },
      { value: '600', label: 'Semibold' },
      { value: '700', label: 'Bold' },
      { value: '800', label: 'Extra bold' },
      { value: '900', label: 'Black' }
    ]
  },
  {
    id: 'fontStyle',
    label: 'Style',
    group: 'typography',
    kind: 'enum',
    advanced: true,
    options: [
      { value: 'normal', label: 'Normal' },
      { value: 'italic', label: 'Italic' }
    ]
  },
  {
    id: 'textTransform',
    label: 'Capitals',
    group: 'typography',
    kind: 'enum',
    advanced: true,
    options: [
      { value: 'none', label: 'As typed' },
      { value: 'uppercase', label: 'UPPERCASE' },
      { value: 'lowercase', label: 'lowercase' },
      { value: 'capitalize', label: 'Capitalize' }
    ]
  },
  { id: 'lineHeight', label: 'Line height', group: 'typography', kind: 'length', tokenMetric: 'line-height', placeholder: '1.5' },
  { id: 'letterSpacing', label: 'Letter spacing', group: 'typography', kind: 'length', tokenMetric: 'tracking', placeholder: '0em' },
  {
    id: 'textDecorationLine',
    label: 'Text decoration',
    group: 'typography',
    kind: 'enum',
    advanced: true,
    options: [
      { value: 'none', label: 'None' },
      { value: 'underline', label: 'Underline' },
      { value: 'overline', label: 'Overline' },
      { value: 'line-through', label: 'Line through' },
      { value: 'underline overline', label: 'Underline and overline' },
      { value: 'underline line-through', label: 'Underline and line through' },
      { value: 'overline line-through', label: 'Overline and line through' },
      { value: 'underline overline line-through', label: 'All three lines' }
    ]
  },
  {
    id: 'textDecorationStyle',
    label: 'Decoration style',
    group: 'typography',
    kind: 'enum',
    advanced: true,
    options: [
      { value: 'solid', label: 'Solid' },
      { value: 'double', label: 'Double' },
      { value: 'dotted', label: 'Dotted' },
      { value: 'dashed', label: 'Dashed' },
      { value: 'wavy', label: 'Wavy' }
    ]
  },
  {
    id: 'textDecorationThickness',
    label: 'Decoration thickness',
    group: 'typography',
    kind: 'length',
    advanced: true,
    placeholder: '2px',
    options: [
      { value: 'auto', label: 'Automatic' },
      { value: 'from-font', label: 'From the font' }
    ],
    description: 'How thick the line is: auto, from-font, a length in px, rem or em, or a percentage of the text size.'
  },
  { id: 'textDecorationColor', label: 'Decoration color', group: 'typography', kind: 'color', tokenGroup: 'color', advanced: true },
  {
    id: 'textDecorationSkipInk',
    label: 'Skip descenders',
    group: 'typography',
    kind: 'enum',
    advanced: true,
    description: 'Whether an underline or overline breaks around the letters it would cross, such as g and y.',
    options: [
      { value: 'auto', label: 'Break around letters' },
      { value: 'none', label: 'Run straight through' }
    ]
  },
  {
    id: 'textShadow',
    label: 'Text shadow',
    group: 'typography',
    kind: 'textShadow',
    advanced: true,
    description: 'Shadows behind the letters, the first on top. A state or a size with its own list replaces the whole list.'
  },
  {
    id: 'truncate',
    label: 'Cut off long text',
    group: 'typography',
    kind: 'enum',
    advanced: true,
    description:
      'Keeps the text on one line and ends it with an ellipsis where it runs out of room: the width of what holds it, or a width set on it.',
    options: [
      { value: 'ellipsis', label: 'One line with an ellipsis' },
      { value: 'none', label: 'Show it all' }
    ]
  },
  {
    id: 'whiteSpace',
    label: 'Line wrapping',
    group: 'typography',
    kind: 'enum',
    advanced: true,
    options: [
      { value: 'normal', label: 'Wrap' },
      { value: 'nowrap', label: 'Keep on one line' },
      { value: 'pre', label: 'Keep spaces, no wrapping' },
      { value: 'pre-wrap', label: 'Keep spaces and wrap' },
      { value: 'pre-line', label: 'Keep line breaks' },
      { value: 'break-spaces', label: 'Keep and break spaces' }
    ]
  },
  {
    id: 'wordBreak',
    label: 'Word breaking',
    group: 'typography',
    kind: 'enum',
    advanced: true,
    options: [
      { value: 'normal', label: 'Between words' },
      { value: 'break-all', label: 'Anywhere in a word' },
      { value: 'keep-all', label: 'Never split CJK text' }
    ]
  },
  {
    id: 'overflowWrap',
    label: 'Long words',
    group: 'typography',
    kind: 'enum',
    advanced: true,
    description: 'What a word or address too long for its line does.',
    options: [
      { value: 'normal', label: 'Run past the edge' },
      { value: 'break-word', label: 'Break to fit' },
      { value: 'anywhere', label: 'Break to fit and shrink' }
    ]
  },
  {
    id: 'fontFeatureSettings',
    label: 'OpenType features',
    group: 'typography',
    kind: 'fontFeatures',
    advanced: true,
    placeholder: '"tnum" 1, "liga" 0',
    description: 'Features of the font, such as tabular figures, small capitals, ligatures and stylistic sets.'
  },
  {
    id: 'fontVariationSettings',
    label: 'Variable axes',
    group: 'typography',
    kind: 'fontVariations',
    advanced: true,
    placeholder: '"opsz" 32, "wdth" 90',
    description: 'Where a variable font sits on its axes beside weight, such as width, optical size and slant.'
  },
  {
    id: 'textAlign',
    label: 'Alignment',
    group: 'typography',
    kind: 'enum',
    options: [
      { value: 'start', label: 'Left' },
      { value: 'center', label: 'Center' },
      { value: 'end', label: 'Right' }
    ]
  },
  // CSS multi-column layout: one box's content flowing down several columns, apart from a grid's columns of boxes.
  {
    id: 'columnCount',
    label: 'Text columns',
    group: 'multicol',
    kind: 'enum',
    advanced: true,
    description:
      'Flows the content of this box down several columns, like a magazine page. With a Column width too, this is the most columns there can be. Set 1 for one size to keep it a single column there. Needs Layout set to Flow.',
    options: [{ value: 'auto', label: 'Auto' }, ...Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }))]
  },
  {
    id: 'columnWidth',
    label: 'Column width',
    group: 'multicol',
    kind: 'length',
    advanced: true,
    placeholder: '18rem',
    options: [{ value: 'auto', label: 'Auto' }],
    description:
      'The narrowest a text column should get: as many as fit are made, so narrow screens drop to one on their own. Needs Layout set to Flow.'
  },
  {
    id: 'columnRuleStyle',
    label: 'Column rule',
    group: 'multicol',
    kind: 'enum',
    advanced: true,
    description: 'A line drawn down the middle of each gap between text columns.',
    options: [
      { value: 'none', label: 'None' },
      { value: 'solid', label: 'Solid' },
      { value: 'dashed', label: 'Dashed' },
      { value: 'dotted', label: 'Dotted' },
      { value: 'double', label: 'Double' }
    ]
  },
  { id: 'columnRuleWidth', label: 'Rule width', group: 'multicol', kind: 'length', advanced: true, placeholder: '1px' },
  { id: 'columnRuleColor', label: 'Rule color', group: 'multicol', kind: 'color', tokenGroup: 'color', advanced: true },
  {
    id: 'multicolSpan',
    label: 'Span columns',
    group: 'multicol',
    kind: 'enum',
    advanced: true,
    description:
      'Lets a heading or block inside a box with text columns run across all of them: the text above is balanced over the columns, and carries on below.',
    options: [
      { value: 'none', label: 'One column' },
      { value: 'all', label: 'All columns' }
    ]
  },
  { id: 'color', label: 'Text color', group: 'appearance', kind: 'color', tokenGroup: 'color' },
  {
    id: 'background',
    label: 'Background',
    description: 'A color, or a linear-, radial- or conic-gradient(). A Site styles color can be made see-through.',
    group: 'appearance',
    kind: 'color',
    tokenGroup: 'color'
  },
  {
    id: 'backgroundImage',
    label: 'Background layers',
    group: 'appearance',
    kind: 'media',
    description:
      'Pictures from the library, gradients and colors behind the content, the top layer first. A picture fills the box (cropped around its focus), shows whole, or keeps its own size, repeating across, down, both ways or not at all, and can stay put as the page scrolls. A color or gradient over a picture keeps text on top readable. The background color shows wherever no layer reaches.'
  },
  {
    id: 'backgroundClip',
    label: 'Background clip',
    group: 'appearance',
    kind: 'enum',
    advanced: true,
    description:
      'Where the background color and layers are drawn: the whole box, inside the border, the content alone, or only inside the letters of the text, for a gradient headline. Text shows its background through the letters, so give it one.',
    options: [
      { value: 'border-box', label: 'Whole box' },
      { value: 'padding-box', label: 'Inside the border' },
      { value: 'content-box', label: 'Content only' },
      { value: 'text', label: 'Text' }
    ]
  },
  { id: 'border', label: 'Border', group: 'appearance', kind: 'border', tokenGroup: 'border' },
  edge('borderBlockStart', 'Border top', 'appearance', 'border', 'border', '1px solid #ddd'),
  edge('borderBlockEnd', 'Border bottom', 'appearance', 'border', 'border', '1px solid #ddd'),
  edge('borderInlineStart', 'Border left', 'appearance', 'border', 'border', '1px solid #ddd'),
  edge('borderInlineEnd', 'Border right', 'appearance', 'border', 'border', '1px solid #ddd'),
  // Corner radius and each corner's own are typed straight into their fields, which show the value rather than "Custom"
  // (#6836); their site styles are on each field's connect button.
  { id: 'radius', label: 'Corner radius', group: 'appearance', kind: 'length', tokenGroup: 'radius', placeholder: '8px', fieldFirst: true },
  { ...edge('radiusStartStart', 'Top left corner', 'appearance', 'length', 'radius', '8px'), fieldFirst: true },
  { ...edge('radiusStartEnd', 'Top right corner', 'appearance', 'length', 'radius', '8px'), fieldFirst: true },
  { ...edge('radiusEndStart', 'Bottom left corner', 'appearance', 'length', 'radius', '8px'), fieldFirst: true },
  { ...edge('radiusEndEnd', 'Bottom right corner', 'appearance', 'length', 'radius', '8px'), fieldFirst: true },
  { id: 'shadow', label: 'Shadow', group: 'appearance', kind: 'shadow', tokenGroup: 'shadow', options: [{ value: 'none', label: 'None' }] },
  { id: 'opacity', label: 'Opacity', group: 'appearance', kind: 'number', min: 0, max: 1, step: 0.05 },
  {
    id: 'backdropBlur',
    label: 'Backdrop blur',
    group: 'appearance',
    kind: 'length',
    advanced: true,
    placeholder: '12px',
    description: `Blurs what shows through a see-through background, for frosted glass: pair it with a background at less than full strength. 0 or one length in px, rem or em, at most ${BLUR_LIMITS.px}px.`,
    options: [
      { value: '0', label: 'None' },
      { value: '4px', label: 'Light' },
      { value: '12px', label: 'Frosted' },
      { value: '24px', label: 'Heavy' }
    ]
  },
  {
    id: 'filter',
    label: 'Filter',
    group: 'appearance',
    kind: 'filter',
    advanced: true,
    description:
      'Changes how it is drawn: blur, brightness, contrast, grayscale, saturation, sepia, hue rotation and drop shadows, applied in order. A state or a size with its own list replaces the whole list.'
  },
  {
    id: 'clipPath',
    label: 'Clip shape',
    group: 'appearance',
    kind: 'clipPath',
    advanced: true,
    placeholder: 'circle(50% at 50% 50%)',
    description:
      'Masks it to a shape, such as a circle, an ellipse, a rounded inset, an arch, a diagonal edge or a polygon of your own, cutting off whatever falls outside, its shadow and border included. Every size and position is a percentage of its own box, so the shape grows and shrinks with it. None turns off a shape set at another size.'
  },
  {
    id: 'mixBlendMode',
    label: 'Blend mode',
    group: 'appearance',
    kind: 'enum',
    advanced: true,
    description: 'How its colors mix with what is behind it.',
    options: BLEND_MODES.map((value) => ({ value, label: value.replace(/^./, (c) => c.toUpperCase()).replace(/-/g, ' ') }))
  },
  {
    id: 'outlineStyle',
    label: 'Outline style',
    group: 'appearance',
    kind: 'enum',
    advanced: true,
    description:
      'A line around it that takes no room, such as a keyboard focus ring. None also removes the ring the theme draws on focus, so give focus another one.',
    options: [
      { value: 'none', label: 'None' },
      { value: 'solid', label: 'Solid' },
      { value: 'dashed', label: 'Dashed' },
      { value: 'dotted', label: 'Dotted' },
      { value: 'double', label: 'Double' }
    ]
  },
  {
    id: 'outlineWidth',
    label: 'Outline width',
    group: 'appearance',
    kind: 'length',
    advanced: true,
    placeholder: '2px',
    description: `How thick the outline is: 0 or a length in px, rem or em, at most ${OUTLINE_LIMITS.px}px.`
  },
  {
    id: 'outlineOffset',
    label: 'Outline offset',
    group: 'appearance',
    kind: 'length',
    advanced: true,
    placeholder: '2px',
    description: `The gap between its edge and the outline: a length in px, rem or em, negative to draw inside, at most ${OUTLINE_LIMITS.px}px either way.`
  },
  { id: 'outlineColor', label: 'Outline color', group: 'appearance', kind: 'color', tokenGroup: 'color', advanced: true },
  {
    id: 'underlineReveal',
    label: 'Drawn underline',
    group: 'appearance',
    kind: 'enum',
    advanced: true,
    description:
      "A text link's underline drawn as a line that grows across it, in place of the usual underline: hidden at rest and shown on hover and focus draws it in. With Animate changes set to Colors, or to colors, shadow, movement, opacity and filter, it draws over the duration; for visitors who ask for reduced motion it appears at once.",
    options: [
      { value: 'hidden', label: 'Ready, not drawn' },
      { value: 'shown', label: 'Drawn' }
    ]
  },
  {
    id: 'cursor',
    label: 'Cursor',
    group: 'appearance',
    kind: 'enum',
    advanced: true,
    description:
      'The mouse pointer shown over it, such as a pointing hand for something clickable or a hand that grabs for something to drag.',
    options: CURSORS.map(({ value, label }) => ({ value, label }))
  },
  {
    id: 'pointerEvents',
    label: 'Pointer events',
    group: 'appearance',
    kind: 'enum',
    advanced: true,
    description:
      'None lets clicks, taps and hovers pass through it to whatever is behind, for a decorative layer over other content or something switched off. It stays selectable in Edit; Preview and the website apply it.',
    options: [
      { value: 'auto', label: 'Auto' },
      { value: 'none', label: 'None' }
    ]
  },
  {
    id: 'position',
    label: 'Position',
    group: 'position',
    kind: 'enum',
    description:
      'Sticky keeps it in view while scrolling; absolute places it inside the nearest positioned parent; fixed holds it in one place on the screen while the page scrolls.',
    options: [
      { value: 'static', label: 'Normal' },
      { value: 'relative', label: 'Relative' },
      { value: 'sticky', label: 'Sticky' },
      { value: 'absolute', label: 'Absolute' },
      { value: 'fixed', label: 'Fixed' }
    ]
  },
  insetSide('top', 'Top offset'),
  insetSide('right', 'Right offset'),
  insetSide('bottom', 'Bottom offset'),
  insetSide('left', 'Left offset'),
  {
    id: 'zIndex',
    label: 'Layer',
    group: 'position',
    kind: 'number',
    min: -1,
    max: 100,
    step: 1,
    integer: true,
    description: 'Higher layers sit in front.'
  },
  {
    id: 'float',
    label: 'Float',
    group: 'position',
    kind: 'enum',
    advanced: true,
    description:
      'Left or right moves it to that side and wraps the text after it around it, as a picture in an article. Items of a grid, stack or row do not float.',
    options: [
      { value: 'none', label: 'None' },
      { value: 'left', label: 'Left' },
      { value: 'right', label: 'Right' }
    ]
  },
  {
    id: 'clear',
    label: 'Clear',
    group: 'position',
    kind: 'enum',
    advanced: true,
    description: 'Moves it below what floats before it on the left, the right or both sides, instead of wrapping around it.',
    options: [
      { value: 'none', label: 'None' },
      { value: 'left', label: 'Left' },
      { value: 'right', label: 'Right' },
      { value: 'both', label: 'Both sides' }
    ]
  },
  {
    id: 'translateX',
    // A spacing size whose value is a shift within the limits (linkedValueError): never a property, which a placement
    // could point at any spacing size.
    tokenGroup: 'space',
    fieldFirst: true,
    label: 'Shift sideways',
    group: 'motion',
    kind: 'length',
    advanced: true,
    placeholder: '8px',
    description: `Moves it without moving anything around it: a length in px, rem or em, or a % of its own width. Negative moves it left. At most ${TRANSLATE_LIMITS.px}px.${INLINE_NOTE}`
  },
  {
    id: 'translateY',
    // A spacing size whose value is a shift within the limits (linkedValueError): never a property, which a placement
    // could point at any spacing size.
    tokenGroup: 'space',
    fieldFirst: true,
    label: 'Shift up or down',
    group: 'motion',
    kind: 'length',
    advanced: true,
    placeholder: '-4px',
    description: `Moves it without moving anything around it: a length in px, rem or em, or a % of its own height. Negative lifts it up. At most ${TRANSLATE_LIMITS.px}px.${INLINE_NOTE}`
  },
  {
    id: 'scale',
    label: 'Scale',
    group: 'motion',
    kind: 'number',
    min: 0,
    max: 3,
    step: 0.01,
    advanced: true,
    description: `Its size as drawn, without moving anything around it: 1 is its own size, 1.05 is 5% larger.${INLINE_NOTE}`
  },
  {
    id: 'rotate',
    label: 'Rotate',
    group: 'motion',
    kind: 'number',
    min: -360,
    max: 360,
    step: 1,
    unit: 'deg',
    advanced: true,
    description: `Degrees clockwise; negative turns it the other way.${INLINE_NOTE}`
  },
  {
    id: 'transform',
    label: 'Transforms',
    group: 'motion',
    kind: 'transform',
    advanced: true,
    description: `Moves, scales, rotates and skews it in turn, in two or three dimensions, without moving anything around it. Perspective gives a turn about X or Y its depth.${INLINE_NOTE}`
  },
  {
    id: 'transformOrigin',
    label: 'Transform origin',
    group: 'motion',
    kind: 'origin',
    advanced: true,
    placeholder: '50% 50%',
    description: 'The point it rotates, scales and skews around, across and down its own box.'
  },
  {
    id: 'backfaceVisibility',
    label: 'Back face',
    group: 'motion',
    kind: 'enum',
    advanced: true,
    placeholder: 'visible',
    description: 'Hidden makes it disappear while it is turned away from the viewer, as the back of a flipping card.',
    options: [
      { value: 'visible', label: 'Visible' },
      { value: 'hidden', label: 'Hidden' }
    ]
  },
  {
    id: 'perspective',
    label: 'Children perspective',
    group: 'motion',
    kind: 'length',
    advanced: true,
    placeholder: '800px',
    options: [{ value: 'none', label: 'None' }],
    description:
      'How far the viewer stands from what sits inside it, so children turned in 3D share one depth: smaller is deeper. 0 is none.'
  },
  {
    id: 'perspectiveOrigin',
    label: 'Children perspective origin',
    group: 'motion',
    kind: 'origin',
    advanced: true,
    placeholder: '50% 50%',
    description: 'Where the viewer looks from at the children, across and down this box.'
  },
  {
    id: 'transition',
    label: 'Animate changes',
    group: 'motion',
    kind: 'transition',
    advanced: true,
    description:
      'Which changes (on hover, say) ease in instead of jumping: a list of properties, each with its own duration, delay and easing, written in order. Visitors who ask for reduced motion see them jump.',
    options: [
      { value: 'none', label: 'None' },
      { value: 'colors', label: 'Colors' },
      { value: 'shadow', label: 'Shadow' },
      { value: 'transform', label: 'Shift, scale and rotate' },
      { value: 'opacity', label: 'Opacity' },
      { value: 'filter', label: 'Filter' },
      { value: 'common', label: 'Colors, shadow, movement, opacity and filter' }
    ]
  },
  {
    id: 'transitionDuration',
    label: 'Duration',
    group: 'motion',
    kind: 'number',
    min: 0,
    max: 3000,
    step: 50,
    integer: true,
    unit: 'ms',
    advanced: true,
    description: 'How long a change takes, in milliseconds.'
  },
  {
    id: 'transitionEasing',
    label: 'Easing',
    group: 'motion',
    kind: 'easing',
    advanced: true,
    description: 'How a change speeds up and slows down.',
    options: [
      { value: 'ease', label: 'Ease' },
      { value: 'ease-out', label: 'Ease out' },
      { value: 'ease-in', label: 'Ease in' },
      { value: 'ease-in-out', label: 'Ease in and out' },
      { value: 'linear', label: 'Linear' },
      { value: 'smooth', label: 'Smooth' },
      { value: 'overshoot', label: 'Overshoot' },
      { value: 'spring-snappy', label: 'Snappy spring' },
      { value: 'spring-bouncy', label: 'Bouncy spring' }
    ]
  },
  {
    id: 'parallax',
    label: 'Parallax',
    group: 'motion',
    kind: 'enum',
    advanced: true,
    description: PARALLAX_HELP,
    options: [
      { value: 'none', label: 'None' },
      { value: 'subtle', label: 'Subtle' },
      { value: 'standard', label: 'Standard' }
    ]
  },
  { id: 'hidden', label: 'Hidden', group: 'visibility', kind: 'boolean' },
  {
    id: 'customCss',
    label: 'Custom CSS',
    group: 'custom',
    kind: 'css',
    advanced: true,
    placeholder: 'text-wrap: balance; isolation: isolate',
    description: 'Extra property declarations for this element only. No selectors, at-rules, url() or comments.'
  }
];

export const STYLE_PROP_MAP: Record<string, StylePropDef> = Object.fromEntries(STYLE_PROPS.map((p) => [p.id, p]));

/**
 * The Inspector's own names for style controls: where the shared label would repeat its group's heading, and where it
 * names only one of the control's answers (Hidden, whose control offers Visible and Hidden).
 */
export const STYLE_CONTROL_LABELS: Record<string, string> = {
  layout: 'Arrange',
  fontSize: 'Text size',
  customCss: 'Extra CSS',
  hidden: 'Visibility',
  // A side named as the corners are, its place first: "Top border" beside "Top right corner".
  borderBlockStart: 'Top border',
  borderBlockEnd: 'Bottom border',
  borderInlineStart: 'Left border',
  borderInlineEnd: 'Right border'
};
/** A style control as the Inspector names it: its own name, else the shared label, else its ID. */
export const styleControlLabel = (id: string): string =>
  Object.hasOwn(STYLE_CONTROL_LABELS, id) ? STYLE_CONTROL_LABELS[id] : Object.hasOwn(STYLE_PROP_MAP, id) ? STYLE_PROP_MAP[id].label : id;

/**
 * Appearance a state never changes: a clip shape changes where the element can be hovered or pressed, so a shape set on
 * hover could take the pointer off it and flicker, and it can cut away a focus ring.
 */
const RESTING_ONLY_APPEARANCE = new Set(['clipPath']);
/** The text effects a state may change beside appearance: none of them moves anything. */
const TEXT_STATE_PROPS = new Set([
  'textDecorationLine',
  'textDecorationStyle',
  'textDecorationThickness',
  'textDecorationColor',
  'textDecorationSkipInk',
  'textShadow'
]);
/**
 * The style properties a rule for an interactive state (hover, focus, pressed, selected) may set: how the element looks (its
 * colors, background, borders, corners, shadow, opacity and backdrop blur, and its text decoration and shadow), never its layout, size or visibility, which
 * would move what is around it, or the transition that animates the change (that belongs on its resting style).
 */
export const STATE_STYLE_PROPS: readonly string[] = STYLE_PROPS.filter(
  (p) => TEXT_STATE_PROPS.has(p.id) || (p.group === 'appearance' && !RESTING_ONLY_APPEARANCE.has(p.id))
).map((p) => p.id);
/**
 * What an element's own hover and keyboard focus may set besides: a shift or scale, which moves the element as drawn
 * and nothing around it (a card lifted on hover, a picture zoomed). A press keeps to how it looks.
 */
export const OWN_STATE_MOTION_PROPS: readonly string[] = ['translateX', 'translateY', 'scale', 'transform'];
/**
 * What a group state (the group around it hovered or focused) may set besides: a shift, scale or turn, which moves the
 * element as drawn and nothing around it (a card's arrow nudged along). Where it turns and scales from, and how the
 * change is animated, stay on the resting style.
 */
export const GROUP_STATE_EXTRA_PROPS: readonly string[] = ['translateX', 'translateY', 'scale', 'rotate', 'transform'];
export const GROUP_STATE_STYLE_PROPS: readonly string[] = [...STATE_STYLE_PROPS, ...GROUP_STATE_EXTRA_PROPS];
const HOVER_FOCUS_STYLE_PROPS: readonly string[] = [...STATE_STYLE_PROPS, ...OWN_STATE_MOTION_PROPS];
const STATE_STYLE_PROP_SET = new Set(STATE_STYLE_PROPS);
const HOVER_FOCUS_STYLE_PROP_SET = new Set(HOVER_FOCUS_STYLE_PROPS);
const GROUP_STATE_STYLE_PROP_SET = new Set(GROUP_STATE_STYLE_PROPS);
/** The properties a rule for `state` may set; with no state, those any state may (a group state's). */
export const stateStyleProps = (state?: StyleState | null): readonly string[] =>
  state === 'hover' || state === 'focus'
    ? HOVER_FOCUS_STYLE_PROPS
    : state === 'active' || state === 'selected'
      ? STATE_STYLE_PROPS
      : GROUP_STATE_STYLE_PROPS;
/** Whether a rule for `state` may set `prop`. With no state: whether the element's own hover or focus may. */
export const isStateStyleProp = (prop: string, state?: StyleState | null): boolean =>
  (state === 'groupHover' || state === 'groupFocus'
    ? GROUP_STATE_STYLE_PROP_SET
    : state === 'active' || state === 'selected'
      ? STATE_STYLE_PROP_SET
      : HOVER_FOCUS_STYLE_PROP_SET
  ).has(prop);
/** Why a rule for `state` cannot set `prop`, or null when it can. */
export function stateStyleError(prop: string, state?: StyleState | null): string | null {
  if (isStateStyleProp(prop, state)) return null;
  const label = Object.hasOwn(STYLE_PROP_MAP, prop) ? STYLE_PROP_MAP[prop].label : prop;
  const names = (ids: readonly string[]) => ids.map((p) => STYLE_PROP_MAP[p].label.toLowerCase()).join(', ');
  if (state === 'groupHover' || state === 'groupFocus')
    return `${label} cannot change ${STATE_WORDS[state]}: a group state changes only ${names(GROUP_STATE_STYLE_PROPS)}. Set it on the resting style.`;
  // A turn is refused on the element's own state, and a shift or scale on its press or selection, but its group's can take them.
  const group = GROUP_STATE_STYLE_PROP_SET.has(prop) ? ' A group state (its card hovered or focused) can change it.' : '';
  if ((state === 'active' || state === 'selected') && HOVER_FOCUS_STYLE_PROP_SET.has(prop))
    return `${label} cannot change ${STATE_WORDS[state]}: a press or selection changes only ${names(STATE_STYLE_PROPS)}. Set it on hover or focus instead.${group}`;
  return `${label} cannot change on hover, focus, press or selection: hover and focus change only ${names(HOVER_FOCUS_STYLE_PROPS)}, a press or selection only ${names(STATE_STYLE_PROPS)}. Set it on the resting style.${group}`;
}
/** A list in words: "a, b and c". */
const inWords = (items: readonly string[]): string =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
/** What an element's own hover, focus, press or selection may style, in words for the agent's instructions. */
export const STATE_STYLE_WORDS: string = `${inWords(STATE_STYLE_PROPS.map((p) => STYLE_PROP_MAP[p].label.toLowerCase()))}; hover and focus may also shift, scale and transform it`;
/** The values an enum style property takes, for the agent's instructions: "ease, ease-out ... or overshoot", or with `last` ", " a plain list. */
export function styleOptionWords(id: string, last = ' or '): string {
  const values = (STYLE_PROP_MAP[id]?.options ?? []).map((o) => o.value);
  return values.length < 2 ? values.join('') : `${values.slice(0, -1).join(', ')}${last}${values[values.length - 1]}`;
}
/** Words for an interactive state, after a size ("on hover", "with keyboard focus", "while pressed"). */
export const STATE_WORDS: Record<StyleState, string> = {
  groupHover: 'while its group is hovered',
  groupFocus: 'while its group has focus',
  hover: 'on hover',
  selected: 'while selected',
  focus: 'with keyboard focus',
  active: 'while pressed'
};
/** Whether a set of styles holds any rule for an interactive state. */
export const hasStateStyles = (styles: ResponsiveStyles | undefined): boolean =>
  Object.keys(styles ?? {}).some((k) => !!parseStyleScopeKey(k)?.state);

/** The states an element of its own can be in besides hover: chosen (a tab, toggle or disclosure), keyboard focus, pressed. */
export const OWN_STATES: readonly StyleState[] = ['selected', 'focus', 'active'];
/**
 * Which of `OWN_STATES` can ever hold on a node of this kind (#4047), or undefined where that is not known (a
 * container, or anything else): a static heading, paragraph, unlinked picture, icon or divider is never chosen,
 * focused or pressed. Rich text keeps focus and pressed for the links it may hold (focus counts focus inside it); a
 * button or link keeps them, and is chosen only where it sets a UI state (a tab's `aria-selected`, a toggle's
 * `aria-pressed`, a disclosure's `aria-expanded`): never a Next or Previous button, which takes none of them.
 */
export function ownStatesOf(node: { kind: string; rich?: boolean; stateAction?: { op: string } }): StyleState[] | undefined {
  switch (node.kind) {
    case 'text':
      return node.rich ? ['focus', 'active'] : [];
    case 'image':
    case 'icon':
    case 'divider':
      return [];
    case 'link':
      return node.stateAction && node.stateAction.op !== 'next' && node.stateAction.op !== 'prev'
        ? ['selected', 'focus', 'active']
        : ['focus', 'active'];
    default:
      return undefined;
  }
}

/** What lays a box's content out in text columns (CSS multi-column), with Column gap between them. */
export const MULTICOL_PROPS: readonly string[] = ['columnCount', 'columnWidth', 'columnRuleStyle', 'columnRuleWidth', 'columnRuleColor'];

/** The style properties that do something on a node of this kind; undefined offers all of them. */
export function styleSetFor(node: { kind: string; rich?: boolean }): string[] | undefined {
  const margins = ['marginBlockStart', 'marginBlockEnd', 'marginInlineStart', 'marginInlineEnd'];
  const spacing = [
    ...margins,
    'paddingBlock',
    'paddingInline',
    'paddingBlockStart',
    'paddingBlockEnd',
    'paddingInlineStart',
    'paddingInlineEnd'
  ];
  const borders = ['border', 'borderBlockStart', 'borderBlockEnd', 'borderInlineStart', 'borderInlineEnd'];
  const outline = ['outlineStyle', 'outlineWidth', 'outlineOffset', 'outlineColor'];
  const effects = ['filter', 'mixBlendMode', ...outline, 'cursor', 'pointerEvents'];
  // A shape masks a picture or a box; text, links and icons have no box worth masking.
  const clip = ['clipPath'];
  const appearance = ['color', 'background', 'backgroundClip', ...borders, ...RADII, 'shadow', 'opacity', 'backdropBlur', ...effects];
  // A box that holds content can show a picture behind it.
  const boxAppearance = [
    'color',
    'background',
    'backgroundImage',
    'backgroundClip',
    ...borders,
    ...RADII,
    'shadow',
    'opacity',
    'backdropBlur',
    ...effects,
    ...clip
  ];
  // How an item sits inside a grid or stack parent.
  const child = ['gridArea', 'columnStart', 'columnSpan', 'rowSpan', 'alignSelf', 'flexGrow', 'flexShrink', 'order'];
  const placed = ['position', ...INSET_SIDES, 'zIndex', 'float', 'clear'];
  const motion = [
    'translateX',
    'translateY',
    'scale',
    'rotate',
    'transform',
    'transformOrigin',
    'backfaceVisibility',
    'transition',
    'transitionDuration',
    'transitionEasing'
  ];
  const end = [...motion, 'hidden', 'customCss'];
  // A picture that drifts inside its frame: an image's own crop, or a box's background image.
  const drifting = [...motion, 'parallax', 'hidden', 'customCss'];
  // Lines, shadows and how its words wrap or are cut off, on a block of text and a link (#4525).
  const textEffects = [
    'textDecorationLine',
    'textDecorationStyle',
    'textDecorationThickness',
    'textDecorationColor',
    'textDecorationSkipInk',
    'textShadow',
    'truncate',
    'whiteSpace',
    'wordBreak',
    'overflowWrap'
  ];
  switch (node.kind) {
    case 'text':
      return [
        'textStyle',
        'fontFamily',
        'fontSize',
        'fontWeight',
        'fontStyle',
        'textTransform',
        'lineHeight',
        'letterSpacing',
        'fontFeatureSettings',
        'fontVariationSettings',
        'textAlign',
        'maxWidth',
        // Rich text holds blocks of its own, so no one line of it can be cut off.
        ...textEffects.filter((p) => !node.rich || p !== 'truncate'),
        // Rich text holds paragraphs of its own to flow into columns; any block of text can span a box's columns.
        ...(node.rich ? [...MULTICOL_PROPS, 'columnGap'] : []),
        'multicolSpan',
        ...spacing,
        ...appearance,
        ...child,
        ...placed,
        ...end
      ];
    case 'image':
      return [
        'width',
        'maxWidth',
        'minWidth',
        'height',
        'maxHeight',
        'aspectRatio',
        'objectFit',
        'objectPosition',
        // Corner radius and Border together, so the box's shape is read and edited in one place (#6836).
        ...RADII,
        ...borders,
        'shadow',
        ...margins,
        'opacity',
        ...effects,
        ...clip,
        ...child,
        ...placed,
        ...drifting
      ];
    case 'link':
      // A button's label type, padding, edge and lift, as a theme section's button offers (#4175).
      return [
        'width',
        'minWidth',
        ...spacing,
        'textStyle',
        'fontFamily',
        'fontSize',
        'fontWeight',
        'textTransform',
        'letterSpacing',
        ...textEffects,
        'color',
        'background',
        ...borders,
        ...RADII,
        'shadow',
        'backdropBlur',
        ...effects,
        'underlineReveal',
        ...child,
        ...placed,
        ...end
      ];
    case 'icon':
      return ['color', 'fontSize', 'background', ...RADII, ...effects, ...margins, ...child, ...placed, ...end];
    case 'element':
      return [
        'layout',
        'columns',
        'gridTemplate',
        'gridTemplateRows',
        'gridAutoFlow',
        'gridAutoRows',
        'gridAutoColumns',
        'gridTemplateAreas',
        'containerType',
        'align',
        'justify',
        'wrap',
        'gap',
        'rowGap',
        'columnGap',
        ...MULTICOL_PROPS,
        'multicolSpan',
        ...child,
        ...spacing,
        'width',
        'minWidth',
        'maxWidth',
        'height',
        'minHeight',
        'maxHeight',
        'aspectRatio',
        'marginInline',
        'overflow',
        'textAlign',
        ...boxAppearance,
        ...placed,
        // A box's children can share one depth to turn in.
        'perspective',
        'perspectiveOrigin',
        ...drifting
      ];
    default:
      return undefined;
  }
}

/** What a part's controls are read from. A definition that does not say what or whose it is is no release section. */
type StyleControlsDef = Pick<ComponentDefinition, 'parts' | 'tree'> &
  Partial<Pick<ComponentDefinition, 'kind' | 'owner' | 'componentId' | 'provenance'>>;

/** A Section is the theme's `layout.section`, or a copy made from one (Make unique keeps the ID in its provenance). */
const isSection = (def: Partial<Pick<ComponentDefinition, 'componentId' | 'provenance'>>): boolean =>
  def.componentId === 'layout.section' || def.provenance?.componentId === 'layout.section';

/**
 * Whether the component's own code stacks this part, which no style says: a Section written in code lays its
 * Container out as a column, so text columns on it need Layout set to Flow first.
 */
export const partStacksInCode = (def: StyleControlsDef, partId: string): boolean =>
  def.kind === 'code' && isSection(def) && partId === 'container';

/**
 * Text columns are offered whatever a part's list names: on a box whose Layout may change (an element of a design, or
 * a Section's Container) and on a design's rich text; and spanning on a design whose whole self is text, a heading
 * that may be placed in a box with columns. Other code draws its own markup, and offers them only where its manifest lists them.
 */
function columned(list: string[], node: { kind: string; rich?: boolean } | undefined, partId: string, section: boolean): string[] {
  const text = node?.kind === 'text';
  const box = (section || node?.kind === 'element') && list.includes('layout');
  const add = [
    ...(box || (text && node.rich) ? ['columnGap', ...MULTICOL_PROPS] : []),
    ...(text && partId === 'root' ? ['multicolSpan'] : [])
  ];
  return [...list, ...add.filter((p) => !list.includes(p))];
}

/** The release sections, written in code, whose outer box is known to show a picture behind its content. */
const CODE_PHOTO_SECTIONS = ['layout.section', 'hero.centered'];

/**
 * The style controls a component part offers: the part's own list, plus Image focus on an image it lets authors
 * crop to an aspect ratio (and before it Image fit, on a release section's picture part, which its code always crops,
 * so the whole picture can show instead), and Background layers on a box whose background it lets authors change,
 * each followed by Parallax on a design's own image or box, which also offers Clip shape (see clipped). An image is an image node of a design, or any part of a
 * release section written in code that offers an aspect ratio: the release
 * crops only pictures that way. A box is an element of a design, or the whole of one of CODE_PHOTO_SECTIONS: no tree
 * says what other code draws. Derived rather than stored, so components already in a project offer them too.
 */
export function partStyleControls(def: StyleControlsDef, partId: string): string[] | undefined {
  const part = Object.hasOwn(def.parts, partId) ? def.parts[partId] : undefined;
  if (!part || !part.styleControls?.length) return part?.styleControls;
  const node = def.tree && Object.hasOwn(def.tree.nodes, part.nodeId) ? def.tree.nodes[part.nodeId] : undefined;
  const list = withTransforms(columned(withRadiusCorners(part.styleControls), node, partId, partId === 'container' && isSection(def)));
  const after = (list: string[], prop: string, add: string) => {
    const at = list.indexOf(prop);
    return at < 0 || list.includes(add) ? list : [...list.slice(0, at + 1), add, ...list.slice(at + 1)];
  };
  const release = def.kind === 'code' && def.owner === 'theme';
  const image = node?.kind === 'image' || (release && !node);
  const photoSection = partId === 'root' && release && CODE_PHOTO_SECTIONS.includes(def.componentId ?? '');
  // A release picture is cropped by its own code (object-fit: cover), so it also offers showing the whole picture.
  const fitted = release && image && partId !== 'root' ? after(list, 'aspectRatio', 'objectFit') : list;
  const ratioAt = fitted.indexOf('aspectRatio');
  const cropped = image
    ? after(fitted, ratioAt >= 0 && fitted[ratioAt + 1] === 'objectFit' ? 'objectFit' : 'aspectRatio', 'objectPosition')
    : fitted;
  const layered = node?.kind === 'element' || photoSection ? after(cropped, 'background', 'backgroundImage') : cropped;
  // A design's own box or text can cut its background to its letters, for a gradient headline (#4602).
  const pictured =
    node?.kind === 'element' || node?.kind === 'text'
      ? after(layered, layered.includes('backgroundImage') ? 'backgroundImage' : 'background', 'backgroundClip')
      : layered;
  // Parallax on a design's own cropped image or picture-backed box, which its markup frames (generator/parallax.ts);
  // code draws its own markup, and offers it only where its manifest lists it, for a part its code frames when told
  // to (`so_px`, see the generator's codeFrameKind).
  if (node?.kind === 'image') return clipped(list.includes('aspectRatio') ? after(pictured, 'objectPosition', 'parallax') : pictured);
  return node?.kind === 'element' ? clipped(after(pictured, 'backgroundImage', 'parallax')) : pictured;
}

/**
 * A part that offers a shift, scale or turn offers the transform stack after them too (#4600): it moves the part as
 * drawn the same way, in 3D as well, with the origin it turns about and whether its back shows, so a flip can be made.
 */
function withTransforms(list: string[]): string[] {
  const at = Math.max(...['translateX', 'translateY', 'scale', 'rotate', 'transform'].map((p) => list.lastIndexOf(p)));
  if (at < 0) return list;
  // With what a turn in 3D needs to read as one: where it turns about, and whether its back shows.
  const extra = ['transform', 'transformOrigin', 'backfaceVisibility'].filter((p) => !list.includes(p));
  return [...list.slice(0, at + 1), ...extra, ...list.slice(at + 1)];
}

/**
 * A design's own image or box offers Clip shape whatever its list names (#4523), after its opacity or shadow where it has
 * them: a shape masks any picture or box. Code draws its own markup, and offers it only where its manifest lists it.
 */
function clipped(list: string[]): string[] {
  if (list.includes('clipPath')) return list;
  const at = Math.max(list.lastIndexOf('opacity'), list.lastIndexOf('shadow'));
  return at < 0 ? [...list, 'clipPath'] : [...list.slice(0, at + 1), 'clipPath', ...list.slice(at + 1)];
}

/** What a code component's part offers when it names no controls of its own. */
const CODE_PART_CONTROLS = [
  'paddingBlock',
  'background',
  'color',
  'border',
  ...RADII,
  'shadow',
  'opacity',
  'backdropBlur',
  'filter',
  'mixBlendMode',
  'outlineStyle',
  'outlineWidth',
  'outlineOffset',
  'outlineColor',
  'cursor',
  'pointerEvents',
  'hidden'
];

/**
 * The style controls the inspector offers on one part of a placement: undefined offers every property, null means
 * the part takes no style changes there. A managed section's root always offers Hidden, so a section can be hidden
 * at some sizes whatever else its design lets change; so does each part of a code component that places the
 * override classes it is given (`codeStyled`). A managed section's other parts offer their own list.
 */
export function placementStyleControls(
  def: StyleControlsDef & Pick<ComponentDefinition, 'kind'>,
  partId: string,
  codeStyled: boolean
): string[] | undefined | null {
  if (partId !== 'root' && !Object.hasOwn(def.parts, partId)) return null;
  if (def.kind === 'code' && !codeStyled) return null;
  const list = partStyleControls(def, partId);
  if (def.kind === 'managed' && partId !== 'root') return list;
  return list ? [...new Set([...list, 'hidden'])] : def.kind === 'code' ? CODE_PART_CONTROLS : undefined;
}

/** The controls that arrange content in columns, in the order Column layout shows them. */
const COLUMN_CONTROLS = [
  'layout',
  'columns',
  'gridTemplate',
  'gridTemplateRows',
  'gridAutoFlow',
  'gridAutoRows',
  'gridAutoColumns',
  'gridTemplateAreas',
  'gap',
  'rowGap',
  'columnGap',
  'align',
  'justify',
  ...MULTICOL_PROPS
];

/**
 * A Section's Container, with the column controls it offers, so a placement's inspector can arrange the Section's
 * columns directly rather than through Parts. A Section is the theme's `layout.section`, or a copy made from one
 * (Make unique keeps the pack's component ID in its provenance), whose Container still holds its Content slot and lets
 * its layout change. Read from the installed definition, so a Section installed before Column sizes and the separate
 * gaps were offered offers what it has. Null for anything else: a slot another design holds is not its columns.
 */
export function columnLayoutPart(
  def: Pick<ComponentDefinition, 'kind' | 'componentId' | 'provenance' | 'parts' | 'tree' | 'slots'>
): { partId: string; controls: string[] } | null {
  const tree = def.kind === 'managed' ? def.tree : undefined;
  if (!isSection(def)) return null;
  const part = Object.hasOwn(def.parts, 'container') ? def.parts.container : undefined;
  if (!part) return null;
  if (tree) {
    const nodeOf = (id: string) => (Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined);
    const content = (id: string) => {
      const n = nodeOf(id);
      return n?.kind === 'slot' && n.slot === 'content';
    };
    const node = nodeOf(part.nodeId);
    if (node?.kind !== 'element' || !node.children.some(content)) return null;
  } else if (def.kind !== 'code' || !def.slots?.content) return null;
  const offered = offeredStyleProps(partStyleControls(def, 'container'));
  const controls = COLUMN_CONTROLS.filter((c) => offered.includes(c));
  return controls.includes('layout') ? { partId: 'container', controls } : null;
}

/** The property IDs a control list offers: an empty or missing list offers every one. */
export function offeredStyleProps(list: string[] | undefined): string[] {
  return list?.length ? list : STYLE_PROPS.map((p) => p.id);
}

export const STYLE_GROUP_LABELS: Record<StylePropDef['group'], string> = {
  layout: 'Layout',
  spacing: 'Spacing',
  size: 'Size',
  typography: 'Typography',
  multicol: 'Multi-column',
  appearance: 'Appearance',
  position: 'Position',
  motion: 'Transform and motion',
  visibility: 'Visibility',
  custom: 'Custom CSS'
};

const TEXT_METRIC_KEYS = ['family', 'size', 'lineHeight', 'weight', 'tracking'];

/**
 * The site style a stored value refers to as a whole, as tokens.css writes it: `{ token }`, or null for a value
 * of its own. For a text style (`group` 'text'), metrics with a stray `token` beside them (left by an older
 * version) are its own value, not a link. Edits only ever store exactly `{ token }`; this also reads what
 * older documents hold.
 */
export function linkOf(v: unknown, group?: TokenGroup): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  if (group === 'text' && TEXT_METRIC_KEYS.some((k) => k in v)) return null;
  const token = (v as { token?: unknown }).token;
  return typeof token === 'string' ? token : null;
}

export function tokenVar(tokenId: string): string {
  return `--so-${tokenId.replace(/[^a-zA-Z0-9]+/g, '-')}`;
}

/** The metrics tokens.css writes for a text style, each as its own variable (`--so-text-h1-size`). */
export const TEXT_VAR_SUFFIXES = ['family', 'size', 'line-height', 'weight', 'tracking', 'transform', 'features', 'variations'];

/** Every CSS variable tokens.css defines for these tokens: a text style as one variable per metric, any other as one. */
export function tokenVarNames(tokens: ReadonlyArray<{ id: string; group: string }>): Set<string> {
  const out = new Set<string>();
  for (const t of tokens) {
    const name = tokenVar(t.id);
    if (t.group === 'text') for (const k of TEXT_VAR_SUFFIXES) out.add(`${name}-${k}`);
    else out.add(name);
  }
  return out;
}

/** Wrap writes `flex-wrap`, which only a stack or row uses: a grid or a plain block ignores it. */
export const wrapApplies = (layouts: readonly unknown[]): boolean => layouts.some((l) => l === 'stack' || l === 'row');

/**
 * A managed design's rule that follows one of its component's site style properties: exactly `{ "$prop": name }`. A
 * strength, a field or another source beside it makes it no such rule.
 */
export function isStylePropRef(v: unknown): v is StylePropRef {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const keys = Object.keys(v);
  return (
    keys.length === 1 &&
    keys[0] === '$prop' &&
    typeof (v as { $prop?: unknown }).$prop === 'string' &&
    (v as { $prop: string }).$prop !== ''
  );
}

/** Whether any rule of these follows a component property. */
export function hasStylePropRef(rs: ResponsiveStyles | undefined): boolean {
  return (
    !!rs &&
    typeof rs === 'object' &&
    Object.values(rs).some((props) => !!props && typeof props === 'object' && Object.values(props).some(isStylePropRef))
  );
}

/**
 * The private CSS variable a design's element carries its placement's site style for a property in, which the
 * element's rules read, so each placement paints its own. Every character but a letter or a digit is written as its
 * code, so two property names never share a variable.
 */
export function stylePropVar(name: string): string {
  return `--_so-prop-${name.replace(/[^a-zA-Z0-9]/g, (c) => `_${c.charCodeAt(0).toString(16)}_`)}`;
}

/** The kinds of node a design's rule can follow a property on: those that render an element of their own. */
export const STYLE_BINDING_KINDS: ReadonlySet<string> = new Set(['element', 'text', 'image', 'link', 'icon', 'divider']);

/**
 * Why a style property cannot follow a component property of this schema, or null when it can: the property must pick
 * a site style the style property takes, whichever token of its group a placement chooses.
 */
export function stylePropBindingError(
  propId: string,
  name: string,
  schema: { type: string; label?: string; tokenGroup?: TokenGroup } | undefined
): string | null {
  const def = Object.hasOwn(STYLE_PROP_MAP, propId) ? STYLE_PROP_MAP[propId] : undefined;
  if (!def) return `Unknown style property "${propId}".`;
  const groups = def.tokenGroup === undefined ? [] : Array.isArray(def.tokenGroup) ? def.tokenGroup : [def.tokenGroup];
  // A text style writes several values, and a picture is a library image: neither is one site style's variable.
  if (!groups.length || def.kind === 'textStyle' || def.kind === 'media')
    return `${def.label} takes no site style, so it cannot follow a component property.`;
  // A shift is held within its limits, which a placement could take any spacing size past; an offset's value is checked
  // again as the stylesheet is written, which a property's variable would not pass.
  if (propId === 'translateX' || propId === 'translateY' || isInsetSide(propId))
    return `${def.label} takes only a site style set here, so it cannot follow a component property.`;
  if (!schema) return `The component has no property "${name}".`;
  const label = schema.label || name;
  if (schema.type !== 'token') return `${def.label} can only follow a site style property, and "${label}" is a ${schema.type} property.`;
  if (!schema.tokenGroup || !groups.includes(schema.tokenGroup))
    return `${def.label} takes a ${groups.join(' or ')} style, and "${label}" picks a ${schema.tokenGroup ?? 'different'} style.`;
  // A placement may choose any page width, which as padding would push the page sideways.
  if (def.containerTokens && schema.tokenGroup === 'container')
    return `${def.label} takes only ${def.containerTokens.join(' or ')} of the container styles, and "${label}" can pick any page width.`;
  return null;
}

/**
 * Why a rule of this design's node cannot follow the property it names, or null when it can: only the design's own
 * element, never a list, a slot or a nested placement, whose rules land on another component's elements. A design
 * converted to code is generated through the same check, so it takes the definition's properties, not its kind.
 */
export function styleBindingProblem(
  def: Pick<ComponentDefinition, 'properties'>,
  node: { kind: string } | undefined,
  propId: string,
  ref: StylePropRef
): string | null {
  if (!node || !STYLE_BINDING_KINDS.has(node.kind))
    return `Only an element of the design can follow a component property in its styles, not ${node?.kind === 'instance' ? 'a nested component' : `a ${node?.kind ?? 'missing node'}`}.`;
  return stylePropBindingError(propId, ref.$prop, Object.hasOwn(def.properties, ref.$prop) ? def.properties[ref.$prop] : undefined);
}

/** Whether a link paints its token at part strength: an alpha below 1. */
export const partStrength = (ref: StyleTokenRef): boolean => typeof ref.alpha === 'number' && ref.alpha < 1;

/**
 * A colour at part strength, as CSS: mixed with transparent, so 0.7 paints it at 70% (a colour already see-through
 * is made more so: half-transparent at 0.7 paints at 35%).
 */
export function colorAtStrength(color: string, alpha: number): string {
  return `color-mix(in srgb, ${color} ${Math.round(Math.min(1, Math.max(0, alpha)) * 10000) / 100}%, transparent)`;
}

/** A style's token link as CSS: the token's variable, mixed to its strength when below full. */
export function tokenRefCss(ref: StyleTokenRef): string {
  const css = `var(${tokenVar(ref.token)})`;
  return partStrength(ref) ? colorAtStrength(css, ref.alpha!) : css;
}

/**
 * A token link as stored: exactly `{ token }`, or `{ token, alpha }` when below full strength, token first, so equal
 * links compare equal. Anything else is returned as it is.
 */
export function canonicalStyleValue(v: StyleValue): StyleValue {
  if (isBackgroundImageValue(v)) return backgroundImageError(v, isScrim) ? v : canonicalBackgroundImage(v);
  if (isFilterValue(v)) return filterError(v, isStrictColor) ? v : canonicalFilter(v);
  if (isTransformValue(v)) return transformError(v) ? v : canonicalTransform(v);
  if (isTextShadowValue(v)) return textShadowError(v, isStrictColor) ? v : canonicalTextShadow(v);
  if (isTransitionValue(v)) return transitionError(v) ? v : canonicalTransition(v);
  if (typeof v !== 'object' || v === null || typeof v.token !== 'string') return v;
  // A malformed link (another key, a strength out of range) is left as it is, so it never compares equal to a good one.
  if (
    Object.keys(v).some((k) => k !== 'token' && k !== 'alpha') ||
    (v.alpha !== undefined && !(typeof v.alpha === 'number' && v.alpha >= 0 && v.alpha <= 1))
  )
    return v;
  return partStrength(v) ? { token: v.token, alpha: v.alpha } : { token: v.token };
}

/** A length literal: a number with a unit, or a unitless zero (CSS drops any other unitless number). */
const LENGTH_RE = /^(-?\d*\.?\d+(px|rem|em|%|vw|vh|svh|dvh|ch|ex)|-?0*\.?0+)$/;
/** Lengths CSS lets the browser work out (`auto`): sizes, margins and offsets, not padding, gaps or corners. */
const AUTO_LENGTHS = new Set([
  'width',
  'height',
  'minWidth',
  'minHeight',
  'marginBlockStart',
  'marginBlockEnd',
  'marginInlineStart',
  'marginInlineEnd',
  ...INSET_SIDES
]);
/** Lengths CSS gives no negative value: a negative padding, gap, size, corner radius or font size is dropped. */
const NON_NEGATIVE_LENGTHS = new Set([
  'columnWidth',
  'paddingBlock',
  'paddingInline',
  'paddingBlockStart',
  'paddingBlockEnd',
  'paddingInlineStart',
  'paddingInlineEnd',
  'gap',
  'rowGap',
  'columnGap',
  'width',
  'height',
  'minWidth',
  'maxWidth',
  'minHeight',
  'maxHeight',
  ...RADII,
  'fontSize',
  'lineHeight'
]);
const FN_RE = /^(clamp|min|max|calc)\([0-9a-z.,%+\-*/ ()]+\)$/i;
const COLOR_FN_RE = /^(rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color-mix)\([0-9a-z.,%+\-/ ()#]+\)$/i;
/** A colour as a style holds it: hex (3, 4, 6 or 8 digits), a colour function, a CSS colour name, transparent or currentcolor. */
export function isColorText(value: string): boolean {
  return HEX_COLOR_RE.test(value) || COLOR_FN_RE.test(value) || /^(transparent|currentcolor)$/i.test(value) || isNamedColor(value);
}
const SAFE_RE = /^[^;{}<>\\]*$/;
export const TEXT_TOKEN_RE = /^text\.[a-z0-9-]+$/;
/** CSS comments can swallow the rest of a stylesheet, and these functions load remote content: none is a style value. */
const INJECTION_RE = /\/\*|\*\/|url\(|src\(|image-set\(|image\(|element\(|paint\(|cross-fade\(|expression\(|@import/i;

/** Brackets and quotes must close, or the rest of the stylesheet is read as part of this value. */
function balanced(value: string): boolean {
  const open: string[] = [];
  let quote = '';
  for (const ch of value) {
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') open.push(ch);
    else if ((ch === ')' && open.pop() !== '(') || (ch === ']' && open.pop() !== '[')) return false;
  }
  return !open.length && !quote;
}

/** Split at separators outside any brackets. */
export function splitTop(value: string, isSeparator: (ch: string) => boolean): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of value) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (depth === 0 && isSeparator(ch)) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** One function call and nothing after it, with something between its brackets. */
export function wholeCall(value: string): boolean {
  const start = value.indexOf('(');
  if (start < 0 || !value.endsWith(')') || !value.slice(start + 1, -1).trim()) return false;
  let depth = 0;
  for (let i = start; i < value.length; i++) {
    if (value[i] === '(') depth++;
    else if (value[i] === ')' && --depth === 0) return i === value.length - 1;
  }
  return false;
}

const LENGTH_UNITS =
  'px|rem|em|%|vw|vh|vi|vb|vmin|vmax|svw|svh|svi|svb|svmin|svmax|lvw|lvh|lvi|lvb|lvmin|lvmax|dvw|dvh|dvi|dvb|dvmin|dvmax|ch|ex|cap|ic|lh|rlh|cqw|cqh|cqi|cqb|cqmin|cqmax|cm|mm|q|in|pt|pc';
const CSS_NUMBER = '(?:\\d+(?:\\.\\d+)?|\\.\\d+)';
const TOKEN_LENGTH_RE = new RegExp(`^([+-]?)${CSS_NUMBER}(?:${LENGTH_UNITS})$`, 'i');
const TOKEN_ZERO_RE = /^[+-]?(?:0+(?:\.0+)?|\.0+)$/;
/** A plain length above zero: what as many tracks as fit takes as its narrowest, since a zero one makes no room. */
export function isPositiveLength(raw: string): boolean {
  const len = raw.trim();
  const m = TOKEN_LENGTH_RE.exec(len);
  return !!m && m[1] !== '-' && parseFloat(len.slice(m[1].length)) > 0;
}
/**
 * One piece of a math function: CSS whitespace, a function opening, a number or length, or punctuation. Lower
 * case, as the theme writes them. No variables: a style that should follow another links to it instead.
 */
const MATH_TOKEN_RE = new RegExp(`[ \\t\\n]+|(?:calc|min|max|clamp)\\(|[+-]?${CSS_NUMBER}(?:${LENGTH_UNITS})?|[()+\\-*/,]`, 'y');
/** How many arguments each math function takes, at least and at most. */
const MATH_ARITY: Record<string, [number, number]> = { calc: [1, 1], clamp: [3, 3], min: [1, Infinity], max: [1, Infinity] };

type MathType = 'number' | 'length';

/**
 * One calc(), min(), max() or clamp() call that works out to a length: numbers, lengths, nested calls and
 * brackets joined by operators, each function given its number of arguments. As in CSS, * and / bind before
 * + and -, + and - join two of a kind and need a space on each side, * needs a number on one side, / a number
 * on the right, and a function's arguments are all of one kind.
 */
function isMathLength(value: string): boolean {
  const toks: Array<{ t: string; spaced: boolean }> = [];
  let spaced = false;
  for (let at = 0; at < value.length;) {
    MATH_TOKEN_RE.lastIndex = at;
    const m = MATH_TOKEN_RE.exec(value);
    if (!m) return false;
    at = MATH_TOKEN_RE.lastIndex;
    if (/^[ \t\n]+$/.test(m[0])) spaced = true;
    else (toks.push({ t: m[0], spaced }), (spaced = false));
  }
  let i = 0;
  const call = (): MathType | null => {
    const fn = toks[i]?.t.match(/^(calc|min|max|clamp)\($/)?.[1];
    if (!fn) return null;
    i++;
    const kinds: MathType[] = [];
    for (;;) {
      const k = expr();
      if (!k) return null;
      kinds.push(k);
      if (toks[i]?.t !== ',') break;
      i++;
    }
    if (toks[i]?.t !== ')') return null;
    i++;
    if (kinds.length < MATH_ARITY[fn][0] || kinds.length > MATH_ARITY[fn][1] || kinds.some((k) => k !== kinds[0])) return null;
    return kinds[0];
  };
  const operand = (): MathType | null => {
    const t = toks[i]?.t;
    if (t === undefined) return null;
    if (t.endsWith('(') && t !== '(') return call();
    if (t === '(') {
      i++;
      const k = expr();
      if (!k || toks[i]?.t !== ')') return null;
      i++;
      return k;
    }
    if (/^[+-]?[\d.]/.test(t)) return (i++, /[a-z%]$/.test(t) ? 'length' : 'number');
    return null;
  };
  const term = (): MathType | null => {
    let left = operand();
    while (left && (toks[i]?.t === '*' || toks[i]?.t === '/')) {
      const op = toks[i++].t;
      const right = operand();
      if (!right) return null;
      left = op === '*' ? (left === 'number' ? right : right === 'number' ? left : null) : right === 'number' ? left : null;
    }
    return left;
  };
  const expr = (): MathType | null => {
    let left = term();
    while (left && (toks[i]?.t === '+' || toks[i]?.t === '-')) {
      // CSS reads a + or - without a space on both sides as a sign.
      if (!toks[i].spaced || !toks[i + 1]?.spaced) return null;
      i++;
      const right = term();
      if (!right || right !== left) return null;
    }
    return left;
  };
  return call() === 'length' && i === toks.length;
}

/**
 * A length a spacing, page-width or corner site style can hold: a number with a unit, 0, or one calc(), min(),
 * max() or clamp() of lengths. A bare number other than 0, a keyword such as `auto` and a list of lengths are
 * not one length. Widths and corners cannot be negative; spacing can, for pulling things closer.
 */
export function isTokenLength(value: string, { negative = true }: { negative?: boolean } = {}): boolean {
  const s = value.trim();
  if (TOKEN_ZERO_RE.test(s)) return true;
  const m = TOKEN_LENGTH_RE.exec(s);
  if (m) return negative || m[1] !== '-';
  return /^(calc|min|max|clamp)\(/i.test(s) && balanced(s) && isMathLength(s);
}

// ---------------------------------------------------------------------------
// Column sizes: grid track lists
// ---------------------------------------------------------------------------

const FR_RE = new RegExp(`^${CSS_NUMBER}fr$`, 'i');
const TRACK_KEYWORDS = new Set(['auto', 'min-content', 'max-content']);
const MAX_TRACKS_TEXT = 300;
/** How deep brackets nest in a column-size value: browsers drop a declaration whose math nests too deep. */
const MAX_TRACKS_DEPTH = 8;
/** The column-size presets that are not a track list of their own. */
export const AUTO_FIT_PRESETS: Record<string, string> = {
  'auto-fit-sm': 'repeat(auto-fit, minmax(min(100%, 14rem), 1fr))',
  'auto-fit-md': 'repeat(auto-fit, minmax(min(100%, 20rem), 1fr))'
};
const isSpace = (ch: string) => ch === ' ' || ch === '\t' || ch === '\n';

/** The arguments of one whole `name(...)` call, split at its top-level commas; null when the value is not one. */
export function callArgs(value: string, name: string): string[] | null {
  if (value.slice(0, name.length + 1).toLowerCase() !== `${name}(` || !wholeCall(value)) return null;
  const args: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of value.slice(name.length + 1, -1)) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (depth === 0 && ch === ',') (args.push(cur.trim()), (cur = ''));
    else cur += ch;
  }
  args.push(cur.trim());
  return args.every(Boolean) ? args : null;
}

type Breadth = { css: string; kind: 'fr' | 'length' | 'keyword'; fr?: number };

/** One size a track can take: a positive fr share, a length that is not negative, or auto / min-content / max-content. */
export function trackBreadth(raw: string): Breadth | null {
  const t = raw.trim();
  if (FR_RE.test(t)) {
    const fr = parseFloat(t);
    return fr > 0 ? { css: t.toLowerCase(), kind: 'fr', fr } : null;
  }
  if (TRACK_KEYWORDS.has(t.toLowerCase())) return { css: t.toLowerCase(), kind: 'keyword' };
  if (!isTokenLength(t, { negative: false })) return null;
  // Math can work out below zero, which CSS clamps but a minifier may fold into a negative size the browser drops.
  return { css: /^[a-z]+\(/i.test(t) ? `max(0px, ${t})` : t, kind: 'length' };
}

/**
 * One column: a size, or minmax(least, most) whose least is not an fr share. A bare fr share is written as
 * minmax(0, share) so the column can shrink below its content, as Columns does. `fr` is its share when the column
 * is only that, for sizing images.
 */
function gridTrack(raw: string): { css: string; fr: number | null } | null {
  const size = trackBreadth(raw);
  if (size) return size.kind === 'fr' ? { css: `minmax(0, ${size.css})`, fr: size.fr! } : { css: size.css, fr: null };
  const args = callArgs(raw.trim(), 'minmax');
  if (args?.length !== 2) return null;
  const [least, most] = args.map(trackBreadth);
  if (!least || !most || least.kind === 'fr') return null;
  return { css: `minmax(${least.css}, ${most.css})`, fr: most.kind === 'fr' && TOKEN_ZERO_RE.test(least.css) ? most.fr! : null };
}

/** One track on an axis: a bare fr column is written minmax(0, share), so it can shrink below its content; a bare fr row stays as written, so equal rows never do. */
function axisTrack(raw: string, axis: TrackAxis): { css: string; fr: number | null } | null {
  if (axis === 'columns') return gridTrack(raw);
  const size = trackBreadth(raw);
  return size ? { css: size.css, fr: null } : gridTrack(raw);
}

/**
 * The sizes of the rows or columns a grid makes for items past its own (grid-auto-rows, grid-auto-columns): up to
 * MAX_GRID_TRACKS sizes or minmax() pairs, used in turn, each as a column takes but with a bare fr share as written.
 * Null for anything else.
 */
export function parseAutoTracks(raw: string): string | null {
  const value = raw.trim();
  if (!isSafeTrackText(value)) return null;
  const parts = splitTop(value, isSpace);
  if (!parts.length || parts.length > MAX_GRID_TRACKS) return null;
  const css = parts.map((part) => axisTrack(part, 'rows')?.css);
  return css.every(Boolean) ? css.join(' ') : null;
}

/** Whether a track value is short, safe text whose brackets do not nest deeper than browsers read. */
function isSafeTrackText(value: string): boolean {
  if (!value || value.length > MAX_TRACKS_TEXT || !isSafeCssValue(value)) return false;
  let depth = 0;
  for (const ch of value) if ((depth += ch === '(' ? 1 : ch === ')' ? -1 : 0) > MAX_TRACKS_DEPTH) return false;
  return true;
}

/** A column-size value as the stylesheet writes it, with each column's fr share (null for any other size). */
type GridTemplate = { css: string; fr: Array<number | null> };
/** Which of a grid's track lists a value sizes. */
export type TrackAxis = 'columns' | 'rows';

/**
 * Parse a column-size value: a preset, a list of up to MAX_GRID_TRACKS columns (each a size or minmax(), with
 * repeat(count, columns) counted as every column it makes), or, for as many columns as fit,
 * repeat(auto-fit | auto-fill, minimum) with minimum a plain length above zero or minmax(that length, size). That
 * length is capped at the grid's own width, so a card never overflows a narrow screen. A message for anything else.
 * A row-size value is the same list, with no presets and no as many as fit: a grid's height is what its rows make, so
 * it would only ever fit one. The grid adds rows as needed for its items. None turns off sizes set elsewhere.
 */
export function parseGridTemplate(raw: string, axis: TrackAxis = 'columns'): GridTemplate | string {
  const value = raw.trim();
  // None: no sizes of its own, over any set elsewhere, so the grid makes its tracks as its items need.
  if (value.toLowerCase() === 'none') return { css: 'none', fr: [] };
  const preset = axis === 'columns' && Object.hasOwn(AUTO_FIT_PRESETS, value) ? AUTO_FIT_PRESETS[value] : undefined;
  if (preset) return { css: preset, fr: [] };
  // Match site grid (#4902): as many equal columns as the site's grid has at the width, which only the page knows.
  if (axis === 'columns' && value === SITE_GRID_PRESET) return { css: SITE_GRID_TRACKS, fr: [] };
  const bad =
    axis === 'columns'
      ? `"${value.slice(0, 60)}" is not a list of column sizes. Use up to ${MAX_GRID_TRACKS} of: 1fr, a length such as 16rem, auto, minmax(12rem, 1fr) or repeat(3, 1fr); or repeat(auto-fit, minmax(18rem, 1fr)) for as many as fit.`
      : `"${value.slice(0, 60)}" is not a list of row sizes. Use up to ${MAX_GRID_TRACKS} of: 1fr, a length such as 12rem, auto, minmax(8rem, auto) or repeat(3, 1fr).`;
  if (!isSafeTrackText(value)) return bad;
  const auto = callArgs(value, 'repeat');
  if (auto && /^auto-(fit|fill)$/i.test(auto[0])) {
    if (axis === 'rows') return `${bad} The grid adds rows as needed for its items: as many as fit only sizes columns.`;
    if (auto.length !== 2) return bad;
    const fill = auto[0].toLowerCase();
    // A plain length above zero: a zero minimum (or math that works out to one) makes zero-width columns.
    const least = (len: string) => (isPositiveLength(len) ? `min(100%, ${len.trim()})` : null);
    const single = least(auto[1]);
    if (single) return { css: `repeat(${fill}, ${single})`, fr: [] };
    const args = callArgs(auto[1], 'minmax');
    const min = args?.length === 2 ? least(args[0]) : null;
    const most = args?.length === 2 ? trackBreadth(args[1]) : null;
    return min && most
      ? { css: `repeat(${fill}, minmax(${min}, ${most.css}))`, fr: [] }
      : `${bad} As many as fit takes one minimum column width greater than 0.`;
  }
  const css: string[] = [];
  const fr: Array<number | null> = [];
  for (const part of splitTop(value, isSpace)) {
    const rep = callArgs(part, 'repeat');
    if (rep) {
      const count = Number(rep[0]);
      const inner = rep.length === 2 && /^\d+$/.test(rep[0]) && count >= 1 ? splitTop(rep[1], isSpace).map((t) => axisTrack(t, axis)) : [];
      if (!inner.length || inner.some((t) => !t) || count * inner.length > MAX_GRID_TRACKS) return bad;
      css.push(`repeat(${count}, ${inner.map((t) => t!.css).join(' ')})`);
      for (let i = 0; i < count; i++) fr.push(...inner.map((t) => t!.fr));
    } else {
      const track = axisTrack(part, axis);
      if (!track) return bad;
      css.push(track.css);
      fr.push(track.fr);
    }
    if (fr.length > MAX_GRID_TRACKS) return `"${value.slice(0, 60)}" makes more than ${MAX_GRID_TRACKS} ${axis}.`;
  }
  return css.length ? { css: css.join(' '), fr } : bad;
}

/**
 * Each column's fr share when a column-size value is only fr shares, for sizing images; null for anything else (as
 * many as fit, a fixed or content-sized column, a value the stylesheet does not write), where an item's column can
 * take up to the grid's whole width.
 */
export function gridTemplateShares(value: unknown): number[] | null {
  const parsed = typeof value === 'string' ? parseGridTemplate(value) : null;
  if (!parsed || typeof parsed === 'string' || !parsed.fr.length || parsed.fr.some((f) => f === null)) return null;
  return parsed.fr as number[];
}

/**
 * A style's value with its links to other styles followed to the end, for showing it or copying it out.
 * Undefined when a link names a style that does not exist, or the links loop.
 */
/**
 * The Site styles a style menu lists: the property's token groups, leaving out what the menu hides (a group or a style)
 * and any shadow that resolves to none (the menu's own None covers it).
 */
/** Whether a colour is, or follows, a secondary button colour that follows the text around it (button-styles' ids). */
function followsButtonText(tokens: TokenDef[], id: string): boolean {
  const byId = new Map(tokens.map((t) => [t.id, t]));
  const seen = new Set<string>();
  let button = false;
  for (let cur: string | null = id; cur && !seen.has(cur);) {
    seen.add(cur);
    button ||= cur === 'color.button-secondary' || cur === 'color.button-secondary-edge';
    const v: TokenValue | undefined = byId.get(cur)?.value;
    if (v && typeof v === 'object' && 'token' in v) cur = String((v as { token: unknown }).token);
    else return button && typeof v === 'string' && /\bcurrentcolor\b/i.test(v);
  }
  return false;
}

export function menuTokens(
  tokens: TokenDef[],
  group: StylePropDef['tokenGroup'],
  containerTokens?: string[],
  hides?: string[]
): TokenDef[] {
  const groups = Array.isArray(group) ? group : group ? [group] : [];
  return tokens.filter((t) => {
    if (!groups.some((g) => isGroupValue(t, g)) || hides?.includes(t.group) || hides?.includes(t.id)) return false;
    // A theme's secondary button edge width (BUTTON_SECONDARY_EDGE_WIDTH, button-styles) is a length only to draw that
    // edge: never a gap, padding or margin to offer.
    if (t.id === 'space.button-secondary-edge') return false;
    if (t.group === 'container' && containerTokens && !containerTokens.includes(t.id)) return false;
    // A secondary button's colour that follows the text around it (button-styles, until it is coloured), or one that
    // follows it, has none of its own: linked, it would draw whatever text it sat in. A saved link is still listed.
    if (t.group === 'color' && followsButtonText(tokens, t.id)) return false;
    if (t.group !== 'shadow') return true;
    const v = followToken(tokens, t.id);
    return !(typeof v === 'string' && v.trim().toLowerCase() === 'none');
  });
}

export function followToken(tokens: TokenDef[], id: string): TokenValue | undefined {
  const byId = new Map(tokens.map((t) => [t.id, t]));
  const seen = new Set<string>();
  for (let cur: string | null = id; cur && !seen.has(cur);) {
    seen.add(cur);
    const v = byId.get(cur)?.value;
    const next = linkOf(v, byId.get(cur)?.group);
    if (!next) return v;
    cur = next;
  }
  return undefined;
}

/** A style's value as CSS text, a style it follows already followed; empty when it cannot be followed or is not text. */
export function followedText(tokens: TokenDef[], id: string): string {
  const v = followToken(tokens, id);
  return typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '';
}

/**
 * Whether a text style linked to another can be written out metric by metric: each style along the links is
 * a text style, and the last holds metrics of its own (written out as they are, whatever they hold).
 */
export function textLinkLeadsToText(tokens: TokenDef[], id: string): boolean {
  const byId = new Map(tokens.map((t) => [t.id, t]));
  const seen = new Set([id]);
  for (let cur = linkOf(byId.get(id)?.value, 'text'); cur;) {
    const t = byId.get(cur);
    if (!t || t.group !== 'text' || seen.has(cur)) return false;
    seen.add(cur);
    const next = linkOf(t.value, 'text');
    if (!next) return !!t.value && typeof t.value === 'object';
    cur = next;
  }
  return false;
}

/** A metric written as a number in a hand-edited document reads as the same CSS text. */
const metricText = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : null;

/**
 * The metrics a text style is written out with, as tokens.css writes them: its own; those of the text style it
 * links to (by hand, or from an older version) when every style along the links is a text style; otherwise the
 * `fallback` (the theme's own value for that style), or null. The editor, an edit and the export all read this.
 */
export function textStyleValue(tokens: TokenDef[], id: string, fallback?: unknown): Record<string, unknown> | null {
  const v = tokens.find((t) => t.id === id)?.value;
  const isMetrics = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x) && !linkOf(x, 'text');
  if (!linkOf(v, 'text')) return isMetrics(v) ? v : null;
  if (textLinkLeadsToText(tokens, id)) return followToken(tokens, id) as unknown as Record<string, unknown>;
  return isMetrics(fallback) ? fallback : null;
}

/** Font weights written as words in a hand-edited document, as the numbers they stand for. */
const WEIGHT_WORDS: Record<string, number> = { normal: 400, bold: 700 };

/** A text style's weight as a number: a number, a numeric string, or normal / bold; NaN for anything else. */
export function textWeight(w: unknown): number {
  return typeof w === 'number' ? w : typeof w === 'string' && w.trim() ? (WEIGHT_WORDS[w.trim().toLowerCase()] ?? Number(w)) : NaN;
}

/**
 * Whether a text style's font is written as `inherit`: it takes the font of the text around it, as a theme's Heading 4
 * inside rich text does, rather than naming a font of its own.
 */
export function inheritsFont(family: unknown): boolean {
  return typeof family === 'string' && family.trim().toLowerCase() === 'inherit';
}

/**
 * A text style's metrics as the editor shows them (see textStyleValue). Null when they cannot be read: a size,
 * line height, letter spacing, weight or font that is missing.
 */
export function textMetrics(tokens: TokenDef[], id: string, fallback?: unknown): TextStyleValue | null {
  const v = textStyleValue(tokens, id, fallback);
  if (!v) return null;
  const size = metricText(v.size);
  const lineHeight = metricText(v.lineHeight);
  const tracking = metricText(v.tracking);
  const w = v.weight;
  const weight = textWeight(w);
  const family = v.family;
  const familyOk = (typeof family === 'string' && family.trim()) || linkOf(family);
  if (size === null || lineHeight === null || tracking === null || !(weight >= 100 && weight <= 900) || !familyOk) return null;
  const out: TextStyleValue = { family: family as TextStyleValue['family'], size, lineHeight, tracking, weight };
  if (typeof v.transform === 'string') out.transform = v.transform as TextStyleValue['transform'];
  // OpenType features and variable axes (#4527), kept only in the one spelling tokens.css can write.
  const features = typeof v.features === 'string' ? normalSettings(v.features, 'features') : null;
  if (features && features !== 'normal') out.features = features;
  const variations = typeof v.variations === 'string' ? normalSettings(v.variations, 'variations') : null;
  if (variations && variations !== 'normal') out.variations = variations;
  return out;
}

/** Whether a literal CSS value is free of characters and constructs that could escape its declaration. */
export function isSafeCssValue(value: string): boolean {
  return SAFE_RE.test(value) && !INJECTION_RE.test(value) && balanced(value);
}

const COLOR_FUNCTIONS = ['rgb', 'rgba', 'hsl', 'hsla', 'oklch', 'oklab', 'lab', 'lch', 'color-mix'];
const MATH_FUNCTIONS = ['calc', 'clamp', 'min', 'max', 'var'];
const GRADIENTS = [
  'linear-gradient',
  'radial-gradient',
  'conic-gradient',
  'repeating-linear-gradient',
  'repeating-radial-gradient',
  'repeating-conic-gradient'
];
const GRADIENT_FUNCTIONS = new Set([...GRADIENTS, ...COLOR_FUNCTIONS, ...MATH_FUNCTIONS]);
const GRADIENT_RE = new RegExp(`^(${GRADIENTS.join('|')})\\(`, 'i');
const CUSTOM_CSS_FUNCTIONS = new Set([
  ...GRADIENT_FUNCTIONS,
  'repeat',
  'minmax',
  'fit-content',
  'translate',
  'translatex',
  'translatey',
  'rotate',
  'scale',
  'scalex',
  'scaley',
  'skew',
  'skewx',
  'skewy',
  'perspective',
  'blur',
  'brightness',
  'contrast',
  'drop-shadow',
  'grayscale',
  'hue-rotate',
  'invert',
  'opacity',
  'saturate',
  'sepia',
  'cubic-bezier',
  'linear',
  'steps',
  'polygon',
  'circle',
  'ellipse',
  'inset'
]);
/**
 * What customCss may set. An allowlist, so properties that execute or load content (behavior, -moz-binding), that
 * escape the element (position, z-index and offsets have their own validated controls) or need strings stay out.
 */
const CUSTOM_CSS_PROPS = new Set(
  (
    'accent-color align-content align-items align-self aspect-ratio backdrop-filter background-blend-mode background-color ' +
    'background-image background-position background-repeat background-size border-color border-end-end-radius ' +
    'border-end-start-radius border-radius border-start-end-radius border-start-start-radius border-style border-width ' +
    'box-shadow caret-color clip-path color column-count column-gap column-rule-color column-rule-style column-rule-width ' +
    'column-span column-width columns display filter flex flex-basis flex-direction flex-flow ' +
    'flex-grow flex-shrink flex-wrap font-size font-stretch font-style font-variant font-variant-numeric font-weight gap ' +
    'grid-auto-columns grid-auto-flow grid-auto-rows grid-column grid-column-end grid-column-start grid-row grid-template-columns grid-template-rows height hyphens ' +
    'isolation justify-content justify-items justify-self letter-spacing line-height list-style-type margin margin-block ' +
    'margin-block-end margin-block-start margin-inline margin-inline-end margin-inline-start max-height max-width min-height ' +
    'min-width mix-blend-mode object-fit object-position opacity order outline outline-color outline-offset outline-style ' +
    'outline-width overflow overflow-wrap overflow-x overflow-y padding padding-block padding-block-end padding-block-start ' +
    'padding-inline padding-inline-end padding-inline-start place-content place-items place-self rotate row-gap scale ' +
    'text-align text-decoration text-decoration-color text-decoration-line text-decoration-style text-decoration-thickness ' +
    'text-indent text-overflow text-shadow text-transform text-underline-offset text-wrap transform transform-origin transition ' +
    'transition-behavior transition-delay transition-duration transition-property transition-timing-function translate unicode-bidi vertical-align ' +
    'white-space width word-break word-spacing writing-mode'
  ).split(' ')
);
const CUSTOM_CSS_VALUE_RE = /^[0-9a-z.,%+\-*/_ ()#]+$/i;
const NO_VARIABLE_PROPS = new Set(['filter', 'backdrop-filter', 'clip-path']);
const MAX_CUSTOM_CSS = 2000;
const CUSTOM_CSS_TOO_LONG = 'Custom CSS is too long.';
const MAX_CUSTOM_DECLS = 24;

/** Whether every function in a value is allowed, and every var() names a site token. */
function functionsAllowed(value: string, allowed: Set<string>): boolean {
  // The whole name, so "--x1blur(" is not read as blur().
  for (const m of value.matchAll(/([a-z0-9_-]*)\(/gi)) if (m[1] && !allowed.has(m[1].toLowerCase())) return false;
  for (const m of value.matchAll(/var\(([^)]*)\)/gi)) if (!/^\s*--so-[a-z0-9-]+\s*$/i.test(m[1])) return false;
  return true;
}

export function isGradient(value: string): boolean {
  return GRADIENT_RE.test(value.trim());
}

/** Complete gradients, layered with commas; the bottom layer may be a plain color. */
export function isValidGradient(raw: string): boolean {
  const value = raw.trim();
  if (value.length > 400 || !/^[0-9a-z.,%+\-*/ ()#]+$/i.test(value) || !balanced(value) || !functionsAllowed(value, GRADIENT_FUNCTIONS))
    return false;
  const layers = splitTop(value, (ch) => ch === ',');
  return (
    layers.length > 0 &&
    isGradient(layers[0]) &&
    layers.every((l, i) => (isGradient(l) && wholeCall(l)) || (i > 0 && i === layers.length - 1 && isColorText(l)))
  );
}

/**
 * Parse scoped custom CSS: property declarations only, each checked against the property and function allowlists.
 * Selectors, at-rules, braces, quotes, escapes, comments, !important and url() have no way through.
 */
export function parseCustomCss(text: string): { decls: string[]; error: string | null } {
  const bad = (error: string) => ({ decls: [], error });
  const source = text.trim();
  if (source.length > MAX_CUSTOM_CSS) return bad(CUSTOM_CSS_TOO_LONG);
  if (!isSafeCssValue(source.replace(/;/g, ' ')))
    return bad('Custom CSS can only hold property declarations: no braces, comments, escapes, at-rules or url().');
  const parts = source
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean);
  if (parts.length > MAX_CUSTOM_DECLS) return bad(`Custom CSS can hold at most ${MAX_CUSTOM_DECLS} declarations.`);
  const decls: string[] = [];
  for (const part of parts) {
    const i = part.indexOf(':');
    if (i <= 0) return bad(`"${part.slice(0, 40)}" is not a property declaration.`);
    const prop = part.slice(0, i).trim().toLowerCase();
    const value = part
      .slice(i + 1)
      .trim()
      .replace(/\s+/g, ' ');
    if (!CUSTOM_CSS_PROPS.has(prop)) return bad(`"${prop.slice(0, 40)}" cannot be set in custom CSS.`);
    if (
      !value ||
      !CUSTOM_CSS_VALUE_RE.test(value) ||
      !balanced(value) ||
      !isSafeCssValue(value) ||
      !functionsAllowed(value, CUSTOM_CSS_FUNCTIONS)
    )
      return bad(`The value of ${prop} is not allowed in custom CSS.`);
    const literalProblem = cssLiteralProblem(prop, value);
    if (literalProblem) return bad(literalProblem);
    // These can load a resource, so a variable (whose value is set elsewhere) cannot stand in for their value.
    if (prop === 'background-image' && value !== 'none' && !isValidGradient(value))
      return bad('background-image in custom CSS must be none or a gradient.');
    // A paragraph of posted text may determine its own direction. Never force a reading order on the visitor.
    if (prop === 'unicode-bidi' && value !== 'plaintext' && value !== 'normal') return bad('Use plaintext or normal for unicode-bidi.');
    if (NO_VARIABLE_PROPS.has(prop) && /var\(/i.test(value)) return bad(`The value of ${prop} cannot use var() in custom CSS.`);
    decls.push(`${prop}: ${value}`);
  }
  return { decls, error: null };
}

const TRANSLATE_RE = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))(px|rem|em|%)?$/;

/** A shift: 0, or one length in px, rem or em or a percentage of the element's own size, within TRANSLATE_LIMITS. */
/**
 * Why this property cannot follow this site style, or null when it can (#4530): a shift follows only a spacing size whose
 * value, followed to its end, is a shift within TRANSLATE_LIMITS (which keep an element on the page), and a size,
 * padding or gap no negative one, as neither takes a negative length typed. A link of another kind is not looked at.
 */
export function linkedValueError(tokens: TokenDef[], propId: string, value: StyleValue): string | null {
  if (!value || typeof value !== 'object' || typeof value.token !== 'string') return null;
  const shift = propId === 'translateX' || propId === 'translateY';
  if (!shift && !NON_NEGATIVE_LENGTHS.has(propId)) return null;
  const end = followToken(tokens, value.token);
  const label = STYLE_PROP_MAP[propId].label;
  if (shift)
    return typeof end === 'string' && isTranslate(end)
      ? null
      : `${label} can follow only a spacing size of at most ${TRANSLATE_LIMITS.px}px, ${TRANSLATE_LIMITS.rem}rem or ${TRANSLATE_LIMITS['%']}%, and "${value.token}" is ${typeof end === 'string' ? end : 'not a length'}.`;
  return typeof end === 'string' && end.trim().startsWith('-') && /[1-9]/.test(end)
    ? `${label} cannot be negative, and "${value.token}" is ${end.trim()}.`
    : null;
}

export function isTranslate(value: string): boolean {
  const m = TRANSLATE_RE.exec(value.trim());
  if (!m) return false;
  const n = Math.abs(Number(m[1]));
  if (!m[2]) return n === 0;
  return n <= TRANSLATE_LIMITS[m[2] as keyof typeof TRANSLATE_LIMITS];
}

const BLUR_RE = /^(\d+(?:\.\d+)?|\.\d+)(px|rem|em)?$/;

/** A backdrop blur: 0, or one length in px, rem or em within BLUR_LIMITS. blur() takes no percentage. */
export function isBackdropBlur(value: string): boolean {
  const m = BLUR_RE.exec(value.trim());
  if (!m) return false;
  const n = Number(m[1]);
  if (!m[2]) return n === 0;
  return n <= BLUR_LIMITS[m[2] as keyof typeof BLUR_LIMITS];
}

/** How long a transition preset takes when no rule for the element sets a duration (CSS's own default is 0s). */
const TRANSITION_DEFAULT_DURATION = '200ms';
/**
 * The variables the two shift axes write. A distinct prefix, so no site style's variable (always `--so-`) can be
 * one of them.
 */
const TRANSLATE_VARS = { translateX: '--_so-translate-x', translateY: '--_so-translate-y' } as const;
export const TRANSLATE_DECL = `translate: var(${TRANSLATE_VARS.translateX}, 0px) var(${TRANSLATE_VARS.translateY}, 0px)`;
/** How thick a drawn underline is: as thick as the theme's own link underline, and never under a pixel. */
const UNDERLINE_THICKNESS = 'max(1px, 0.0625em)';

/**
 * Why a token link cannot be written for a property as it is shaped: a key other than `token` and `alpha`, a
 * strength on anything but a colour, or a strength outside 0 to 1. Null for a link that fits (which token it names
 * is checked elsewhere).
 */
export function linkShapeError(propId: string, value: StyleTokenRef): string | null {
  const def = Object.hasOwn(STYLE_PROP_MAP, propId) ? STYLE_PROP_MAP[propId] : undefined;
  if (!def) return `Unknown style property "${propId}".`;
  const extra = Object.keys(value).find((k) => k !== 'token' && k !== 'alpha');
  if (extra !== undefined)
    return `A token reference holds "token"${def.kind === 'color' ? ' and "alpha"' : ''} only, not "${extra.slice(0, 40)}".`;
  if (value.alpha === undefined) return null;
  if (def.kind !== 'color') return `${def.label} takes its token at full strength: only a color can be see-through.`;
  if (typeof value.alpha !== 'number' || !Number.isFinite(value.alpha) || value.alpha < 0 || value.alpha > 1)
    return `${def.label} strength ("alpha") must be a number from 0 to 1, such as 0.7 for 70%.`;
  return null;
}

/**
 * A background image's scrim: a colour, or one gradient (a background colour already shows beneath the picture, and
 * several layers would paint over each other): linear, radial or conic, repeating or not.
 */
export function isScrim(raw: string): boolean {
  return readScrim(raw) !== null;
}

/** A scrim read: one colour, or a gradient's kind, its direction, shape or start (`lead`) and its stops. */
export interface ScrimRead {
  kind: 'color' | 'linear' | 'radial' | 'conic';
  repeating: boolean;
  lead: string | null;
  stops: Array<{ color: string; at: string[] }>;
}

/**
 * A scrim as written, for reading it: one colour, or a gradient's direction, shape or start (`lead`) and its stops,
 * each a colour at up to two places. Null for one that is no scrim.
 */
export function scrimStops(raw: string): ScrimRead | null {
  return readScrim(raw);
}

const SCRIM_GRADIENT_RE = /^(repeating-)?(linear|radial|conic)-gradient\((.*)\)$/is;

function readScrim(raw: string): ScrimRead | null {
  const s = raw.trim();
  // Plain printable text only: a space CSS doesn't count as one (a no-break space inside var()) would make the browser
  // drop the scrim's declaration as it reads the stylesheet, and another rule's scrim show in its place.
  if (s.length > 400 || /[^\x20-\x7e]/.test(s) || !isSafeCssValue(s)) return null;
  const m = SCRIM_GRADIENT_RE.exec(s);
  if (!m) return isScrimColor(s) ? { kind: 'color', repeating: false, lead: null, stops: [{ color: s, at: [] }] } : null;
  const kind = m[2].toLowerCase() as 'linear' | 'radial' | 'conic';
  // An empty argument (two commas together, or one at either end) is no gradient a browser draws.
  if (/(^|,)\s*(,|$)/.test(m[3])) return null;
  const parts = splitTop(m[3], (ch) => ch === ',');
  // A direction, shape or start first, when there is one; then two colour stops or more, each at up to two places.
  const words = (p: string) => splitTop(p, (ch) => /\s/.test(ch));
  const lead = parts.length && !isScrimColor(words(parts[0])[0] ?? '') ? words(parts.shift()!).join(' ') : null;
  if (
    lead !== null &&
    !(kind === 'linear'
      ? SCRIM_DIRECTION_RE.test(lead)
      : (kind === 'radial' ? SCRIM_SHAPE_RE : SCRIM_CONIC_RE).test(lead) && scrimPosition(lead))
  )
    return null;
  // A conic gradient's stops are places around the turn: angles, or percentages of it.
  const place = kind === 'conic' ? SCRIM_ANGLE_STOP_RE : SCRIM_STOP_RE;
  const stops = parts.map((p) => {
    const [color, ...at] = words(p);
    return { color, at };
  });
  return stops.length >= 2 && stops.every(({ color, at }) => isScrimColor(color) && at.length <= 2 && at.every((x) => place.test(x)))
    ? { kind, repeating: !!m[1], lead, stops }
    : null;
}

/**
 * A scrim's colours: hex of 3, 4, 6 or 8 digits, rgb(), hsl(), oklch(), oklab(), lch() or lab() of plain numbers, a
 * few keywords, a site colour's variable (`var(--so-color-background)`, which follows the dark palette), or a
 * color-mix() of two of those. No other variable, which could name the picture itself, and nothing a colour function
 * would only read at run time (relative colours, calc()). The engine refuses a site colour's variable the site doesn't
 * have; one a browser still can't paint leaves the scrim a clear layer, never the picture gone (see the generator's
 * SCRIM_PROPERTY_CSS).
 */
/** A plain number, a percentage, or an angle in degrees, as one colour channel. */
const SCRIM_NUMBER = '-?(?:\\d{1,4}(?:\\.\\d{1,10})?|\\.\\d{1,10})(?:e-?\\d{1,3})?';
const SCRIM_CHANNEL = {
  number: new RegExp(`^${SCRIM_NUMBER}%?$`),
  percent: new RegExp(`^${SCRIM_NUMBER}%$`),
  hue: new RegExp(`^${SCRIM_NUMBER}(?:deg|turn|rad|grad)?$`)
};
// `strict` also refuses what a browser drops. A scrim may hold it, since it only leaves a clear layer.
function isScrimColor(raw: string, mixed = false, strict = false): boolean {
  const c = raw.trim();
  if (/^(#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|transparent)$/i.test(c) || isNamedColor(c) || SCRIM_VAR_RE.test(c)) return true;
  // One mix of two colours, each at an optional share; a mix inside a mix is more than an overlay needs.
  const mix = /^color-mix\((.*)\)$/is.exec(c);
  if (mix) {
    if (mixed) return false;
    // An empty argument (two commas together, or one at either end) is no mix a browser takes.
    if (/(^|,)\s*(,|$)/.test(mix[1])) return false;
    const parts = splitTop(mix[1], (ch) => ch === ',').map((x) => x.trim());
    if (parts.length !== 3 || !SCRIM_MIX_SPACE_RE.test(parts[0])) return false;
    const shares: number[] = [];
    for (const part of parts.slice(1)) {
      const [color, share, ...more] = splitTop(part, (ch) => /\s/.test(ch)).filter(Boolean);
      if (more.length || !color || !isScrimColor(color, true, strict)) return false;
      if (share === undefined) continue;
      const m = SCRIM_SHARE_RE.exec(share);
      if (!m || Number(m[1]) > 100) return false;
      shares.push(Number(m[1]));
    }
    // Two shares that add up to nothing mix no colour at all, and a browser drops the whole value.
    return !(shares.length === 2 && shares[0] + shares[1] === 0);
  }
  // The perceptual spaces, written with spaces and an optional alpha after a slash: lightness, then two numbers or a
  // chroma and a hue.
  const wide = /^(oklch|oklab|lch|lab)\(([^()]*)\)$/i.exec(c);
  if (wide) {
    const [channels, alpha, ...more] = wide[2].split('/');
    const parts = channels.trim().split(/\s+/);
    const hued = /ch$/i.test(wide[1]);
    return (
      !more.length &&
      !wide[2].includes(',') &&
      parts.length === 3 &&
      parts.every((x, i) => x === 'none' || (hued && i === 2 ? SCRIM_CHANNEL.hue : SCRIM_CHANNEL.number).test(x)) &&
      (alpha === undefined || SCRIM_CHANNEL.number.test(alpha.trim()))
    );
  }
  const m = /^(rgba?|hsla?)\(([^()]*)\)$/i.exec(c);
  if (!m) return false;
  // Each channel by its place: red, green and blue are numbers or percentages; a hue a number or degrees, then
  // saturation and lightness percentages; the alpha a number or a percentage.
  const hsl = m[1].toLowerCase().startsWith('hsl');
  // Written with spaces, saturation and lightness may also be plain numbers.
  const kinds = (spaced: boolean) =>
    hsl
      ? [SCRIM_CHANNEL.hue, spaced ? SCRIM_CHANNEL.number : SCRIM_CHANNEL.percent, spaced ? SCRIM_CHANNEL.number : SCRIM_CHANNEL.percent]
      : [SCRIM_CHANNEL.number, SCRIM_CHANNEL.number, SCRIM_CHANNEL.number];
  const fits = (channels: string[], alpha: string | undefined, spaced: boolean) =>
    channels.length === 3 &&
    channels.every((x, i) => (spaced && x === 'none') || kinds(spaced)[i].test(x)) &&
    (alpha === undefined || (spaced && alpha === 'none') || SCRIM_CHANNEL.number.test(alpha));
  // Commas between every channel, or spaces with the alpha after a slash: never the two mixed.
  if (m[2].includes(',')) {
    const parts = m[2].split(',').map((x) => x.trim());
    // With commas, red, green and blue are all numbers or all percentages.
    const mixedUnits = strict && !hsl && new Set(parts.slice(0, 3).map((x) => x.endsWith('%'))).size > 1;
    return !mixedUnits && !m[2].includes('/') && (parts.length === 3 || parts.length === 4) && fits(parts.slice(0, 3), parts[3], false);
  }
  const [rgb, alpha, ...more] = m[2].split('/');
  return !more.length && fits(rgb.trim().split(/\s+/), alpha?.trim(), true);
}
/** A site colour's variable, alone: what a token of the colour group writes (see tokenVar), with no fallback. */
const SCRIM_VAR_RE = /^var\(\s*--so-color-[A-Za-z0-9-]+\s*\)$/;
const SCRIM_VARS_RE = /var\(\s*(--so-color-[A-Za-z0-9-]+)\s*\)/g;
/** The space a color-mix() mixes in, without a hue method. */
const SCRIM_MIX_SPACE_RE = /^in\s+(srgb|srgb-linear|display-p3|oklab|oklch|lab|lch|hsl|xyz|xyz-d50|xyz-d65)$/i;
const SCRIM_SHARE_RE = /^(\d{1,3}(?:\.\d{1,4})?)%$/;

/** The site colour variables a scrim names (`--so-color-background`), each once. */
export function scrimVars(scrim: string): string[] {
  return [...new Set([...scrim.matchAll(SCRIM_VARS_RE)].map((m) => m[1]))];
}
const SCRIM_DIRECTION_RE = /^(to (top|bottom)( (left|right))?|to (left|right)( (top|bottom))?|-?(\d+(\.\d+)?|\.\d+)(deg|turn|rad|grad))$/i;
/** A radial gradient's shape and extent, each at most once and in either order, then where it is centred. */
const SCRIM_SHAPE_RE =
  /^(((circle|ellipse)( (closest-side|closest-corner|farthest-side|farthest-corner))?|(closest-side|closest-corner|farthest-side|farthest-corner)( (circle|ellipse))?)( at( [^ ]+){1,2})?|at( [^ ]+){1,2})$/i;
/** Where a radial gradient is centred: one keyword or percentage, across then down, or a down keyword then an across one. */
function scrimPosition(lead: string): boolean {
  const words = lead.toLowerCase().split(' ');
  const i = words.indexOf('at');
  if (i < 0) return true;
  // One `at`, with the place after it: `at at center` is no gradient a browser draws.
  if (words.lastIndexOf('at') !== i) return false;
  const pct = (x: string) => /^-?\d+(\.\d+)?%$/.test(x);
  const [a, b, ...more] = words.slice(i + 1);
  if (a === undefined || more.length) return false;
  if (b === undefined) return pct(a) || ['center', 'top', 'bottom', 'left', 'right'].includes(a);
  return (
    ((pct(a) || ['left', 'center', 'right'].includes(a)) && (pct(b) || ['top', 'center', 'bottom'].includes(b))) ||
    (['top', 'center', 'bottom'].includes(a) && ['left', 'center', 'right'].includes(b))
  );
}
const SCRIM_STOP_RE = /^(0|-?(\d+(\.\d+)?|\.\d+)(%|px))$/;
const SCRIM_ANGLE_STOP_RE = /^(0|-?(\d+(\.\d+)?|\.\d+)(%|deg|turn|rad|grad))$/i;
/** Where a conic gradient's turn starts, and where it is centred, each optional but one of them there. */
const SCRIM_CONIC_RE =
  /^(from (0|-?(\d+(\.\d+)?|\.\d+)(deg|turn|rad|grad))( at( (?!at |from )[^ ]+){1,2})?|at( (?!at |from )[^ ]+){1,2})$/i;

/**
 * The image layers a `background` value paints (a gradient, or several), without the colour a value may end with:
 * what the picture's longhands fall back on where there is no picture. 'none' for anything else or anything unsafe.
 */
export function backgroundImageLayers(v: StyleValue): string {
  if (typeof v !== 'string' || !isSafeCssValue(v.trim()) || !isValidGradient(v)) return 'none';
  const layers = splitTop(v.trim(), (ch) => ch === ',');
  return (isColorText(layers[layers.length - 1]) ? layers.slice(0, -1) : layers).join(', ') || 'none';
}

/**
 * A colour a browser is sure to paint: the scrim's grammar (which checks each function's channels, and takes a site
 * colour's variable) or the text's own colour.
 */
export function isStrictColor(raw: string): boolean {
  const s = raw.trim();
  return !/[^\x20-\x7e]/.test(s) && isSafeCssValue(s) && (/^currentcolor$/i.test(s) || isScrimColor(s, false, true));
}

/** Why text is not a colour, and what to write instead. */
function colorError(s: string): string {
  const shown = s.length > 40 ? `${s.slice(0, 40)}…` : s;
  if (!s) return 'Type a color, such as #1c2742 or red.';
  if (/^#?[0-9a-f]+$/i.test(s)) return `"${shown}" is not a hex color. Use 3, 4, 6 or 8 hex digits, such as #1c2742.`;
  return `"${shown}" is not a color. Use a hex value such as #1c2742, a color name such as red, rgb(), hsl() or oklch().`;
}

/** The colour properties that take only a whole colour, or a site colour by its variable. */
export const STRICT_COLOR_PROPS: ReadonlySet<string> = new Set(['outlineColor', 'textDecorationColor']);

/** A strict colour, or the variable the generator writes for a rule that follows a component's colour property. */
const isEmittedColor = (value: string) => /^var\(--_so-prop-[a-zA-Z0-9_-]+\)$/.test(value) || isStrictColor(value);

/** A border shorthand has at most one width, line style and color, in any order.
 * A CSS variable may supply any of those or the entire shorthand. The Inspector's
 * parseBorder covers only the subset its individual controls can edit. */
function borderLiteral(s: string): boolean {
  if (CSS_WIDE.has(s.toLowerCase())) return true;
  const parts = splitTop(s, (ch) => /\s/.test(ch));
  if (!parts.length || parts.length > 3) return false;
  const used = new Set<string>();
  for (const part of parts) {
    if (/^var\(\s*--[\w-]+\s*[,)]/i.test(part) && wholeCall(part)) continue;
    let kind: string;
    if (/^(none|hidden|dotted|dashed|solid|double|groove|ridge|inset|outset)$/i.test(part)) kind = 'line';
    else if (
      /^(thin|medium|thick)$/i.test(part) ||
      (!part.includes('%') &&
        (isTokenLength(part, { negative: false }) || (/^(?:min|max|clamp|calc)\(/i.test(part) && wholeCall(part) && /var\(/i.test(part))))
    )
      kind = 'width';
    else if (isColorText(part) || (/^(?:color|light-dark|hwb)\(/i.test(part) && wholeCall(part))) kind = 'color';
    else return false;
    if (used.has(kind)) return false;
    used.add(kind);
  }
  return true;
}

/** Validate a literal style value. Returns an error message or null. */
export function validateStyleValue(propId: string, value: StyleValue): string | null {
  const def = Object.hasOwn(STYLE_PROP_MAP, propId) ? STYLE_PROP_MAP[propId] : undefined;
  if (!def) return `Unknown style property "${propId}".`;
  // A picture is named by its library asset, never by a token or an address.
  if (def.kind === 'media') return backgroundImageError(value, isScrim);
  if (def.kind === 'filter') return filterError(value, isStrictColor);
  if (def.kind === 'transform') return transformError(value);
  if (def.kind === 'textShadow') return textShadowError(value, isStrictColor);
  if (def.kind === 'clipPath') return clipPathError(value);
  if (def.kind === 'easing') return easingError(value);
  // A preset by name, timed by Duration and Easing, or a list timing each property itself; never a site style.
  if (def.kind === 'transition') {
    if (typeof value === 'object' && value !== null) return transitionError(value);
    return typeof value === 'string' && def.options!.some((o) => o.value === value.trim())
      ? null
      : `${def.label} must be one of: ${def.options!.map((o) => o.value).join(', ')}, or a list such as { "transitions": [{ "property": "opacity", "duration": "200ms" }] }.`;
  }
  if (typeof value === 'object' && value !== null) {
    if (typeof value.token !== 'string') return 'Token reference must have a token ID.';
    if (!def.tokenGroup) return `${def.label} cannot use a token.`;
    const groups = Array.isArray(def.tokenGroup) ? def.tokenGroup : [def.tokenGroup];
    if (!groups.some((g) => namedInGroup(value.token, g)))
      return `${def.label} needs a ${groups.join(' or ')} token, not "${value.token}".`;
    if (def.containerTokens && value.token.startsWith('container.') && !def.containerTokens.includes(value.token))
      return `${def.label} takes ${def.containerTokens.join(' or ')} from the container styles, not "${value.token}": a page width as padding would push the page sideways. Use Max width for page widths.`;
    return linkShapeError(propId, value);
  }
  const s = String(value).trim();
  // A matrix of areas is quoted, which no other style value is: read by its own grammar.
  if (def.kind === 'areas') {
    if (typeof value !== 'string') return `${def.label} must be text, such as ${def.placeholder}.`;
    const rows = parseGridAreas(s);
    return typeof rows === 'string' ? rows : null;
  }
  // Auto places the item as its order says, over an area set elsewhere.
  if (def.kind === 'area')
    return typeof value !== 'string' ? `${def.label} must be an area's name.` : s === 'auto' ? null : areaNameError(s);
  if (def.kind === 'css') return typeof value === 'string' ? parseCustomCss(s).error : `${def.label} must be text.`;
  if (def.kind === 'color' && typeof value === 'string') {
    // A picture is never a colour: a background has a picture of its own.
    if (/url\s*\(/i.test(s))
      return propId === 'background'
        ? 'Background takes a color or a gradient, not a picture. Add a picture with Background layers instead.'
        : `${def.label} takes a color, not a picture.`;
    if (!isSafeCssValue(s)) return colorError(s);
  }
  if (!isSafeCssValue(s)) return `Invalid characters in ${def.label}.`;
  if ((def.kind === 'border' || def.kind === 'shadow' || def.kind === 'font') && /^(?:border|shadow|font)\.[a-z0-9-]+$/i.test(s))
    return `Use { "token": "${s}" } for a site style. A token ID by itself is invalid CSS.`;
  if (def.kind === 'shadow' || def.kind === 'border') {
    const error = cssLiteralProblem(propId, s);
    if (error) return error;
  }
  switch (def.kind) {
    case 'boolean':
      return typeof value === 'boolean' ? null : `${def.label} must be true or false.`;
    case 'number': {
      const n = Number(value);
      // Transforms and timings take a number, or plain decimals as text: Number() also reads null as 0 and "0x10" or
      // "1e3" as numbers, which no one writes as a style. Older properties keep reading what documents already hold.
      const plain =
        def.group !== 'motion' || typeof value === 'number' || (typeof value === 'string' && /^[+-]?(\d+(\.\d+)?|\.\d+)$/.test(s));
      if (typeof value === 'boolean' || s === '' || !Number.isFinite(n) || !plain) return `${def.label} must be a number.`;
      if (def.min !== undefined && n < def.min) return `${def.label} must be at least ${def.min}.`;
      if (def.max !== undefined && n > def.max) return `${def.label} must be at most ${def.max}.`;
      if (def.integer && !Number.isInteger(n)) return `${def.label} must be a whole number.`;
      return null;
    }
    case 'enum':
      return def.options!.some((o) => o.value === s)
        ? null
        : `${def.label} must be one of: ${def.options!.map((o) => o.value).join(', ')}.`;
    case 'ratio':
      return s === 'auto' || parseRatioPair(s) ? null : `${def.label} must be auto, or two numbers above zero such as 16/9.`;
    case 'origin':
      return typeof value === 'string' && isOriginValue(s)
        ? null
        : `${def.label} must be two percentages across and down its box, each 0 to 100, such as "50% 50%" for the middle or "0% 0%" for the top left corner.`;
    case 'focus':
      return typeof value === 'string' && isFocusValue(s)
        ? null
        : `${def.label} must be one of ${def.options!.map((o) => o.value).join(', ')}, or two percentages across and down such as "50% 20%".`;
    case 'color':
      if (propId === 'background' && isGradient(s))
        return isValidGradient(s)
          ? null
          : `"${s.slice(0, 60)}" is not a supported gradient. Use colors, angles and percentages inside linear-gradient(), radial-gradient() or conic-gradient().`;
      return (STRICT_COLOR_PROPS.has(propId) ? isStrictColor(s) : isColorText(s)) ? null : colorError(s);
    case 'length':
      if (def.options?.some((o) => o.value === s)) return null;
      if (propId === 'lineHeight' && /^\d*\.?\d+$/.test(s)) return null;
      if (propId === 'translateX' || propId === 'translateY')
        return isTranslate(s)
          ? null
          : `"${s.slice(0, 40)}" is not a valid shift. Use 0 or one length such as -4px, 0.5rem or 10%, at most ${TRANSLATE_LIMITS.px}px, ${TRANSLATE_LIMITS.rem}rem or ${TRANSLATE_LIMITS['%']}% either way.`;
      if (propId === 'perspective')
        return s === 'none' || isOperand(s, 'perspective')
          ? null
          : `"${s.slice(0, 40)}" is not a valid perspective. Use a length such as 800px or 50rem, 0 or none for none, or one calc() or var().`;
      if (propId === 'backdropBlur')
        return isBackdropBlur(s)
          ? null
          : `"${s.slice(0, 40)}" is not a valid blur. Use 0 or one length such as 12px or 0.75rem, at most ${BLUR_LIMITS.px}px or ${BLUR_LIMITS.rem}rem.`;
      if (propId === 'outlineWidth' || propId === 'outlineOffset')
        return isFilterLength(s, OUTLINE_LIMITS, propId === 'outlineOffset')
          ? null
          : `"${s.slice(0, 40)}" is not a valid ${def.label.toLowerCase()}. Use 0 or one length such as 2px or 0.25rem, at most ${OUTLINE_LIMITS.px}px${propId === 'outlineOffset' ? ' either way' : ''}.`;
      // One offset: spaces inside calc() and friends do not separate values.
      if (isInsetSide(propId) && (splitTop(s, (ch) => /\s/.test(ch)).length > 1 || (FN_RE.test(s) && !wholeCall(s))))
        return `"${s.slice(0, 40)}" is not one offset. Use one length such as 0 or 12px, or auto.`;
      if (propId === 'textDecorationThickness')
        return isFilterLength(s, OUTLINE_LIMITS, false) || (/^(\d+(\.\d+)?|\.\d+)%$/.test(s) && Number.parseFloat(s) <= 100)
          ? null
          : `"${s.slice(0, 40)}" is not a valid thickness. Use auto, from-font, a length such as 2px or 0.1em up to ${OUTLINE_LIMITS.px}px, or a percentage up to 100%.`;
      if (propId === 'columnRuleWidth')
        return isFilterLength(s, OUTLINE_LIMITS, false)
          ? null
          : `"${s.slice(0, 40)}" is not a valid rule width. Use 0 or one length such as 1px or 0.25rem, at most ${OUTLINE_LIMITS.px}px.`;
      // A column's width is a length of its own: CSS takes no share of the box for it.
      if (propId === 'columnWidth' && s.includes('%')) return `${def.label} cannot be a percentage. Use a length such as 18rem.`;
      if (FN_RE.test(s)) return null;
      // A text style's one metric on its own (#4530): Size as `var(--so-text-h1-size)`. Any other bare variable is still
      // not a length; a site style is linked whole, or read inside math.
      if (def.tokenMetric && metricVarRe(def.tokenMetric).test(s)) return null;
      if (s === 'auto') return AUTO_LENGTHS.has(propId) ? null : `${def.label} cannot be auto. Use a length such as 24px.`;
      const length = LENGTH_RE.test(s);
      const number = /^-?\d*\.?\d+$/.test(s);
      if (!length && !number) return `"${s}" is not a valid length. Use values such as 24px, 1.5rem or 50%.`;
      if (NON_NEGATIVE_LENGTHS.has(propId) && s.startsWith('-') && /[1-9]/.test(s)) return `${def.label} cannot be negative.`;
      return length ? null : `"${s}" needs a unit, such as ${s}px or ${s}rem.`;
    case 'tracks': {
      if (typeof value !== 'string') return `${def.label} must be text, such as "${def.placeholder}".`;
      if (propId === 'gridAutoRows' || propId === 'gridAutoColumns')
        return parseAutoTracks(s)
          ? null
          : `"${s.slice(0, 60)}" is not a list of ${propId === 'gridAutoRows' ? 'row' : 'column'} sizes. Use up to ${MAX_GRID_TRACKS} of: auto, min-content, max-content, 1fr, a length such as 12rem or minmax(12rem, auto).`;
      const parsed = parseGridTemplate(s, propId === 'gridTemplateRows' ? 'rows' : 'columns');
      return typeof parsed === 'string' ? parsed : null;
    }
    case 'textStyle':
      // Text styles are token references. A bare token ID ("text.h2") is read as one; anything else is refused.
      return TEXT_TOKEN_RE.test(s)
        ? null
        : `${def.label} must be a text token reference such as { "token": "text.h2" }, not "${s.slice(0, 40)}".`;
    case 'border':
      if (s.length >= 200) return `${def.label} value is too long.`;
      return borderLiteral(s) ? null : `${def.label} needs a CSS border such as 1px solid #ddd, none or a border token reference.`;
    case 'shadow':
    case 'font':
      return s.length < 200 ? null : `${def.label} value is too long.`;
    case 'fontFeatures':
      return typeof value === 'string' && s.length <= 2000 && normalSettings(s, 'features') !== null
        ? null
        : `${def.label} must be four-letter feature tags in quotes, each with 1 for on or 0 for off, such as "tnum" 1, "liga" 0; or normal for none.`;
    case 'fontVariations':
      return typeof value === 'string' && s.length <= 2000 && normalSettings(s, 'variations') !== null
        ? null
        : `${def.label} must be four-letter axis tags in quotes, each with a number, such as "opsz" 32, "wdth" 90; or normal for none.`;
  }
  return null;
}

function cssValue(v: StyleValue): string {
  if (typeof v === 'object' && v !== null) return typeof v.token === 'string' ? tokenRefCss(v as StyleTokenRef) : '';
  return String(v);
}

/** Fixed-grammar properties: a hand-edited document that breaks the grammar writes nothing. */
const CHECKED_AT_OUTPUT = new Set([
  'border',
  'borderInlineStart',
  'borderInlineEnd',
  'borderBlockStart',
  'borderBlockEnd',
  'aspectRatio',
  'containerType',
  'gridTemplate',
  'gridTemplateRows',
  'gridAutoFlow',
  'gridAutoRows',
  'gridAutoColumns',
  'gridTemplateAreas',
  'columnStart',
  'columnSpan',
  'rowSpan',
  'gridArea',
  'alignSelf',
  'flexGrow',
  'flexShrink',
  'objectPosition',
  'overflow',
  'position',
  ...INSET_SIDES,
  'float',
  'clear',
  'zIndex',
  'fontStyle',
  'textTransform',
  'textDecorationLine',
  'textDecorationStyle',
  'textDecorationThickness',
  'textDecorationSkipInk',
  'truncate',
  'whiteSpace',
  'wordBreak',
  'overflowWrap',
  'translateX',
  'translateY',
  'scale',
  'rotate',
  'transformOrigin',
  'backfaceVisibility',
  'perspective',
  'perspectiveOrigin',
  'transition',
  'transitionDuration',
  'transitionEasing',
  'backdropBlur',
  'underlineReveal',
  'mixBlendMode',
  'backgroundClip',
  'outlineStyle',
  'outlineWidth',
  'outlineOffset',
  'cursor',
  'pointerEvents',
  'columnCount',
  'columnWidth',
  'columnRuleStyle',
  'columnRuleWidth',
  'multicolSpan'
]);

/**
 * Where a grid item starts is composed on the element itself, so a start and a span set by different rules (sizes,
 * looks, placements) each keep their winner: a start writes its line, Full width claims line 1, and every rule of
 * either property reads the two the same way. A `grid-column` shorthand would undo a start set elsewhere.
 */
const COLUMN_LINE_VAR = '--_so-column-line';
const COLUMN_FULL_VAR = '--_so-full-start';
export const COLUMN_START_DECL = `grid-column-start: var(${COLUMN_FULL_VAR}, var(${COLUMN_LINE_VAR}, auto))`;
/**
 * How many columns a grid that matches the site's (#4902) has at the width shown, which its items read to keep their
 * start and span inside it: the site may have fewer columns than an item asks for, and a grid adds columns of its own
 * for an item that reaches past its last, pulling every track off the site's. The grid sets it on its items alone, in
 * a rule beside each of its own that sets columns (gridCapCss, gridItemsSelector), so it follows whichever columns
 * win at each size; tokens.css registers it as not inherited, so it never reaches an item's own content, nor the grid
 * itself as an item of another.
 */
export const GRID_CAP_VAR = '--_so-grid-cap';
/** tokens.css's registration of GRID_CAP_VAR: any value, set on an element alone. */
export const GRID_CAP_PROPERTY = `@property ${GRID_CAP_VAR} {\n\tsyntax: '*';\n\tinherits: false;\n}`;

/**
 * The declaration a grid's columns set on its items (see GRID_CAP_VAR): the site's count for Match site grid, and
 * none for a count or sizes of its own, over a weaker rule's. Null for any other property, or a value not written.
 */
export function gridCapCss(propId: string, raw: StyleValue): string | null {
  if (propId !== 'columns' && propId !== 'gridTemplate') return null;
  const [decl] = styleToCss(propId, raw);
  if (!decl) return null;
  return `${GRID_CAP_VAR}: ${decl === `grid-template-columns: ${SITE_GRID_TRACKS}` ? SITE_GRID_COUNT : 'initial'}`;
}

/**
 * The items of the element `raw` names, each selector made whole by `wrap` (a converted component's `:global()`): its
 * children, and a responsive picture's image inside the `display: contents` picture a property that is not inherited
 * would otherwise stop at.
 */
export const gridItemsSelector = (raw: string, wrap: (sel: string) => string = (sel) => sel): string =>
  [`${raw} > *`, `${raw} > picture > img`].map(wrap).join(', ');

/**
 * On the editor's canvas only, where each code component sits in a `display: contents` wrapper of its own: what a grid
 * holds the wrapper to passes on to the component's root, wherever the wrapper is written (a page, a design, a slot of
 * converted code). At no weight, and never in the website, which has no wrappers.
 */
export const GRID_CAP_THROUGH_CODE_CSS = `:where([data-so-code]) > *,\n:where([data-so-code]) > picture > img {\n\t${GRID_CAP_VAR}: inherit;\n}`;
/** The number an item's start line clamps to, for its span to end by the grid's last line: unset for no number. */
const COLUMN_FROM_VAR = '--_so-column-from';
/** A start line `n` no further than the matched grid's last column. Unclamped in any other grid. */
const clampedLine = (n: number) => `min(${n}, var(${GRID_CAP_VAR}, ${n}))`;
/** A span of `n` that ends by the matched grid's last line, whatever line it starts on, and always takes one column. */
const clampedSpan = (n: number) => `span max(1, min(${n}, var(${GRID_CAP_VAR}, 999) + 1 - var(${COLUMN_FROM_VAR}, 1)))`;

/**
 * One property's declarations in the form custom CSS can hold, for a rule written again after a weaker custom
 * shorthand. A grid item's start line is written as the start and span that won at that size compose it.
 */
function literalCss(prop: string, value: StyleValue, won: { columnStart?: StyleValue; columnSpan?: StyleValue }): string[] {
  const out = styleToCss(prop, value);
  if (!out.length || (prop !== 'columnStart' && prop !== 'columnSpan')) return out;
  const read = (v: StyleValue | undefined) => String(v ?? '').trim();
  const span = read(won.columnSpan);
  const line = Number(read(won.columnStart)) || undefined;
  if (prop === 'columnStart') return [`grid-column-start: ${span === 'full' ? 1 : (line ?? 'auto')}`];
  // Plain numbers, which custom CSS can hold: a grid that matches the site's does not hold these to its columns.
  return [span === 'full' ? 'grid-column: 1 / -1' : `grid-column: ${line ?? `span ${Number(span)}`} / span ${Number(span)}`];
}

/**
 * Convert one style property into CSS declarations. A background image writes nothing here: only the generator
 * writes one, from the library's record of the picture (generator/background.ts).
 */
export function styleToCss(propId: string, raw: StyleValue): string[] {
  // A code part's own variable (shared/part-variables.ts), its stored `var:<id>` already resolved to the CSS name the
  // part's declaration gives it (liveVariables), which alone lets one through: its number, as the stylesheet reads it.
  if (isVariableCss(propId)) return typeof raw === 'number' && Number.isFinite(raw) ? [`${propId}: ${raw}`] : [];
  // A list, not a token link: read whole, so a hand-edited document with one bad layer writes nothing.
  if (propId === 'filter') return filterError(raw, isStrictColor) ? [] : [`filter: ${filterCss(raw as FilterValue)}`];
  // The same for a transform stack: its self perspective first, then each layer showing, or none.
  if (propId === 'transform') return transformError(raw) ? [] : [`transform: ${transformCss(raw as TransformValue)}`];
  if (propId === 'textShadow') return textShadowError(raw, isStrictColor) ? [] : [`text-shadow: ${textShadowCss(raw as TextShadowValue)}`];
  if (propId === 'transition' && typeof raw === 'object' && raw !== null)
    return isTransitionValue(raw) && !transitionError(raw) ? transitionCss(raw) : [];
  // A shape is written as it is stored, canonical; one a hand-edited document holds outside the grammar writes nothing.
  if (propId === 'clipPath') {
    const css = canonicalClipPath(raw);
    return css === null ? [] : [`clip-path: ${css}`];
  }
  if (typeof raw === 'object' && raw !== null && typeof raw.token !== 'string') return [];
  // A link holding more than its token (a strength) is read again: a hand-edited one on a property that cannot
  // take it, or with a strength out of range, writes nothing. Which token it names is not: a theme's may have any ID.
  if (typeof raw === 'object' && raw !== null && Object.keys(raw).length > 1 && linkShapeError(propId, raw)) return [];
  const value = typeof raw === 'string' ? raw.trim() : raw;
  if (CHECKED_AT_OUTPUT.has(propId) && validateStyleValue(propId, value)) return [];
  const v = cssValue(value);
  switch (propId) {
    case 'layout':
      if (value === 'stack') return ['display: flex', 'flex-direction: column'];
      if (value === 'row') return ['display: flex', 'flex-direction: row'];
      if (value === 'grid') return ['display: grid'];
      return ['display: block'];
    case 'columns':
      return [`grid-template-columns: repeat(${Number(value)}, minmax(0, 1fr))`];
    case 'containerType':
      return [`container-type: ${v}`];
    case 'align':
      return [`align-items: ${v}`];
    case 'justify':
      return [`justify-content: ${v}`];
    case 'order':
      return [`order: ${Number(value)}`];
    case 'wrap':
      return [`flex-wrap: ${value ? 'wrap' : 'nowrap'}`];
    case 'gridTemplate': {
      const parsed = parseGridTemplate(v);
      if (typeof parsed === 'string') return [];
      // The site's grid is its columns and the gutter between them: the gutter comes with them (#4902).
      if (parsed.css === SITE_GRID_TRACKS) return [`grid-template-columns: ${parsed.css}`, `column-gap: ${SITE_GRID_GAP}`];
      return [`grid-template-columns: ${parsed.css}`];
    }
    case 'gridAutoFlow':
      return [`grid-auto-flow: ${v}`];
    case 'gridTemplateRows': {
      const parsed = parseGridTemplate(v, 'rows');
      return typeof parsed === 'string' ? [] : [`grid-template-rows: ${parsed.css}`];
    }
    case 'gridAutoRows':
    case 'gridAutoColumns': {
      const sizes = parseAutoTracks(v);
      return sizes ? [`${propId === 'gridAutoRows' ? 'grid-auto-rows' : 'grid-auto-columns'}: ${sizes}`] : [];
    }
    case 'gridTemplateAreas': {
      const areas = canonicalGridAreas(v);
      return areas ? [`grid-template-areas: ${areas}`] : [];
    }
    case 'gridArea':
      // The start line a weaker Column start or Full width composes is let go, so only stronger numbers move its edges.
      return [`${COLUMN_LINE_VAR}: initial`, `${COLUMN_FROM_VAR}: initial`, `${COLUMN_FULL_VAR}: initial`, `grid-area: ${v}`];
    case 'columnStart':
      return value === 'auto'
        ? [`${COLUMN_LINE_VAR}: auto`, `${COLUMN_FROM_VAR}: initial`, COLUMN_START_DECL]
        : [`${COLUMN_LINE_VAR}: ${clampedLine(Number(value))}`, `${COLUMN_FROM_VAR}: ${clampedLine(Number(value))}`, COLUMN_START_DECL];
    case 'columnSpan':
      // Full width starts on line 1 whatever start a weaker rule chose; a count after it lets that start back.
      return value === 'full'
        ? [`${COLUMN_FULL_VAR}: 1`, COLUMN_START_DECL, 'grid-column-end: -1']
        : [`${COLUMN_FULL_VAR}: initial`, COLUMN_START_DECL, `grid-column-end: ${clampedSpan(Number(value))}`];
    case 'rowSpan':
      return [`grid-row: span ${Number(value)} / span ${Number(value)}`];
    case 'alignSelf':
      return [`align-self: ${v}`];
    case 'flexGrow':
      return [`flex-grow: ${Number(value)}`];
    case 'flexShrink':
      return [`flex-shrink: ${Number(value)}`];
    case 'gap':
      return [`gap: ${v}`];
    case 'rowGap':
      return [`row-gap: ${v}`];
    case 'columnGap':
      return [`column-gap: ${v}`];
    // Longhands, never the `columns` shorthand: a count set for one size must leave the width set for another.
    case 'columnCount':
      return [`column-count: ${v}`];
    case 'columnWidth':
      return [`column-width: ${v}`];
    case 'columnRuleStyle':
      return [`column-rule-style: ${v}`];
    case 'columnRuleWidth':
      return [`column-rule-width: ${v}`];
    case 'columnRuleColor':
      return [`column-rule-color: ${v}`];
    case 'multicolSpan':
      return [`column-span: ${v}`];
    case 'paddingBlock':
      return [`padding-block: ${v}`];
    case 'paddingInline':
      return [`padding-inline: ${v}`];
    case 'paddingBlockStart':
      return [`padding-block-start: ${v}`];
    case 'paddingBlockEnd':
      return [`padding-block-end: ${v}`];
    case 'paddingInlineStart':
      return [`padding-inline-start: ${v}`];
    case 'paddingInlineEnd':
      return [`padding-inline-end: ${v}`];
    case 'marginBlockStart':
      return [`margin-block-start: ${v}`];
    case 'marginBlockEnd':
      return [`margin-block-end: ${v}`];
    case 'marginInlineStart':
      return [`margin-inline-start: ${v}`];
    case 'marginInlineEnd':
      return [`margin-inline-end: ${v}`];
    case 'width':
      if (value === 'fill') return ['width: 100%'];
      if (value === 'fit') return ['width: fit-content'];
      return [`width: ${v}`];
    case 'maxWidth':
      return [`max-width: ${v}`];
    case 'minWidth':
      return [`min-width: ${v}`];
    case 'height':
      return [`height: ${v}`];
    case 'minHeight':
      return [`min-height: ${v}`];
    case 'maxHeight':
      return [`max-height: ${v}`];
    case 'overflow':
      return [`overflow: ${v}`];
    case 'marginInline':
      return [`margin-inline: ${v}`];
    case 'aspectRatio':
      return [`aspect-ratio: ${v}`];
    case 'objectFit':
      return [`object-fit: ${v}`];
    case 'objectPosition':
      return [`object-position: ${v}`];
    case 'textStyle': {
      const token =
        typeof value === 'object' && value !== null
          ? value.token
          : typeof value === 'string' && TEXT_TOKEN_RE.test(value.trim())
            ? value.trim()
            : null;
      if (token) {
        const base = tokenVar(token);
        return [
          `font-family: var(${base}-family)`,
          `font-size: var(${base}-size)`,
          `line-height: var(${base}-line-height)`,
          `font-weight: var(${base}-weight)`,
          `letter-spacing: var(${base}-tracking)`,
          `text-transform: var(${base}-transform, none)`,
          `font-feature-settings: var(${base}-features, normal)`,
          `font-variation-settings: var(${base}-variations, normal)`
        ];
      }
      return [];
    }
    case 'fontFamily':
      return [`font-family: ${v}`];
    case 'fontSize':
      return [`font-size: ${v}`];
    case 'fontWeight':
      return [`font-weight: ${v}`];
    case 'fontStyle':
      return [`font-style: ${v}`];
    case 'textTransform':
      return [`text-transform: ${v}`];
    case 'lineHeight':
      return [`line-height: ${v}`];
    case 'letterSpacing':
      return [`letter-spacing: ${v}`];
    case 'textDecorationLine':
      return [`text-decoration-line: ${v}`];
    case 'textDecorationStyle':
      return [`text-decoration-style: ${v}`];
    case 'textDecorationThickness':
      return [`text-decoration-thickness: ${v}`];
    case 'textDecorationColor':
      // A hand-edited literal is read again; a link was checked above.
      return typeof value === 'string' && !isEmittedColor(value) ? [] : [`text-decoration-color: ${v}`];
    case 'textDecorationSkipInk':
      return [`text-decoration-skip-ink: ${v}`];
    case 'truncate':
      // One property for the whole recipe, so a size or a look turns all of it on or off together. It is written
      // before the others of its rule (styleDeclOrder), so a line wrapping set beside it still wins.
      return value === 'ellipsis'
        ? ['white-space: nowrap', 'overflow: hidden', 'text-overflow: ellipsis']
        : ['white-space: normal', 'overflow: visible', 'text-overflow: clip'];
    case 'whiteSpace':
      return [`white-space: ${v}`];
    case 'wordBreak':
      return [`word-break: ${v}`];
    case 'overflowWrap':
      return [`overflow-wrap: ${v}`];
    case 'fontFeatureSettings':
    case 'fontVariationSettings': {
      // Only tags and numbers, in their one spelling: anything else writes nothing.
      const kind = propId === 'fontFeatureSettings' ? 'features' : 'variations';
      const css = typeof value === 'string' ? normalSettings(value, kind) : null;
      return css ? [`${kind === 'features' ? 'font-feature-settings' : 'font-variation-settings'}: ${css}`] : [];
    }
    case 'textAlign':
      return [`text-align: ${v}`];
    case 'color':
      return [`color: ${v}`];
    case 'background':
      return [`background: ${v}`];
    case 'border':
      return [`border: ${v}`];
    case 'borderBlockStart':
      return [`border-block-start: ${v}`];
    case 'borderBlockEnd':
      return [`border-block-end: ${v}`];
    case 'borderInlineStart':
      return [`border-inline-start: ${v}`];
    case 'borderInlineEnd':
      return [`border-inline-end: ${v}`];
    case 'radius':
      return [`border-radius: ${v}`];
    case 'radiusStartStart':
      return [`border-start-start-radius: ${v}`];
    case 'radiusStartEnd':
      return [`border-start-end-radius: ${v}`];
    case 'radiusEndStart':
      return [`border-end-start-radius: ${v}`];
    case 'radiusEndEnd':
      return [`border-end-end-radius: ${v}`];
    case 'shadow':
      return [`box-shadow: ${v}`];
    case 'opacity':
      return [`opacity: ${v}`];
    case 'backdropBlur': {
      // Safari before 18 reads only the prefixed property. A zero blur is none, which (unlike blur(0)) leaves the
      // element without a stacking context of its own.
      const filter = Number.parseFloat(String(value)) === 0 ? 'none' : `blur(${v})`;
      return [`-webkit-backdrop-filter: ${filter}`, `backdrop-filter: ${filter}`];
    }
    case 'mixBlendMode':
      return [`mix-blend-mode: ${v}`];
    case 'backgroundClip':
      // Safari and older Chromium read text clipping only from the prefixed property. Letters clipped to the
      // background show it only once their own fill is clear; any other clip gives them their colour back.
      return [
        `-webkit-background-clip: ${v}`,
        `background-clip: ${v}`,
        `-webkit-text-fill-color: ${v === 'text' ? 'transparent' : 'currentcolor'}`
      ];
    case 'outlineStyle':
      return [`outline-style: ${v}`];
    case 'outlineWidth':
      return [`outline-width: ${v}`];
    case 'outlineOffset':
      return [`outline-offset: ${v}`];
    case 'cursor':
      return [`cursor: ${v}`];
    case 'pointerEvents':
      return [`pointer-events: ${v}`];
    case 'outlineColor':
      // A hand-edited literal is read again; a link was checked above.
      return typeof value === 'string' && !isEmittedColor(value) ? [] : [`outline-color: ${v}`];
    case 'position':
      return [`position: ${v}`];
    case 'top':
    case 'right':
    case 'bottom':
    case 'left':
      return [`${propId}: ${v}`];
    case 'float':
    case 'clear':
      return [`${propId}: ${v}`];
    case 'zIndex':
      return [`z-index: ${Number(value)}`];
    case 'translateX':
    case 'translateY':
      // CSS has one translate property, so each axis sets its own variable and both write the pair: an axis set
      // by another rule (another size, a stronger layer) keeps its value.
      return [`${TRANSLATE_VARS[propId]}: ${v}`, TRANSLATE_DECL];
    case 'scale':
      return [`scale: ${Number(value)}`];
    case 'rotate':
      return [`rotate: ${Number(value)}deg`];
    case 'transformOrigin':
      return [`transform-origin: ${v}`];
    case 'perspectiveOrigin':
      return [`perspective-origin: ${v}`];
    case 'backfaceVisibility':
      return [`backface-visibility: ${v}`];
    case 'perspective':
      // Zero is no perspective, which CSS writes as none.
      return [`perspective: ${isZero(v, 'perspective') ? 'none' : v}`];
    case 'underlineReveal':
      // A line in the text's own colour, painted at the foot of the text and grown across it, so it draws in where a
      // transition animates background-size. It wraps with the text, and the usual underline gives way to it.
      return [
        'text-decoration-line: none',
        'background-image: linear-gradient(currentColor, currentColor)',
        'background-repeat: no-repeat',
        'background-position: 0 100%',
        `background-size: ${value === 'shown' ? '100%' : '0%'} ${UNDERLINE_THICKNESS}`
      ];
    case 'transition':
      // Its default duration is in styleFallbackCss, so a duration any rule sets for the element wins.
      return Object.hasOwn(PRESET_PROPERTIES, String(value))
        ? [`transition-property: ${PRESET_PROPERTIES[String(value)].join(', ') || 'none'}`]
        : [];
    case 'transitionDuration':
      return [`transition-duration: ${Number(value)}ms`];
    case 'transitionEasing': {
      // A named easing beyond CSS's keywords is written as its curve; a curve of the author's own as it is stored.
      const css = easingCss(value);
      if (css === null) return [];
      // A spring is `linear()` samples, written after a cubic-bezier() a browser without `linear()` keeps.
      const fallback = easingFallbackCss(value);
      return [...(fallback ? [`transition-timing-function: ${fallback}`] : []), `transition-timing-function: ${css}`];
    }
    case 'parallax': {
      const preset = Object.hasOwn(PARALLAX_PRESETS, String(value))
        ? PARALLAX_PRESETS[String(value) as keyof typeof PARALLAX_PRESETS]
        : undefined;
      return preset ? [`${PARALLAX_VARS.shift}: ${preset.shift}`, `${PARALLAX_VARS.scale}: ${preset.scale}`] : [];
    }
    case 'hidden':
      return value ? ['display: none'] : [];
    case 'customCss':
      // Read again here: a hand-edited document never reached validateStyleValue.
      return typeof value === 'string' ? parseCustomCss(value).decls : [];
  }
  return [];
}

/**
 * Declarations one style property needs beneath its own, at zero specificity on the same element (in a `:where()`
 * rule beside the property's rule): starting values any rule that names the element overrides. Each shift axis
 * starts both axes at 0, so the element never takes an axis from its parent (custom properties inherit); a
 * transition preset starts with a working duration. Nothing for a value styleToCss would not write.
 */
export function styleFallbackCss(propId: string, raw: StyleValue): string[] {
  if (!styleToCss(propId, raw).length) return [];
  // Text cut off needs a box with a width to run out of: a block, so an inline link or span has one, no wider than
  // what holds it. Beneath every rule that names the element: a theme's button keeps its own display, a hide still
  // hides, and an author's Max width wins. Show it all writes nothing here: a box that clips nothing does no harm, and
  // taking it back at no weight would undo a theme's own display, or lose to whichever stylesheet comes later.
  if (propId === 'truncate') return typeof raw === 'string' && raw.trim() === 'ellipsis' ? ['display: flow-root', 'max-width: 100%'] : [];
  // Neither comes from a grid item around this one.
  if (propId === 'columnStart' || propId === 'columnSpan')
    return [`${COLUMN_LINE_VAR}: initial`, `${COLUMN_FROM_VAR}: initial`, `${COLUMN_FULL_VAR}: initial`];
  if (propId === 'translateX' || propId === 'translateY') return [`${TRANSLATE_VARS.translateX}: 0px`, `${TRANSLATE_VARS.translateY}: 0px`];
  // A list times each of its properties itself.
  if (propId === 'transition' && typeof raw === 'string' && raw.trim() !== 'none')
    return [`transition-duration: ${TRANSITION_DEFAULT_DURATION}`];
  return [];
}

/** Where the generated CSS turns its own transitions off, whatever the theme does. */
export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
/**
 * Where an interactive state may move the element (shift, scale or turn it): only for visitors who have not asked for
 * reduced motion. For those who have, a card stays where it rests on hover and focus, and only how it looks changes.
 */
export const MOTION_OK_QUERY = '(prefers-reduced-motion: no-preference)';
/** The style properties that move an element as drawn, which a state applies only under MOTION_OK_QUERY. */
export const STATE_MOTION_PROPS: ReadonlySet<string> = new Set(['translateX', 'translateY', 'scale', 'rotate', 'transform']);

/**
 * Declarations one style property needs for visitors who ask for reduced motion, at zero specificity: a transition
 * set here (a preset, or a duration that animates every property) finishes at once, as the Foundation theme's
 * own rule does for everything, and starts at once despite any delay custom CSS adds. The generator writes them
 * itself, so a theme without that rule still honours it.
 */
export function styleReducedMotionCss(propId: string, raw: StyleValue): string[] {
  if (propId !== 'transition' && propId !== 'transitionDuration') return [];
  const css = styleToCss(propId, raw);
  // Nothing animates where the transition is none, or a list with nothing showing.
  return !css.length || css[0] === 'transition-property: none'
    ? []
    : ['transition-duration: 0.01ms !important', 'transition-delay: 0s !important'];
}

/** Each screen size's media query and the size a width falls in, from the one definition of the sizes. */
export { MEDIA_QUERIES, scopeForWidth };

/**
 * The width ranges container rules apply in, of the nearest query container around the element (see
 * `CONTAINER_SCOPES`). Exclusive, with no gap at fractional widths (a column's width rarely is a whole number, so
 * each upper bound is strict rather than .98px short): a sidebar column of a 1280px desktop page is narrow, its main
 * column wide.
 */
export const CONTAINER_QUERIES: Record<ContainerScope, string> = {
  'cq-narrow': '(width < 480px)',
  'cq-medium': '(min-width: 480px) and (width < 720px)',
  'cq-wide': '(min-width: 720px)'
};
/** The container width ranges as the editor and the assistant name them. */
export const CONTAINER_SCOPE_LABEL: Record<ContainerScope, string> = {
  'cq-narrow': 'Narrow container',
  'cq-medium': 'Medium container',
  'cq-wide': 'Wide container'
};
export const CONTAINER_SCOPE_RANGE: Record<ContainerScope, string> = {
  'cq-narrow': 'under 480px wide',
  'cq-medium': '480px to under 720px wide',
  'cq-wide': '720px wide and over'
};
/** How the container width ranges work, for the assistant's tools and the operation schema. */
export const CONTAINER_SCOPE_HELP =
  'Scope "cq-narrow" (under 480px), "cq-medium" (480px to under 720px) or "cq-wide" (720px and over) styles by the width of the nearest query container around it instead of the screen: set containerType "inline-size" (base) on a box its parent sizes, such as a column, and one card inside can stack in a narrow column and sit side by side in a wide one at the same screen size. They beat the screen sizes, apply nowhere without a query container around it, and cannot set hidden.';

/**
 * Why a container width range cannot hold `prop`, or null when it can. Visibility stays with the screen sizes: folding
 * a hide that holds in some containers into the sizes' own shows and hides would show or hide the wrong thing where a
 * screen size and a container range both apply.
 */
export function containerStyleError(prop: string): string | null {
  return prop === 'hidden'
    ? 'Hidden cannot change with the width of the container around it: show or hide it for screen sizes instead.'
    : null;
}

/**
 * The preview's preset widths, widest first, each in the screen size it is named for (scopeForWidth): Wide desktop's
 * 1920 is a Wide screen (1440px and over, #5384), Desktop's 1280 a Desktop one. Desktop stays the default.
 */
export const VIEWPORT_PRESETS = {
  wide: 1920,
  desktop: 1280,
  tablet: 834,
  phone: 390
} as const;
export type ViewportPreset = keyof typeof VIEWPORT_PRESETS;
/** Each preset width as the editor names it: the toolbar's buttons, note widths. */
export const VIEWPORT_PRESET_NAMES: Readonly<Record<ViewportPreset, string>> = {
  wide: 'Wide desktop',
  desktop: 'Desktop',
  tablet: 'Tablet',
  phone: 'Phone'
};

/** The preset `width` is, or null for a width no preset names. */
export function presetForWidth(width: number): ViewportPreset | null {
  return (Object.keys(VIEWPORT_PRESETS) as ViewportPreset[]).find((p) => VIEWPORT_PRESETS[p] === width) ?? null;
}

/** The nearest preset narrower or wider than `width`, a custom one too, or null past the narrowest or widest. */
export function neighbourPreset(width: number, direction: 'narrower' | 'wider'): ViewportPreset | null {
  // VIEWPORT_PRESETS is written widest first.
  const sizes = Object.keys(VIEWPORT_PRESETS) as ViewportPreset[];
  return (
    (direction === 'narrower' ? sizes.find((p) => VIEWPORT_PRESETS[p] < width) : sizes.findLast((p) => VIEWPORT_PRESETS[p] > width)) ?? null
  );
}

// ---------------------------------------------------------------------------
// The cascade the generated CSS gives one element
// ---------------------------------------------------------------------------

/**
 * A base-scope value that would break a narrower layout if it also applied on phones, so the generated CSS sets it
 * from tablet up only. A span wider than a phone's single column, or taller than one row, always is; `wideColumns` layers (variants and
 * placement overrides) also keep a multi-column grid off phones, so the component's own phone layout still applies.
 */
export function wideOnlyStyle(prop: string, value: unknown, wideColumns = false): boolean {
  // Only text and numbers read as a count: a hand-edited object is no span (and Number() can throw on one).
  const n = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  if (prop === 'columnSpan') return n > 1;
  // Any line, the first too, pins an item a phone's own columns would place.
  if (prop === 'columnStart') return n >= 1;
  // A phone's single column has no room to lay a tall card beside others: it keeps one row.
  if (prop === 'rowSpan') return n > 1;
  // Column sizes for all sizes are uneven or as-many-as-fit tracks: a phone keeps its own column count.
  if (prop === 'gridTemplate') return true;
  // Areas for all sizes are a wide layout too, and so is an item placed in one: a phone keeps its own grid.
  if (prop === 'gridTemplateAreas') return true;
  // Auto places the item by its order, as on a phone, so it applies at every size.
  if (prop === 'gridArea') return typeof value !== 'string' || value.trim() !== 'auto';
  if (!wideColumns) return false;
  return prop === 'columns' && n > 1;
}

/** Whether a source of styles sets column sizes for All sizes that the stylesheet writes (see `withColumnSizes`). */
export function columnSizesForAllSizes(styles: ResponsiveStyles | undefined): boolean {
  const template = styles?.base?.gridTemplate;
  return (
    template !== undefined &&
    template !== null &&
    !validateStyleValue('gridTemplate', typeof template === 'string' ? template.trim() : template)
  );
}

/**
 * One source of styles (a node's own, a variant's, a placement's) as the generated CSS writes it. Column sizes
 * override Columns: set for all sizes, they apply from tablet up (see `wideOnlyStyle`), and a column count the same
 * source sets for tablet or desktop is left out so it cannot win back those sizes. The All sizes count stays as the
 * phone layout. A template the stylesheet would not write overrides nothing.
 */
export function withColumnSizes(styles: ResponsiveStyles): ResponsiveStyles {
  if (!columnSizesForAllSizes(styles)) return styles;
  if (TABLET_AND_UP.sizes.every((size) => styles[size]?.columns === undefined)) return styles;
  const out: ResponsiveStyles = { ...styles };
  for (const size of TABLET_AND_UP.sizes) {
    if (out[size]?.columns === undefined) continue;
    const { columns: _overridden, ...rest } = out[size]!;
    out[size] = rest;
  }
  return out;
}

/**
 * "Hidden at all sizes" plus "visible on phone" is expressed by hiding only in the other ranges,
 * so the element keeps whatever display mode its own styles give it.
 *
 * A size whose rules reach a wider one (Desktop's reach Wide) writes its hide there too, so where the wider size is
 * shown again its `hidden: false` stays: the stylesheet then writes the narrower size's hide for its own band only
 * (see `hideKeptToBand`).
 */
export function resolveVisibility(styles: ResponsiveStyles): ResponsiveStyles {
  const ranges = SCREEN_SIZES;
  if (!ranges.some((r) => styles[r]?.hidden === false)) return styles;
  const out: ResponsiveStyles = structuredClone(styles);
  if (out.base) delete out.base.hidden;
  // What the element's own rules settle at a size: its sizes reaching it, the wider last, over All sizes.
  const hiddenAt = (r: ScreenSize) =>
    responsiveScopesAt(r).reduce<boolean | undefined>(
      (h, s) => (styles[s]?.hidden !== undefined ? styles[s]!.hidden === true : h),
      undefined
    ) === true;
  const hidden = new Map(ranges.map((r) => [r, hiddenAt(r)]));
  for (const r of ranges) if (out[r]) delete out[r]!.hidden;
  for (const r of ranges) {
    const reached = ranges.some((s) => s !== r && scopeAppliesAt(s, r) && out[s]?.hidden === true);
    // A size's own hide stays where a narrower one reaches it too, so a display its own rule writes (a layout) can't
    // show it again.
    if (hidden.get(r) && (!reached || styles[r]?.hidden === true)) out[r] = { ...(out[r] ?? {}), hidden: true };
    else if (!hidden.get(r) && reached) out[r] = { ...(out[r] ?? {}), hidden: false };
  }
  return out;
}

/**
 * Whether the hide folded styles write at `scope` is written for that size's own band only: a wider size it reaches is
 * shown again (see resolveVisibility).
 */
export function hideKeptToBand(folded: ResponsiveStyles, scope: ResponsiveScope): boolean {
  return (
    scope !== 'base' &&
    folded[scope]?.hidden === true &&
    SCREEN_SIZES.some((s) => s !== scope && scopeAppliesAt(scope, s) && folded[s]?.hidden === false)
  );
}

/** One layer of style rules on an element. Layers are given weakest first, in the order the stylesheet writes them. */
export interface StyleLayer {
  styles: ResponsiveStyles | undefined;
  /** How many classes its selectors carry: a stronger layer wins at every size, whatever its media query. */
  strength: number;
  /** Variants and placement overrides: multi-column values set for all sizes apply from tablet up. */
  wideColumns?: boolean;
  /**
   * Variants and placement overrides: the weaker rules a `hidden: false` here undoes. The stylesheet writes a restoring
   * display only at the sizes where one of these hides the element (see the generator's `unhider`).
   */
  unhides?: Array<ResponsiveStyles | undefined>;
  /** A design's own change to a placed code component, which reads each `hidden: false` of it as the marker that shows its root. */
  marks?: boolean;
  /**
   * Layers from different definitions' stylesheets, each written whole before the next: between two as strong, the
   * later block wins whatever the media or container query. Read where a container width is in play (styleWinnerInRange).
   */
  block?: number;
  /** The look of a component's design this layer holds (see `designLayers`), when it is one: for naming it to authors. */
  look?: { axis: string; variant: string };
}

const CASCADE_SIZES = SCREEN_SIZES;
type Size = ScreenSize;
/** Where a rule sits in the stylesheet (see BUCKET_ORDER): a block of screen-size rules, or the container ranges'. */
type Bucket = ScreenBucket | 'container';
/** Style properties that write the same CSS property, so only one of them takes effect at a size. */
const CSS_CHANNEL: Record<string, string> = { columns: 'grid-template-columns', gridTemplate: 'grid-template-columns' };

/** The other style properties that write the same CSS property as `prop` (a grid template for columns). */
export function cssRivals(prop: string): string[] {
  const channel = CSS_CHANNEL[prop];
  return channel ? Object.keys(CSS_CHANNEL).filter((k) => k !== prop && CSS_CHANNEL[k] === channel) : [];
}

/**
 * The style property that wins over `prop` at one scope, when both write the same CSS: a rival set there that
 * `prop` is unset beside or that comes later in the rule, or (for a value of `prop` the stylesheet never writes,
 * such as a column count Column sizes for All sizes replace) its rival. A rival is read from the written styles,
 * since one `withColumnSizes` leaves out wins nothing.
 */
export function winningRival(prop: string, scope: string, styles: ResponsiveStyles | undefined): string | undefined {
  const at = (src: ResponsiveStyles | undefined) => (src as Record<string, Record<string, StyleValue> | undefined> | undefined)?.[scope];
  const written = styles ? withColumnSizes(styles) : styles;
  return (
    cssRivals(prop).find(
      (r) => at(written)?.[r] !== undefined && (at(styles)?.[prop] === undefined || styleDeclOrder(r) > styleDeclOrder(prop))
    ) ?? (at(styles)?.[prop] !== undefined && at(written)?.[prop] === undefined ? cssRivals(prop)[0] : undefined)
  );
}

/**
 * Where a property's declarations sit inside one rule: composite text styles and gaps first so the specific ones
 * win, custom CSS after the named properties, and visibility last so it can override the display a layout sets.
 */
export function styleDeclOrder(prop: string): number {
  if (prop === 'textStyle' || prop === 'gap' || prop === 'gridArea' || prop === 'truncate') return 0;
  // A line set beside a drawn underline, which turns the usual one off, is the one asked for.
  if (prop === 'textDecorationLine') return 1.5;
  // A transition list times every property it names: after Duration and Easing, so it wins their longhands in its own
  // rule. A preset writes only transition-property, so its place changes nothing.
  if (prop === 'transition') return 1.5;
  return prop === 'customCss' ? 2 : prop === 'hidden' ? 3 : 1;
}

/**
 * How much stronger a layer's `selected` rules count than the layer's other rules: a chosen button's rule is written
 * heavier than every layer's resting, hover, focus and pressed rules (see SELECTED_WEIGHT in the generator), so it
 * wins over them whatever layer they are in, and layers keep their order among selected rules.
 */
export const SELECTED_STATE_BOOST = 100;

/** `bucket`: where it applies; `rank`: the block it is written in, when that differs (a band inside Desktop's block). */
type CascadeDecl = {
  prop: string;
  value: StyleValue;
  bucket: Bucket;
  rank?: Bucket;
  strength: number;
  block: number;
  index: number;
  seq: number;
};

/** The scope whose visibility setting decides a screen size in one layer's own rules: the last reaching it to set one. */
const decidesVisibility = (styles: ResponsiveStyles, size: Size) =>
  responsiveScopesAt(size).findLast((s) => styles[s]?.hidden !== undefined);

/** Every declaration layers of rules write for one element, and how they rank, as the generated CSS cascades them. */
function cascadeOf(layers: StyleLayer[], { inertShows = true, range }: { inertShows?: boolean; range?: ContainerScope } = {}) {
  const decls: CascadeDecl[] = [];
  layers.forEach((layer, index) => {
    const raw = layer.styles;
    if (!raw) return;
    // Stylesheet blocks are told apart only with a container width in play, where a definition's container rules come
    // after its screen sizes but before the next definition's block.
    const push = (prop: string, value: StyleValue, bucket: Bucket, rank?: Bucket) =>
      decls.push({ prop, value, bucket, rank, strength: layer.strength, block: range ? (layer.block ?? 0) : 0, index, seq: decls.length });
    // Where a weaker rule hides the element, so a `hidden: false` here writes a display that shows it again.
    const weakerHides = (size: Size) => !!layer.unhides?.some((l) => responsiveScopesAt(size).some((s) => l?.[s]?.hidden === true));
    // Visibility is folded the way the stylesheet writes it: a hide with sizes shown again hides in the others.
    const folded = resolveVisibility(withColumnSizes(raw));
    for (const scope of RESPONSIVE_SCOPES) {
      for (const [prop, value] of Object.entries(folded[scope] ?? {})) {
        if (value === undefined) continue;
        // A `hidden: false` that undoes no weaker hide writes nothing: it decides nothing in the stylesheet. One left at a
        // size by the folding stops a narrower size's own hide reaching it (see resolveVisibility), so it shows it.
        if (!inertShows && prop === 'hidden' && value === false && !layer.marks && scope === 'base') continue;
        push(prop, value, scope === 'base' && wideOnlyStyle(prop, value, layer.wideColumns) ? 'tabletAndUp' : scope);
      }
      // A size shown again (the folding removed the value): a display that undoes a weaker hide there. One reaching a
      // wider size it decides (Desktop's, on a Wide screen) undoes a weaker hide there too, as the generator writes it.
      if (scope !== 'base' && raw[scope]?.hidden === false) {
        if (weakerHides(scope) || layer.marks) push('hidden', false, scope);
        else
          for (const size of CASCADE_SIZES)
            if (size !== scope && scopeAppliesAt(scope, size) && decidesVisibility(raw, size) === scope && weakerHides(size))
              // Written in a band inside the show's own block (see addRules), where it ranks.
              push('hidden', false, size, scope);
      }
    }
    // Shown at every size: in each size it does not set itself, a display that undoes a weaker hide there.
    if (raw.base?.hidden === false)
      for (const size of CASCADE_SIZES)
        if (responsiveScopesAt(size).every((s) => s === 'base' || raw[s]?.hidden === undefined) && (weakerHides(size) || layer.marks))
          push('hidden', false, size);
    // A container width range in play: its rules, written after every screen size of the same stylesheet. They never
    // hide or show (see containerStyleError).
    if (range)
      for (const [prop, value] of Object.entries(raw[range] ?? {}))
        if (value !== undefined && prop !== 'hidden') push(prop, value, 'container');
  });
  // Within one rule, declarations are written in the generator's order, so the later one wins a shared CSS property.
  const inRule = (a: CascadeDecl, b: CascadeDecl) => styleDeclOrder(a.prop) - styleDeclOrder(b.prop) || a.prop.localeCompare(b.prop);
  const rankOf = (d: CascadeDecl) => BUCKET_ORDER[d.rank ?? d.bucket];
  const beats = (a: CascadeDecl, b: CascadeDecl | undefined) =>
    !b ||
    a.strength > b.strength ||
    (a.strength === b.strength &&
      (a.block > b.block ||
        (a.block === b.block &&
          (rankOf(a) > rankOf(b) || (rankOf(a) === rankOf(b) && (a.index > b.index || (a.index === b.index && inRule(a, b) >= 0)))))));
  // One shown-again result per hide a layout overrides, so a value for every size is recognised at each size too.
  const unhidden = new Map<CascadeDecl, CascadeDecl>();
  const winners = (applies: (bucket: Bucket) => boolean) => {
    const best = new Map<string, CascadeDecl>();
    for (const d of decls) {
      const channel = CSS_CHANNEL[d.prop] ?? d.prop;
      if (applies(d.bucket) && beats(d, best.get(channel))) best.set(channel, d);
    }
    // A hide is a `display: none`, and every layout writes a display too: a layout that wins over the hide shows it.
    const hide = best.get('hidden');
    if (hide?.value === true && decls.some((d) => d.prop === 'layout' && applies(d.bucket) && beats(d, hide))) {
      if (!unhidden.has(hide)) unhidden.set(hide, { ...hide, value: false });
      best.set('hidden', unhidden.get(hide)!);
    }
    return [...best.values()];
  };
  return { decls, beats, winners };
}

/** The buckets whose rules apply at one size. */
const appliesAt = (size: Size) => (b: Bucket) => b === 'container' || screenBucketAppliesAt(b, size);

/**
 * The rule that wins one property at one screen size where a width range of the element's query container holds too,
 * as the generated CSS cascades them: a range's rules are written after every screen size of the same stylesheet, so
 * they beat any rule as strong there, while a stronger layer beats them. `layer` is the winner's index in `layers`,
 * `scope` the rule it is in. Undefined when nothing sets the property there, or another property writing the same CSS
 * wins (Column sizes over Columns).
 */
export function styleWinnerInRange(
  layers: StyleLayer[],
  size: Size,
  range: ContainerScope,
  prop: string
): { value: StyleValue; layer: number; scope: 'base' | Size | ContainerScope } | undefined {
  const winner = cascadeOf(layers, { range })
    .winners(appliesAt(size))
    .find((d) => d.prop === prop);
  return (
    winner && {
      value: winner.value,
      layer: winner.index,
      scope: winner.bucket === 'tabletAndUp' ? 'base' : winner.bucket === 'container' ? range : winner.bucket
    }
  );
}

/**
 * The value each style property gets from layers of rules, as the generated CSS cascades them. Each size holds the
 * winner at that size: the strongest layer that sets the property there, then the rule written last (base, then
 * tablet-and-up, then the size's own block), then the later layer. Properties that write the same CSS property
 * (columns and a grid template) compete as one. `base` holds the winner among values that apply at every size, when
 * it is what some size shows, so a size never needs to fall back to it: a value kept off phones is in tablet and
 * desktop only.
 */
export function cascadeStyles(layers: StyleLayer[]): ResponsiveStyles {
  const { winners, beats } = cascadeOf(layers);
  const values = (list: CascadeDecl[]) => Object.fromEntries(list.map((d) => [d.prop, d.value]));
  // A side a Border beats, or a corner a Corner radius beats, is left out: the shorthand alone sets it there (#6836).
  const unbeaten = (list: CascadeDecl[]) => {
    const wholes = list.filter((d): d is CascadeDecl & { prop: PartShorthand } => Object.hasOwn(SHORTHAND_PARTS, d.prop));
    return list.filter((d) => !wholes.some((whole) => SHORTHAND_PARTS[whole.prop].includes(d.prop) && beats(whole, d)));
  };
  const out: ResponsiveStyles = {};
  const shown = new Set<CascadeDecl>();
  for (const size of CASCADE_SIZES) {
    const at = unbeaten(winners(appliesAt(size)));
    at.forEach((d) => shown.add(d));
    if (at.length) out[size] = values(at);
  }
  // A value for every size that no size shows (each overrides it) is not what the design gives any size.
  const base = winners((b) => b === 'base').filter((d) => shown.has(d));
  if (base.length) out.base = values(base);
  return out;
}

/** Spacing styles for both sides of an axis, and the styles for each of those sides alone. */
export const SPACING_PAIRS: Record<string, [string, string]> = {
  paddingBlock: ['paddingBlockStart', 'paddingBlockEnd'],
  paddingInline: ['paddingInlineStart', 'paddingInlineEnd'],
  marginInline: ['marginInlineStart', 'marginInlineEnd']
};

/**
 * The sides a spacing pair (Vertical padding) does not reach at each size, because a style for that side alone
 * (Padding top) beats it there as the generated CSS cascades them: a side's own value written later in the same rule,
 * at a size of its own, or in a stronger layer. Only sizes where the pair is set somewhere are listed.
 */
export function pairSidesOverridden(layers: StyleLayer[], pair: string): Partial<Record<Size, string[]>> {
  const sides = SPACING_PAIRS[pair];
  if (!sides) return {};
  const { winners, beats } = cascadeOf(layers);
  const out: Partial<Record<Size, string[]>> = {};
  for (const size of CASCADE_SIZES) {
    const at = winners(appliesAt(size));
    const whole = at.find((d) => d.prop === pair);
    if (!whole) continue;
    const over = sides.filter((side) => {
      const own = at.find((d) => d.prop === side);
      return !!own && beats(own, whole);
    });
    if (over.length) out[size] = over;
  }
  return out;
}

/**
 * Shorthands and the properties they also set. One rule writes a shorthand before them (see `styleDeclOrder` and the
 * alphabetical order after it), so inside one rule each of them beats its shorthand.
 */
const SHORTHANDS: Record<string, string[]> = {
  gap: ['rowGap', 'columnGap'],
  textStyle: [
    'fontFamily',
    'fontSize',
    'lineHeight',
    'fontWeight',
    'letterSpacing',
    'textTransform',
    'fontFeatureSettings',
    'fontVariationSettings'
  ],
  paddingBlock: ['paddingBlockStart', 'paddingBlockEnd'],
  paddingInline: ['paddingInlineStart', 'paddingInlineEnd'],
  marginInline: ['marginInlineStart', 'marginInlineEnd'],
  border: BORDER_SIDES,
  radius: RADIUS_CORNERS,
  gridArea: ['columnStart', 'columnSpan', 'rowSpan']
};

/** The CSS properties one style property's declarations set (custom properties left out). */
export function cssNames(prop: string, value: StyleValue): string[] {
  // A background image paints through these, written by the generator alone.
  if (prop === 'backgroundImage') return isBackgroundImageValue(value) ? backgroundLonghands(value) : [];
  const decls =
    prop === 'customCss'
      ? typeof value === 'string'
        ? parseCustomCss(value).decls
        : []
      : prop === 'hidden'
        ? ['display: none']
        : styleToCss(prop, value);
  // A spring writes its timing function twice (a fallback, then linear()): named once.
  return [...new Set(decls.map((d) => d.slice(0, d.indexOf(':')).trim().toLowerCase()).filter((p) => p && !p.startsWith('--')))];
}

/** Display values a browser takes. */
const DISPLAY_VALUE =
  /^(none|contents|inline-block|inline-flex|inline-grid|inline-table|table-[a-z-]+|ruby-[a-z]+|revert|revert-layer|initial|inherit|unset|(block|inline|run-in|flow|flow-root|flex|grid|table|ruby|list-item)(\s+(block|inline|run-in|flow|flow-root|flex|grid|table|ruby|list-item))*)$/i;

/** Shorthands whose longhands are not named after them. */
const SHORTHAND_SETS: Record<string, string[]> = {
  gap: ['row-gap', 'column-gap'],
  'place-items': ['align-items', 'justify-items'],
  'place-content': ['align-content', 'justify-content'],
  'place-self': ['align-self', 'justify-self'],
  'flex-flow': ['flex-direction', 'flex-wrap'],
  'grid-area': ['grid-row', 'grid-column', 'grid-row-start', 'grid-row-end', 'grid-column-start', 'grid-column-end'],
  columns: ['column-count', 'column-width']
};

/** Every custom CSS text in a set of styles, at whatever size, state or container width it is set. */
function customCssIn(value: unknown): string[] {
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([k, v]) => (k === 'customCss' && typeof v === 'string' ? [v] : customCssIn(v)));
}

/** The keywords any CSS property takes, which a shorthand passes to every one of its longhands. */
const CSS_WIDE = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer']);
/** The longhands of a transition other than its behaviour: what a transition list writes. */
const TRANSITION_TIMED = ['transition-property', 'transition-duration', 'transition-timing-function', 'transition-delay'];

/**
 * What a custom `transition` shorthand still sets once stronger declarations set the rest (`names`): its
 * `transition-behavior`, one entry for each of its transitions as written, so CSS pairs them with the properties as it
 * did. Null when it is not a transition shorthand, or something besides its behaviour would still show through.
 */
function transitionBehaviourLeft(decl: string, names: string[]): string | null {
  const at = decl.indexOf(':');
  if (decl.slice(0, at) !== 'transition' || !TRANSITION_TIMED.every((n) => names.includes(n))) return null;
  // A variable's own value cannot be read here, so its behaviour cannot be either.
  if (/var\(/i.test(decl)) return null;
  // A CSS-wide keyword sets the behaviour the same way.
  const whole = decl
    .slice(at + 1)
    .trim()
    .toLowerCase();
  if (CSS_WIDE.has(whole)) return `transition-behavior: ${whole}`;
  // Its transitions, split at the commas between them, not those inside a function such as cubic-bezier().
  const items: string[] = [''];
  let depth = 0;
  for (const ch of decl.slice(at + 1)) {
    depth += ch === '(' ? 1 : ch === ')' ? -1 : 0;
    if (ch === ',' && depth === 0) items.push('');
    else items[items.length - 1] += ch;
  }
  // The keyword as a word of its own: after a space or a function's closing bracket, before nothing more of a name.
  const each = items.map((t) => (/(^|[\s)])allow-discrete(?![\w-])/i.test(t.trim()) ? 'allow-discrete' : 'normal'));
  return `transition-behavior: ${each.join(', ')}`;
}

/** Whether CSS shorthand `short` also sets `long` (`padding` sets `padding-inline-start`; `gap` sets `row-gap`). */
function covers(short: string, long: string): boolean {
  if (Object.hasOwn(SHORTHAND_SETS, short)) return SHORTHAND_SETS[short].includes(long);
  // `inset` is the four offsets, and their logical names.
  if (short === 'inset') return isInsetSide(long) || long.startsWith('inset-');
  if (short === 'border-radius') return /^border-[a-z-]+-radius$/.test(long);
  // `border` resets each side's width, style and colour, never the corners or an image; `background` never its blend mode.
  if (short === 'border' && /radius|image/.test(long)) return false;
  if (short === 'background' && long === 'background-blend-mode') return false;
  // `overflow` is its two directions; `overflow-wrap`, only named like them, breaks words.
  if (short === 'overflow') return long === 'overflow-x' || long === 'overflow-y';
  // `text-decoration` resets its line, style, colour and thickness, never whether it skips letters.
  if (short === 'text-decoration' && long === 'text-decoration-skip-ink') return false;
  // `outline` resets its width, style and colour, never how far off it sits.
  if (short === 'outline' && long === 'outline-offset') return false;
  return long.startsWith(`${short}-`);
}

/**
 * A background colour and a background image never undo each other: wherever an element can carry a picture, its
 * background shorthand paints the picture's longhands again from the picture's variables (generator/background.ts).
 */
const PAINTED = new Set(['background', 'backgroundImage', 'backgroundClip']);
const paintedApart = (a: string, b: string) => a !== b && PAINTED.has(a) && PAINTED.has(b);

/** A column start and a column span both write the start line, composed so that neither undoes the other. */
const placedApart = (a: string, b: string) => (a === 'columnStart' && b === 'columnSpan') || (a === 'columnSpan' && b === 'columnStart');

/** A single corner's own CSS property. */
const CORNER_CSS = /^border-[a-z]+-[a-z]+-radius$/;
/**
 * Borders and corners are compared as families when states and container widths are folded, so a side, a colour or a
 * physical edge never slips past its shorthand. Two different corners set nothing in common.
 */
function sameFamily(a: string, b: string): boolean {
  if (CORNER_CSS.test(a) && CORNER_CSS.test(b)) return a === b;
  const family = (n: string) => (n.includes('radius') ? 'radius' : n.startsWith('border') ? 'border' : n);
  return family(a) === family(b);
}

/** Whether two sets of CSS properties set any property in common. */
const overlap = (a: string[], b: string[]) => a.some((x) => b.some((y) => x === y || covers(x, y) || covers(y, x)));
/** Whether two sets of CSS properties set any property in common, a shorthand and its longhands included. */
export const cssNamesOverlap = overlap;
/** Whether a CSS property sets all of another: the same property, or a shorthand of it. */
export const cssCovers = (a: string, b: string) => a === b || covers(a, b);
/** The longhands a CSS shorthand sets, where they are all it sets and each can be told apart (`gap`, `padding-block`). */
export function cssParts(short: string): readonly string[] | null {
  if (Object.hasOwn(SHORTHAND_SETS, short)) return SHORTHAND_SETS[short];
  if (short === 'inset') return INSET_SIDES;
  // A border's image reset is left out: the Border control never sets one, so its sides are all it shows.
  if (short === 'border') return ['border-block-start', 'border-block-end', 'border-inline-start', 'border-inline-end'];
  if (/^border-(block|inline)-(start|end)$/.test(short) || short === 'outline')
    return [`${short}-width`, `${short}-style`, `${short}-color`];
  if (/^(padding|margin|inset|border)-(block|inline)$/.test(short)) return [`${short}-start`, `${short}-end`];
  return null;
}
/** The style properties a composite one also sets (Gap its row and column gaps), so inside one rule each beats it. */
/**
 * Properties that also write what another sets, without being its shorthand to the panel: a stronger one drops the
 * other when layers are folded into one rule, where the other would otherwise be written after it and win.
 */
const FLATTEN_COVERS: Record<string, string[]> = { truncate: ['whiteSpace'], underlineReveal: ['textDecorationLine'] };
export const STYLE_SHORTHANDS: Readonly<Record<string, readonly string[]>> = SHORTHANDS;
/** Every property another one also sets, by the one that sets it: its shorthand's parts and what it covers otherwise. */
export const STYLE_COVERS: Readonly<Record<string, readonly string[]>> = { ...SHORTHANDS, ...FLATTEN_COVERS };

export interface FlattenOptions {
  /** The single rule the result is written as: a placement's override (`true`) keeps multi-column values off phones. */
  wideColumns?: boolean;
  /** The result styles a link, whose background goes through the button's own variable, not `background`. */
  link?: boolean;
  /**
   * The first layers stay in force beneath the result (a placed component's own design): what they win is left to
   * them, except where the result would now override them.
   */
  beneath?: number;
  /**
   * The display the stylesheet gives an element shown again over a weaker hide, where no layout sets one (see the
   * generator's `unhider`).
   */
  shownDisplay?: (size: Size) => string | null;
  /**
   * A stylesheet the layers do not show styles the element too (a code component's own): nothing it could have set is
   * made up in place of what goes.
   */
  unseen?: boolean;
  /** Called when the custom CSS of every layer together is more than one element's custom CSS can hold. */
  tooMuch?: () => never;
}

/**
 * Layers of rules on one element folded into the one set of styles that renders the same as a single rule: what an
 * element detached from its component keeps. At each size the cascade's winner stays, except a property its
 * shorthand beats (the shorthand alone sets it then), and every layer's custom CSS applies in cascade order minus what
 * a stronger property sets. Display is decided once: the declaration that sets it last, across every layer (a hide, a
 * layout, custom CSS, or the display a show writes), is the only one written.
 */
export function flattenStyles(layers: StyleLayer[], opts: FlattenOptions = {}): ResponsiveStyles {
  // A `hidden: false` that undoes nothing writes nothing, unless a code component reads it (as a marker).
  const { decls, beats, winners } = cascadeOf(layers, { inertShows: false });
  const beneath = opts.beneath ?? 0;
  const own = (d: CascadeDecl) => d.index >= beneath;
  // Whether a single transition is set in custom CSS, in any layer, at any size, state or container width.
  const loneTransition =
    !opts.unseen &&
    layers
      .flatMap((l) => customCssIn(l.styles))
      .flatMap((css) => parseCustomCss(css).decls)
      .filter((d) => /^transition(-behavior)?:/.test(d)).length === 1;
  // What a declaration sets besides display, which is decided on its own below.
  const names = (d: CascadeDecl) => (opts.link && d.prop === 'background' ? [] : cssNames(d.prop, d.value)).filter((n) => n !== 'display');
  const bySize = {} as Record<Size, StyleProps>;
  for (const size of CASCADE_SIZES) {
    const applies = appliesAt(size);
    const best = new Map(winners(applies).map((d) => [d.prop, d]));
    for (const [short, longs] of Object.entries({ ...SHORTHANDS, ...FLATTEN_COVERS })) {
      const s = best.get(short);
      if (s) for (const l of longs) if (best.has(l) && beats(s, best.get(l))) best.delete(l);
    }
    best.delete('customCss');
    best.delete('hidden');
    const named = [...best.values()];
    const wonAt = new Map(named.map((d) => [d.prop, d.value]));
    // A layer with a value kept off phones writes its custom CSS again in that tablet-and-up rule, after it.
    const tabletAndUpAgain = (d: CascadeDecl): CascadeDecl =>
      screenBucketAppliesAt('tabletAndUp', size) &&
      d.bucket === 'base' &&
      decls.some((x) => x.index === d.index && x.bucket === 'tabletAndUp' && styleToCss(x.prop, x.value).length)
        ? { ...d, bucket: 'tabletAndUp' }
        : d;
    const custom = decls
      .filter((d) => d.prop === 'customCss' && applies(d.bucket) && typeof d.value === 'string')
      .map(tabletAndUpAgain)
      .sort((a, b) => (a === b ? 0 : beats(a, b) ? 1 : -1));
    // Custom CSS from every layer applies, the stronger written later. A declaration a stronger property also sets
    // goes; one that sets more than a stronger property (a shorthand) stays, with that property's own after it.
    const written: string[] = [];
    for (const c of custom) {
      if (!own(c)) continue;
      const stronger = named.filter((n) => beats(n, c));
      for (const decl of parseCustomCss(String(c.value)).decls) {
        const p = decl.slice(0, decl.indexOf(':'));
        if (p === 'display' || stronger.some((n) => names(n).some((q) => q === p || covers(q, p)))) continue;
        // Written again in the order one rule writes them, so a shorthand among them comes before its own longhands.
        const under = stronger
          .filter((n) => names(n).some((q) => covers(p, q)))
          .sort((a, b) => styleDeclOrder(a.prop) - styleDeclOrder(b.prop) || a.prop.localeCompare(b.prop));
        // A background image cannot be written in custom CSS: it keeps its picture, and the shorthand over it goes.
        if (under.some((n) => n.prop === 'backgroundImage')) continue;
        const won = { columnStart: wonAt.get('columnStart'), columnSpan: wonAt.get('columnSpan') };
        const replayed = under
          .flatMap((n) => literalCss(n.prop, n.value, won))
          .filter((d) => !d.startsWith('--') && !d.startsWith('display'));
        const refusals = replayed.map((d) => parseCustomCss(d).error);
        const again = replayed.filter((_, i) => !refusals[i]);
        if (again.length < replayed.length) {
          // A transition list too long to write again (a spring's timing): the list sets every longhand of a transition
          // shorthand beneath it but its behaviour, so that alone is written, as the shorthand left it. Only when it is the
          // one transition any custom CSS sets, so nothing else's behaviour (a nested component's, another size's) is in play.
          const tooLong = refusals.every((e) => !e || e === CUSTOM_CSS_TOO_LONG);
          const behaviour = tooLong && loneTransition ? transitionBehaviourLeft(decl, under.flatMap(names)) : null;
          if (behaviour) written.push(behaviour);
          // What the stronger property writes cannot go in custom CSS: it keeps its value, and the shorthand goes.
          continue;
        }
        written.push(decl, ...again);
      }
    }
    // Beneath stays in force, and the result is written over it: where a weaker property of the result would now beat
    // a stronger one beneath on a CSS property they share, the one beneath is written too, after it in the rule, unless
    // something of the result's own beats it there (custom CSS included).
    const ownWins = named.filter(own);
    const ownCustom = custom.filter(own);
    for (const q of named.filter((d) => !own(d))) {
      if (
        !ownWins.some(
          (p) => p !== q && !paintedApart(p.prop, q.prop) && !placedApart(p.prop, q.prop) && overlap(names(p), names(q)) && beats(q, p)
        )
      )
        continue;
      if (
        [...ownWins, ...ownCustom].some(
          (r) => !paintedApart(r.prop, q.prop) && !placedApart(r.prop, q.prop) && overlap(names(r), names(q)) && beats(r, q)
        )
      )
        continue;
      best.set(q.prop, { ...q, index: beneath });
    }
    // Display: every declaration that sets it at this size, ranked as the stylesheets rank them. A show writes its
    // display first in its rule, before the rule's own declarations.
    type Display = { d: CascadeDecl; order: number; value: string };
    // The last display a list of declarations sets that a browser takes (it skips a value it does not know).
    const displayOf = (decl: string[]) =>
      decl
        .filter((x) => x.startsWith('display:'))
        .map((x) => x.slice(8).trim())
        .filter((v) => DISPLAY_VALUE.test(v))
        .at(-1);
    const candidates: Display[] = [];
    for (const d of decls) {
      if (!applies(d.bucket)) continue;
      if (d.prop === 'hidden' && d.value === true) candidates.push({ d, order: styleDeclOrder('hidden'), value: 'none' });
      else if (d.prop === 'layout') {
        const v = displayOf(styleToCss('layout', d.value));
        if (v) candidates.push({ d, order: styleDeclOrder('layout'), value: v });
      } else if (d.prop === 'customCss' && typeof d.value === 'string') {
        // A browser ignores a bad display value. For the cascade only, check each declaration
        // separately, so it cannot erase a valid display earlier in the same rule.
        const v = displayOf(d.value.split(';').flatMap((part) => parseCustomCss(part).decls));
        if (v) candidates.push({ d: tabletAndUpAgain(d), order: styleDeclOrder('customCss'), value: v });
      } else if (d.prop === 'hidden' && d.value === false) {
        // The display a show writes: the layout the layers give it, or what the theme gives its kind of element.
        const layout = decls.filter((x) => x.prop === 'layout' && applies(x.bucket)).at(-1);
        const v = (layout && displayOf(styleToCss('layout', layout.value))) || opts.shownDisplay?.(size) || '';
        candidates.push({ d, order: -1, value: layers[d.index]?.marks ? 'shown' : v });
      }
    }
    const rank = (c: Display) => [c.d.strength, BUCKET_ORDER[c.d.rank ?? c.d.bucket], c.d.index, c.order];
    const later = (a: Display, b: Display) => {
      const [x, y] = [rank(a), rank(b)];
      for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i];
      return true;
    };
    const shown = candidates.reduce<Display | undefined>((w, c) => (!w || later(c, w) ? c : w), undefined);
    const props: StyleProps = {};
    for (const d of best.values()) if (own(d)) props[d.prop] = d.value;
    const ownLayout = best.has('layout') && own(best.get('layout')!);
    // Written only where the result's own rule decides it: the winner is its own, or its own layout would override one beneath.
    if (shown && (own(shown.d) || ownLayout)) {
      if (shown.value === 'none') props.hidden = true;
      else if (shown.value === 'shown') props.hidden = false;
      else if (!(shown.d.prop === 'layout' && own(shown.d) && ownLayout)) {
        if (shown.value) written.push(`display: ${shown.value}`);
      }
    }
    if (written.length) {
      const text = written.join('; ');
      if (parseCustomCss(text).error) {
        opts.tooMuch?.();
        // Without a refusal, the declarations written last win, so the earliest go first.
        while (written.length > 1 && parseCustomCss(written.join('; ')).error) written.shift();
      }
      const kept = written.join('; ');
      if (!parseCustomCss(kept).error) props.customCss = kept;
    }
    bySize[size] = props;
  }
  return packSizes(bySize, !!opts.wideColumns);
}

/**
 * The interactive state rules of layers of rules on one element, folded into the state rules of the one set of styles
 * `flattenStyles` makes of their resting rules, or null when one element's rules cannot show exactly what the layers
 * show. The stylesheet writes every resting rule, then each state's rules in turn (hover, focus, active), so within
 * one layer, and among layers as strong as each other, a state beats every resting value at every size; a stronger
 * layer still beats a weaker one's state with its resting value. At each size and in each state, a property keeps the
 * value of the state rule that wins there; layers beneath (`beneath`) stay in force under the result as they are.
 *
 * Folded, every state rule becomes as strong as every other and as the result's resting rule, so the fold is refused
 * where that would change what shows: two states that write a CSS property in common, while both hold, where the
 * winner is no longer the one their layers chose (layers beneath that both stay as they are aside); a state value a
 * stronger layer's resting rule overrides through another property (custom CSS, a border over one side); a state of a
 * layer beneath that the result's resting rule, now over it, would hide; and, for a link (`link`), a state background
 * a stronger resting one beats, whose state rule still paints the background the resting one leaves to the theme.
 */
export function flattenStates(layers: StyleLayer[], opts: Pick<FlattenOptions, 'beneath' | 'link'> = {}): ResponsiveStyles | null {
  const beneath = opts.beneath ?? 0;
  type Decl = {
    prop: string;
    value: StyleValue;
    index: number;
    strength: number;
    scope: ResponsiveScope;
    state?: StyleState;
    names: string[];
  };
  const decls: Decl[] = [];
  layers.forEach((layer, index) => {
    for (const [key, props] of Object.entries(layer.styles ?? {})) {
      const at = parseStyleScopeKey(key);
      // Container width ranges are folded on their own (see flattenContainers).
      if (!at || isContainerScope(at.scope) || !props || typeof props !== 'object') continue;
      for (const [prop, value] of Object.entries(props)) {
        // A state value no state can hold reaches no stylesheet.
        if (value === undefined || (at.state && !isStateStyleProp(prop, at.state))) continue;
        decls.push({
          prop,
          value,
          index,
          strength: layer.strength + (at.state === 'selected' ? SELECTED_STATE_BOOST : 0),
          scope: at.scope as ResponsiveScope,
          state: at.state,
          names: cssNames(prop, value)
        });
      }
    }
  });
  const states = decls.filter((d) => d.state);
  if (!states.length) return {};
  // Two rules that can apply at the same size.
  const meet = (a: Decl, b: Decl) => SCREEN_SIZES.some((size) => scopeAppliesAt(a.scope, size) && scopeAppliesAt(b.scope, size));
  // Whether two rules can set something in common. Borders and corners are compared as families, so a side, a
  // colour or a physical edge never slips past its shorthand.
  // The two shift axes write one translate through a variable each, so one never overrides the other.
  const axes = (a: Decl, b: Decl) =>
    (a.prop === 'translateX' && b.prop === 'translateY') || (a.prop === 'translateY' && b.prop === 'translateX');
  const touch = (a: Decl, b: Decl) =>
    !axes(a, b) &&
    !paintedApart(a.prop, b.prop) &&
    !placedApart(a.prop, b.prop) &&
    (overlap(a.names, b.names) || a.names.some((x) => b.names.some((y) => sameFamily(x, y))));
  const order = (d: Decl) => STYLE_STATES.indexOf(d.state!);
  const own = (d: Decl) => d.index >= beneath;
  for (const a of states) {
    for (const b of states) {
      if (a === b || !meet(a, b) || !touch(a, b) || (!own(a) && !own(b))) continue;
      // One state's values: the size-by-size winners settle one property, and one rule's order a border and its sides.
      if (a.state === b.state && (a.prop === b.prop || (own(a) && own(b)))) continue;
      // Each pair once, `b` the later: the later state, or in one state the later layer.
      if (a.state !== b.state ? order(a) > order(b) : a.index > b.index) continue;
      // Where both apply, before: the stronger layer's, or as strong, the later. After: the later of two folded
      // together; the folded one over a layer beneath.
      const before = a.strength > b.strength ? a : b;
      const after = own(a) && own(b) ? b : own(a) ? a : b;
      if (before !== after) return null;
    }
    for (const r of decls) {
      if (r.state || r.index === a.index || !meet(a, r) || !touch(a, r)) continue;
      if (r.strength > a.strength && r.prop !== a.prop) return null;
      if (!own(a) && own(r) && r.strength <= a.strength) return null;
      if (opts.link && own(a) && a.prop === 'background' && r.prop === 'background' && r.strength > a.strength) return null;
    }
  }
  const out: ResponsiveStyles = {};
  for (const state of STYLE_STATES) {
    const bySize = {} as Record<Size, StyleProps>;
    let any = false;
    for (const size of CASCADE_SIZES) {
      // Stronger first; as strong (one stylesheet block), a state rule after every resting one; then the size's own
      // rule after the rule for all sizes; then the later layer.
      const rank = (d: Decl) => [d.strength, d.state ? 1 : 0, BUCKET_ORDER[d.scope], d.index];
      const best = new Map<string, Decl>();
      for (const d of decls) {
        if (!scopeAppliesAt(d.scope, size) || (d.state !== undefined && d.state !== state)) continue;
        const held = best.get(d.prop);
        if (!held || later(rank(d), rank(held))) best.set(d.prop, d);
      }
      const props: StyleProps = {};
      for (const [prop, d] of best) if (d.state && d.index >= beneath) props[prop] = d.value;
      // One rule writes a border before its sides and a radius before its corners, so a side or corner a later
      // shorthand overrode here goes.
      for (const short of ['border', 'radius', 'underlineReveal']) {
        const whole = best.get(short);
        if (whole)
          for (const edge of SHORTHANDS[short] ?? FLATTEN_COVERS[short])
            if (best.has(edge) && later(rank(whole), rank(best.get(edge)!))) delete props[edge];
      }
      bySize[size] = props;
      if (Object.keys(props).length) any = true;
    }
    if (!any) continue;
    const packed = packSizes(bySize, false);
    for (const scope of RESPONSIVE_SCOPES) if (packed[scope]) out[styleScopeKey(scope, state)] = packed[scope];
  }
  return out;
}

/** The display a custom CSS value sets last: `none`, another (shown), or undefined when it sets none. */
export function customDisplay(css: unknown): 'none' | 'shown' | undefined {
  if (typeof css !== 'string') return undefined;
  const last = parseCustomCss(css)
    .decls.filter((d) => /^display\s*:/i.test(d))
    .pop();
  return last === undefined ? undefined : /:\s*none\b/i.test(last) ? 'none' : 'shown';
}

/**
 * Whether the element is hidden (`none`) or shown at a screen size by the resting rules of these layers, weakest first,
 * as the stylesheet settles its display there: a later layer's display wins; in one layer the size's own rule beats the
 * rule for all sizes, and within a rule a hide beats custom CSS, which beats a layout. A show (`hidden: false`) writes
 * a display of its own. Undefined when none of them sets a display there.
 */
export function displayWinner(layers: Array<ResponsiveStyles | undefined>, size: ScreenSize): 'none' | 'shown' | undefined {
  let out: 'none' | 'shown' | undefined;
  const ruleDisplay = (folded: StyleProps | undefined, raw: StyleProps | undefined) =>
    folded?.hidden === true
      ? 'none'
      : (customDisplay(folded?.customCss) ?? (folded?.layout !== undefined || raw?.hidden === false ? 'shown' : undefined));
  for (const raw of layers) {
    if (!raw || typeof raw !== 'object') continue;
    const folded = resolveVisibility(raw);
    // The size's own rule, written after the rule for all sizes, wins over it.
    const d = responsiveScopesAt(size)
      .reverse()
      .reduce<'none' | 'shown' | undefined>((won, scope) => won ?? ruleDisplay(folded[scope], raw[scope]), undefined);
    if (d) out = d;
  }
  return out;
}

/**
 * The rules for container width ranges (resting and in each state) that the layers above `beneath` give one element,
 * folded into one set of styles beside what `flattenStyles` and `flattenStates` make of the rest: or null when one
 * element's rules cannot show exactly what the layers do. Two rules that set a CSS property in common keep their
 * winner, or the fold is refused. Before the fold the stronger layer wins; as strong (one stylesheet block), the later
 * state, then the later block (each container range after every screen size), then the later layer. Folded, every
 * rule is as strong as every other, so only state and block order are left; a layer beneath stays where it is, under
 * the result. A container rule that a stronger rule for every size (not kept off phones) of the same property always
 * beat never showed, and is left out. Ranges never overlap, so rules for different ranges never meet. Two values in
 * one range and state: the winner is kept, and custom CSS that sets nothing in common is written together.
 */
export function flattenContainers(layers: StyleLayer[], opts: Pick<FlattenOptions, 'beneath'> = {}): ResponsiveStyles | null {
  const beneath = opts.beneath ?? 0;
  type Decl = {
    prop: string;
    value: StyleValue;
    index: number;
    strength: number;
    scope: StyleScope;
    state?: StyleState;
    names: string[];
    bucket: number;
  };
  const decls: Decl[] = [];
  layers.forEach((layer, index) => {
    for (const [key, props] of Object.entries(layer.styles ?? {})) {
      const at = parseStyleScopeKey(key);
      if (!at || !props || typeof props !== 'object') continue;
      for (const [prop, value] of Object.entries(props)) {
        if (value === undefined || (at.state && !isStateStyleProp(prop, at.state))) continue;
        const ranged = isContainerScope(at.scope);
        if (ranged && containerStyleError(prop)) continue;
        // Where its rule sits in one stylesheet block: for all sizes, tablet and up (a value kept off phones), a size's
        // own block, then the container ranges'.
        const bucket = ranged
          ? BUCKET_ORDER.container
          : at.scope === 'base'
            ? !at.state && wideOnlyStyle(prop, value, layer.wideColumns)
              ? BUCKET_ORDER.tabletAndUp
              : BUCKET_ORDER.base
            : BUCKET_ORDER[at.scope as Size];
        decls.push({
          prop,
          value,
          index,
          strength: layer.strength + (at.state === 'selected' ? SELECTED_STATE_BOOST : 0),
          scope: at.scope,
          state: at.state,
          names: cssNames(prop, value),
          bucket
        });
      }
    }
  });
  const ranged = decls.filter((d) => isContainerScope(d.scope));
  if (!ranged.length) return {};
  const axes = (a: Decl, b: Decl) =>
    (a.prop === 'translateX' && b.prop === 'translateY') || (a.prop === 'translateY' && b.prop === 'translateX');
  // Custom CSS is compared by the declarations it writes, not by its name: two that set nothing in common both apply.
  const touch = (a: Decl, b: Decl) =>
    (a.prop === b.prop && a.prop !== 'customCss') ||
    (!axes(a, b) &&
      !paintedApart(a.prop, b.prop) &&
      !placedApart(a.prop, b.prop) &&
      (overlap(a.names, b.names) || a.names.some((x) => b.names.some((y) => sameFamily(x, y)))));
  const stateRank = (d: Decl) => (d.state ? 1 + STYLE_STATES.indexOf(d.state) : 0);
  const own = (d: Decl) => d.index >= beneath;
  const order = (a: number[], b: number[]) => later(a, b);
  // Whether `a` beats `b` where both apply, before the fold and after it.
  const before = (a: Decl, b: Decl) => order([a.strength, stateRank(a), a.bucket, a.index], [b.strength, stateRank(b), b.bucket, b.index]);
  const after = (a: Decl, b: Decl) =>
    own(a) !== own(b) ? own(a) : order([stateRank(a), a.bucket, a.strength, a.index], [stateRank(b), b.bucket, b.strength, b.index]);
  const left = new Set<Decl>();
  for (const c of ranged) {
    for (const r of decls) {
      if (r.index === c.index || !touch(c, r)) continue;
      if (isContainerScope(r.scope) && r.scope !== c.scope) continue;
      if (!own(c) && !own(r)) continue;
      // Whether the element shows at all is settled by containerVisibilityKept, which follows the stylesheet's hides.
      if (r.prop === 'hidden') continue;
      const sameRule = r.scope === c.scope && (r.state ?? null) === (c.state ?? null);
      // One rule of the result holds both: the one that won is kept, for the same property; anything else would be
      // written in the order one rule writes its properties.
      // Custom CSS is left out only where the winner sets everything it does.
      const covered = c.prop !== 'customCss' || c.names.every((n) => r.names.includes(n));
      if (sameRule && own(r) && own(c)) {
        // A Corner radius that won over a corner sets all the corner did, so the corner is simply left out.
        const [whole, one] = r.prop === 'radius' ? [r, c] : [c, r];
        if (whole.prop === 'radius' && RADIUS_CORNERS.includes(one.prop) && before(whole, one)) {
          left.add(one);
          continue;
        }
        // Two properties in one rule are written in a fixed order (a shorthand before its own longhands): the one written
        // later wins there, which must be the one that won.
        if (r.prop !== c.prop) {
          const laterInRule = styleDeclOrder(r.prop) - styleDeclOrder(c.prop) || r.prop.localeCompare(c.prop);
          if (before(r, c) !== laterInRule > 0) return null;
          continue;
        }
        if (before(r, c)) {
          if (!covered) return null;
          left.add(c);
        }
        continue;
      }
      const won = before(r, c);
      if (won === after(r, c)) continue;
      // A stronger value for every size of the same property, in the same state, decided it everywhere: this never showed.
      if (won && own(c) && covered && r.prop === c.prop && r.bucket === BUCKET_ORDER.base && (r.state ?? null) === (c.state ?? null)) {
        left.add(c);
        continue;
      }
      return null;
    }
  }
  const out: ResponsiveStyles = {};
  // Weaker first, so the value that won in one range and state is the one kept.
  for (const c of ranged.filter((d) => own(d) && !left.has(d)).sort((a, b) => (before(a, b) ? 1 : before(b, a) ? -1 : 0))) {
    const rules = (out[styleScopeKey(c.scope, c.state)] ??= {});
    // Custom CSS from two layers that sets nothing in common: both apply, the stronger written later.
    rules[c.prop] =
      c.prop === 'customCss' && typeof rules.customCss === 'string' && typeof c.value === 'string'
        ? `${rules.customCss.replace(/;\s*$/, '')}; ${c.value}`
        : c.value;
  }
  // Custom CSS written together must still be one element's custom CSS, or none of it would be written.
  if (Object.values(out).some((r) => typeof r?.customCss === 'string' && parseCustomCss(r.customCss).error)) return null;
  return out;
}

/**
 * Whether one element with `result` as its own styles (written over the layers beneath `beneath`, which stay) is shown
 * or hidden in every container width range at every screen size as the layers were. Only display decides it: in each
 * layer a hide or a show for the size or for all sizes, a container range's own display, and the hide the stylesheet
 * writes after that display where the same layer hides the element at that size (the generator's addContainerRules).
 * The stronger layer wins; as strong, the later block (every container range after every size), then the later layer.
 */
export function containerVisibilityKept(layers: StyleLayer[], result: ResponsiveStyles, beneath = 0): boolean {
  const ranged = (rs: ResponsiveStyles | undefined) => CONTAINER_SCOPES_LIST.some((c) => rangeDisplay(rs?.[c]) !== undefined);
  if (!layers.some((l) => ranged(l.styles)) && !ranged(result)) return true;
  const top = Math.max(0, ...layers.map((l) => l.strength)) + 1;
  const after: StyleLayer[] = [...layers.slice(0, beneath), { styles: result, strength: top }];
  for (const size of CASCADE_SIZES)
    for (const range of CONTAINER_SCOPES_LIST) if (shownIn(layers, size, range) !== shownIn(after, size, range)) return false;
  return true;
}
const CONTAINER_SCOPES_LIST = ['cq-narrow', 'cq-medium', 'cq-wide'] as const;
/** The display one rule for a container range writes: its custom CSS's, else its layout's (a show). */
export const rangeDisplay = (r: StyleProps | undefined): 'none' | 'shown' | undefined =>
  r && typeof r === 'object' ? (customDisplay(r.customCss) ?? (r.layout !== undefined ? 'shown' : undefined)) : undefined;
/** Whether layers, weakest first, show the element at `size` inside a container of width `range`. */
function shownIn(layers: StyleLayer[], size: Size, range: ContainerScope): boolean {
  let best: { shown: boolean; rank: number[] } | undefined;
  const offer = (shown: boolean, rank: number[]) => {
    if (!best || later(rank, best.rank)) best = { shown, rank };
  };
  const ruleDisplay = (folded: StyleProps | undefined, raw: StyleProps | undefined) =>
    folded?.hidden === true
      ? 'none'
      : (customDisplay(folded?.customCss) ?? (folded?.layout !== undefined || raw?.hidden === false ? 'shown' : undefined));
  layers.forEach((layer, index) => {
    const raw = layer.styles;
    if (!raw || typeof raw !== 'object') return;
    const folded = resolveVisibility(raw);
    for (const scope of responsiveScopesAt(size)) {
      const shown = ruleDisplay(folded[scope], raw[scope]);
      if (shown) offer(shown === 'shown', [layer.strength, BUCKET_ORDER[scope], index, 0]);
    }
    const inRange = rangeDisplay(raw[range]);
    if (inRange) {
      offer(inRange === 'shown', [layer.strength, BUCKET_ORDER.container, index, 0]);
      if (displayWinner([raw], size) === 'none') offer(false, [layer.strength, BUCKET_ORDER.container, index, 1]);
    }
  });
  return best ? best.shown : true;
}

/** Whether rank `a` comes after rank `b` in the cascade, so `a` wins. */
function later(a: number[], b: number[]): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/**
 * Per-size values as one set of styles, as an author would set them, written so one rule renders each size exactly as
 * given. Properties that set a CSS property in common (a layout and a hide, a gap and a row gap, custom CSS and what
 * it sets) are packed together: for all sizes only when every one of them is the same at every size, otherwise per
 * size. A property on its own every size has takes its most common value for all sizes (the widest size's on a tie)
 * and the others as exceptions; one some sizes leave alone, or a value the rule would keep off phones, is set per size.
 */
function packSizes(bySize: Record<Size, StyleProps>, wideColumns: boolean): ResponsiveStyles {
  const out: ResponsiveStyles = {};
  const props = [...new Set(CASCADE_SIZES.flatMap((s) => Object.keys(bySize[s])))].sort();
  const key = (v: StyleValue | undefined) => JSON.stringify(v);
  const values = (prop: string) => CASCADE_SIZES.map((s) => bySize[s][prop]);
  const css = new Map(props.map((p) => [p, [...new Set(values(p).flatMap((v) => (v === undefined ? [] : cssNames(p, v))))]]));
  // Groups of properties that share a CSS property, directly or through another.
  const group = new Map(props.map((p) => [p, p]));
  const find = (p: string): string => (group.get(p) === p ? p : find(group.get(p)!));
  for (const a of props) for (const b of props) if (a < b && overlap(css.get(a)!, css.get(b)!)) group.set(find(a), find(b));
  const set = (s: ResponsiveScope, prop: string, v: StyleValue) => ((out[s] ??= {})[prop] = v);
  // What the rules written so far give a size: its narrower sizes reaching it (Desktop's on a Wide screen) over All
  // sizes'. Sizes are written narrowest first, so a size's own is never written yet.
  const reaching = (s: Size, prop: string, from: ResponsiveStyles = out) =>
    responsiveScopesAt(s).reduce<StyleValue | undefined>((v, scope) => from[scope]?.[prop] ?? v, undefined);
  // Each size's values, as a whole for properties that share a CSS property (one rule keeps their order), except at a
  // size the rules already reaching it give exactly them.
  const perSize = (members: string[]) =>
    CASCADE_SIZES.forEach((s, i) => {
      if (members.every((p) => key(values(p)[i]) === key(reaching(s, p)))) return;
      for (const p of members) if (values(p)[i] !== undefined) set(s, p, values(p)[i]!);
    });
  const groups = new Map<string, string[]>();
  for (const p of props) groups.set(find(p), [...(groups.get(find(p)) ?? []), p]);
  for (const members of groups.values()) {
    const constant = (p: string) =>
      values(p).every((v) => v !== undefined && key(v) === key(values(p)[0])) && !wideOnlyStyle(p, values(p)[0], wideColumns);
    if (members.length > 1) {
      if (members.every(constant)) for (const p of members) set('base', p, values(p)[0]!);
      else perSize(members);
      continue;
    }
    const prop = members[0];
    const vals = values(prop);
    // The sizes that need a value of their own once `common` is written for all sizes.
    const exceptions = (common: StyleValue) => {
      const trial: ResponsiveStyles = { base: { [prop]: common } };
      return CASCADE_SIZES.filter((s, i) => key(vals[i]) !== key(reaching(s, prop, trial)) && ((trial[s] = { [prop]: vals[i]! }), true))
        .length;
    };
    // The value for all sizes that leaves the fewest exceptions, the widest size's on a tie.
    const common = vals.every((v) => v !== undefined)
      ? [...vals].reverse().reduce((a, b) => (exceptions(b!) < exceptions(a!) ? b : a))
      : undefined;
    if (common === undefined || wideOnlyStyle(prop, common, wideColumns)) {
      perSize([prop]);
      continue;
    }
    set('base', prop, common);
    // Each size against what already reaches it: Desktop's value carries to a Wide screen, so Wide writes the common
    // value again where it differs from Desktop's.
    CASCADE_SIZES.forEach((s, i) => key(vals[i]) !== key(reaching(s, prop)) && set(s, prop, vals[i]!));
  }
  return out;
}

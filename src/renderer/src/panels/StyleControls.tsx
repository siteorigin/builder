import './StyleControls.css';
import { scrubFromName, useScrub } from '../lib/use-scrub';
import { lengthScrub, numberScrub } from '../lib/scrub';
import { FontSettingsField, textFontStack, textStyleMetrics } from './FontSettingsControl';
import { describeFilter } from '@shared/filters';
import { describeOrigin, describeTransform } from '@shared/transforms';
import { describeTextShadow } from '@shared/text-shadows';
import { describeTransition, isTransitionValue } from '@shared/transitions';
import { describeClipPath } from '@shared/clip-path';
import { describeEasing } from '@shared/easing';
import {
  Fragment,
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent,
  type MutableRefObject,
  type PointerEvent
} from 'react';
import {
  ChevronDown,
  ChevronRight,
  Ellipsis,
  EyeOff,
  Layers,
  Link2,
  Monitor,
  Palette,
  RotateCcw,
  RulerDimensionLine,
  Smartphone,
  Tablet
} from 'lucide-react';
import type { CSSProperties, ReactNode, RefObject } from 'react';
import type {
  ContainerScope,
  PropSchema,
  ResponsiveScope,
  ResponsiveStyles,
  StyleScope,
  StyleState,
  StyleTokenRef,
  StyleValue,
  TokenDef
} from '@shared/types';
import { CONTAINER_SCOPES, isContainerScope, isGroupStyleState, parseStyleScopeKey, styleScopeKey } from '@shared/types';
import { SCOPE_LABELS, SCREEN_SIZES, responsiveScopesAt, scopeAppliesAt, scopeForWidth } from '@shared/responsive-scopes';
import type { KeptOn } from '../lib/component-reach';
import { WideMonitor } from '../components/WideMonitor';
import type { PartVariable } from '@shared/types';
import { VariableField } from './VariableField';
import { variableValueProblem } from '@shared/part-variables';
import { hasGroupStyles } from '@shared/interaction-groups';
import { changedStyles, styleRuleChanged } from '@shared/start-styles';
import {
  CONTAINER_SCOPE_LABEL,
  CONTAINER_SCOPE_RANGE,
  STATE_WORDS,
  containerStyleError,
  cssCovers,
  cssNames,
  styleWinnerInRange,
  STYLE_GROUP_LABELS,
  STYLE_PROPS,
  STYLE_PROP_MAP,
  STYLE_CONTROL_LABELS,
  colorAtStrength,
  hasStateStyles,
  isStateStyleProp,
  OWN_STATES,
  isStylePropRef,
  menuTokens,
  pairSidesOverridden,
  partStrength,
  SPACING_PAIRS,
  RADIUS_CORNERS,
  BORDER_SIDES,
  SHORTHAND_PARTS,
  partRules,
  partShorthand,
  type PartShorthand,
  winningRival,
  stylePropBindingError,
  textWeight,
  linkedValueError,
  validateStyleValue,
  withColumnSizes,
  wrapApplies,
  INSET_SIDES,
  isInsetSide,
  tokenVar,
  type InsetSide,
  type StyleLayer,
  type StylePropDef
} from '@shared/styles';
import { parseColor } from '@shared/color';
import { cascadedStyle, cropAxis, fitCrops, parseFocus, parseRatio } from '@shared/focus';
import { parseRatioPair, ratioPreset } from '@shared/ratio';
import { FitControl, RatioControl } from './AspectControls';
import {
  findTokenRefs,
  hasTokenRefs,
  metricRefError,
  tokenRefText,
  tokenVarIndex,
  type TokenRefRange,
  type TokenVarTarget
} from '@shared/token-refs';
import { TokenPicker, tokenDetail, tokenRows, type TokenRow } from './TokenPicker';
import type { ChipInfo, TokenExprHandle } from './TokenExprField';
import { deferred } from '../lib/deferred';
import { ColorChip, ColorPick, opacityWords } from '../components/ColorPick';
import { FocusEditor, type FocusImage } from './FocusEditor';
import { BackgroundImageControl, describeBackgroundImage, overlayPaint } from './BackgroundImageControl';
import { DraftInput, Segmented, useMenu, type DraftHandle, type MenuItem } from '../components/ui';
import { INSET_PINS, activePin, pinValues, stepOffset } from '../lib/inset-pins';
import { CursorPicker } from './CursorPicker';
import { ClipPathControl } from './ClipPathControl';
import { EasingControl } from './EasingControl';
import { Tooltip } from '../components/Tooltip';
import { ColorTextInput } from '../components/ColorTextInput';
import { FontSelect } from './FontSelect';
import { StyleParts } from './StyleParts';
import { PartGlyph, hasPartGlyph } from './PartGlyph';
import { parseBorder, siteColorVar } from '@shared/css-parts';
import { FilterControl, TextShadowControl } from './FilterControl';
import { TransformControl } from './TransformControl';
import { OriginControl } from './OriginControl';
import { TransitionControl } from './TransitionControl';
import { GridAreaControl, GridAreasControl, describeGridAreas } from './GridAreasControl';
import { GridTracksControl } from './GridTracksControl';
import { GridDiagram, areaPlace as areaPlaceWords, areasOf, coverPlace, diagramColumns, diagramRows, type GridCover } from './GridDiagram';
import { framedKey, framedRatio, getState, queryKey, selectedRatio, setState, useOverlay, useStore } from '../store';
import { usePanelHidden } from '../lib/hideable';
import { carriedStyleToken } from '../lib/component-contract';
import {
  cornerOverruled,
  allSizesReach,
  containerUnder,
  readStyleNumber,
  refinementShown,
  stateChangeCount,
  stateUnder,
  statesWithChanges,
  styleReached,
  styleEffective,
  styleUnder
} from '../lib/style-source';
import { STATE_LABEL, StatePicker, stateWhen } from './StatePicker';
import { provenanceItems, type ComputedValues, type ProvenanceLayerInfo } from './StyleProvenance';
import { quietTrace, rivalShown, styleProvenance, type ProvenanceEntry } from '../lib/style-provenance';
import { readComputedReading, readComputedStyle } from '../lib/computed-style';
import { useCanvasScheme } from '../lib/appearance';
import {
  MEASURED_NAMES,
  TEXT_STYLE_SETS,
  measuredAt,
  measuredDefault,
  readingShows,
  sampleKey,
  setsStyle,
  type Measured,
  type MeasuredSample,
  withoutFill
} from '../lib/measured-default';
import { HoverPresetField, type HoverPresetsAt } from './HoverPresets';
import { isSpacingRow, showSpacingHint } from '../lib/spacing-hint';
import { GRID_CHILD_PROPS, styleRowGroups, withChildProps, withTextColor, type GridAround } from '../lib/grid-child';

// The chip field is built on CodeMirror, whose code loads the first time a value reading a site style shows, so opening
// the Inspector (or a test rendering these controls outside a browser) never evaluates it. Until then the value stands
// in, in words.
const TokenExprField = deferred(
  () => import('./TokenExprField').then((m) => m.TokenExprField),
  (p, load) => (
    <div className={`${p.className} token-expr`} aria-busy={!load.failed} aria-label={p.ariaLabel}>
      {load.failed ? (
        <button type="button" className="style-scope-link" onClick={load.retry}>
          Couldn’t load this field. Try again
        </button>
      ) : (
        p.words(p.value)
      )}
    </div>
  )
);

type Size = Exclude<ResponsiveScope, 'base'>;
const SIZES: Size[] = [...SCREEN_SIZES];
/** The sizes as the band shows them: the toolbar's order, widest first. */
const TRAY_SIZES: Size[] = [...SCREEN_SIZES].reverse();
const SCOPE_LABEL: Readonly<Record<ResponsiveScope, string>> = SCOPE_LABELS;
const SIZE_ICON: Record<Size, typeof Monitor> = { phone: Smartphone, tablet: Tablet, desktop: Monitor, wide: WideMonitor };
/** Where each size's rules apply: Desktop's reach Wide screens too, where Wide's own win. */
const SIZE_RANGE: Record<Size, string> = {
  phone: 'under 768px wide',
  tablet: '768 to 1023px wide',
  desktop: '1024px wide and over, unless Wide sets its own',
  wide: '1440px wide and over'
};
/** The container width range a query container this wide is in (CONTAINER_QUERIES). */
const containerScopeAt = (w: number): ContainerScope => (w < 480 ? 'cq-narrow' : w < 720 ? 'cq-medium' : 'cq-wide');
/** A container width range's own option, under the screen sizes: "Narrow", with "container" said to screen readers. */
const RANGE_SHORT: Record<ContainerScope, string> = { 'cq-narrow': 'Narrow', 'cq-medium': 'Medium', 'cq-wide': 'Wide' };
/** Where a change goes, as the panel names it: "All sizes", "Phone", "Narrow container". */
const scopeLabel = (s: StyleScope) => (isContainerScope(s) ? CONTAINER_SCOPE_LABEL[s] : SCOPE_LABEL[s]);
/** How the container widths work, at the foot of the Container width menu. */
const CONTAINER_INFO =
  'A container width changes the element only inside a query container that wide (a column set as one), at every screen size, and wins over the screen sizes there.';
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** A focus point as the closed select shows it: "30%, 40%", across then down, as the Across and Down fields under it
 * name them; anything else as written. */
function focusWords(v: string): string {
  const m = /^(-?[\d.]+%)\s+(-?[\d.]+%)$/.exec(v.trim());
  return m ? `${m[1]}, ${m[2]}` : v;
}
/** The Position box's cells; each control keeps the full name ("Top offset"). */
const INSET_NAMES: Record<InsetSide, string> = { top: 'Top', right: 'Right', bottom: 'Bottom', left: 'Left' };
/**
 * The sides of a pair, each listed under its pair (Padding top under Vertical padding, Border left under Border) with
 * its short name; the control keeps the full name ("Padding top"), which contains the short one.
 */
const SIDES: Record<string, { pair: string; short: string }> = {
  paddingBlockStart: { pair: 'paddingBlock', short: 'Top' },
  paddingBlockEnd: { pair: 'paddingBlock', short: 'Bottom' },
  paddingInlineStart: { pair: 'paddingInline', short: 'Left' },
  paddingInlineEnd: { pair: 'paddingInline', short: 'Right' },
  borderBlockStart: { pair: 'border', short: 'Top' },
  borderBlockEnd: { pair: 'border', short: 'Bottom' },
  borderInlineStart: { pair: 'border', short: 'Left' },
  borderInlineEnd: { pair: 'border', short: 'Right' },
  radiusStartStart: { pair: 'radius', short: 'Top left' },
  radiusStartEnd: { pair: 'radius', short: 'Top right' },
  radiusEndStart: { pair: 'radius', short: 'Bottom left' },
  radiusEndEnd: { pair: 'radius', short: 'Bottom right' },
  rowGap: { pair: 'gap', short: 'Rows' },
  columnGap: { pair: 'gap', short: 'Columns' }
};
/** The shorthands whose sides or corners are listed behind a summary of those that follow them (#6836). */
const SHORT_PAIRS: readonly PartShorthand[] = ['border', 'radius'];
/** The shape map's parts where they sit, row by row; the middle is the drawing. */
const MAP_GRID: ReadonlyArray<ReadonlyArray<string | null>> = [
  ['radiusStartStart', 'borderBlockStart', 'radiusStartEnd'],
  ['borderInlineStart', null, 'borderInlineEnd'],
  ['radiusEndStart', 'borderBlockEnd', 'radiusEndEnd']
];
/** The key in a list's opened set that shows the sides or corners following a shorthand. */
const partsKey = (short: PartShorthand) => `parts:${short}`;
/**
 * A length as the shape map draws it: pixels (a rem or em at the page's usual 16px), or a share of the box for a
 * percentage. Anything else (a calc(), viewport units) is unknown here.
 */
function mapLength(text: string | undefined): { px: number } | { share: number } | undefined {
  // Nothing, in any unit, is nothing.
  if (/^-?0*\.?0+([a-z]+)?$/i.test(text?.trim() ?? '')) return { px: 0 };
  const m = /^(-?\d*\.?\d+)(px|rem|em|%)?$/i.exec(text?.trim() ?? '');
  if (!m) return undefined;
  const n = parseFloat(m[1]);
  const unit = m[2]?.toLowerCase();
  if (unit === '%') return { share: n / 100 };
  if (unit && unit !== 'px') return { px: n * 16 };
  return unit || n === 0 ? { px: n } : undefined;
}
const lengthPx = (text: string | undefined) => {
  const l = mapLength(text);
  return l && 'px' in l ? l.px : undefined;
};
/** Values being dragged on Border's or Corner radius's fields and not yet saved, for the shape map to draw (#6836). */
interface LiveValues {
  get: () => Readonly<Record<string, StyleValue>>;
  set: (prop: string, value: StyleValue | null) => void;
  clear: () => void;
  subscribe: (listener: () => void) => () => void;
}
function liveValues(): LiveValues {
  let values: Readonly<Record<string, StyleValue>> = {};
  const listeners = new Set<() => void>();
  const tell = () => listeners.forEach((l) => l());
  return {
    get: () => values,
    set: (prop, value) => {
      const next = { ...values };
      if (value === null) delete next[prop];
      else next[prop] = value;
      values = next;
      tell();
    },
    clear: () => {
      if (!Object.keys(values).length) return;
      values = {};
      tell();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
}
/** Draws again with each dragged value, without the whole list doing so. */
function LiveShape({ store, render }: { store: LiveValues; render: (live: Readonly<Record<string, StyleValue>>) => ReactNode }) {
  return <>{render(useSyncExternalStore(store.subscribe, store.get))}</>;
}
/** A corner that shows no bend: 0 in any unit, a percentage included. Its glyph is drawn square. */
const squareCorner = (text: string | undefined) => {
  const l = mapLength(text);
  return !!l && ('share' in l ? l.share : l.px) === 0;
};
/** A group's rows with each side moved under its pair, when the pair is listed with it. */
function withSidesUnderPairs(rows: StylePropDef[]): StylePropDef[] {
  const listed = new Set(rows.map((p) => p.id));
  const nested = (p: StylePropDef) => Object.hasOwn(SIDES, p.id) && listed.has(SIDES[p.id].pair);
  return rows.flatMap((p) => (nested(p) ? [] : [p, ...rows.filter((r) => nested(r) && SIDES[r.id].pair === p.id)]));
}
const labelOf = (p: StylePropDef) => (Object.hasOwn(STYLE_CONTROL_LABELS, p.id) ? STYLE_CONTROL_LABELS[p.id] : p.label);
/** A property's name as the inspector shows it, for other views of the same styles (Paste style). */
export const styleLabel = (id: string, fallback: string) => (Object.hasOwn(STYLE_PROP_MAP, id) ? labelOf(STYLE_PROP_MAP[id]) : fallback);

/**
 * A row's control, which marks the sides it sets on the canvas while the pointer is on it or it holds keyboard focus
 * (#4512), when `prop` names a padding or margin row of the selected element's own styles. Taken back before the
 * next paint once it leaves, or the row goes.
 */
function HintedControl({ prop, children }: { prop: string | null; children: ReactNode }) {
  const [pointed, setPointed] = useState(false);
  const [focused, setFocused] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => (prop && pointed ? showSpacingHint(prop, 'pointer') : undefined), [prop, pointed]);
  useLayoutEffect(() => (prop && focused ? showSpacingHint(prop, 'focus') : undefined), [prop, focused]);
  // A focused field the update just removed (its value now a site style's menu) takes its focus with it, unannounced.
  useLayoutEffect(() => {
    if (focused && !ref.current?.contains(document.activeElement)) setFocused(false);
  });
  return (
    <div
      ref={ref}
      className="style-control"
      onPointerEnter={() => setPointed(true)}
      onPointerLeave={() => setPointed(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setFocused(false);
      }}
    >
      {children}
    </div>
  );
}

const sizeForWidth = (w: number): Size => scopeForWidth(w);
/**
 * Whether a size has changes of its own: resting, or in a hover, focus or pressed state there (which its reset clears).
 * Only the chosen state's changes count (at rest, only resting ones), so following a size's mark always lands on rows
 * set there; `anyState` counts every state, for what a reset reaches.
 */
const has = (s: ResponsiveStyles | undefined, scope: StyleScope, state?: StyleState | null, anyState = false) =>
  Object.entries(s ?? {}).some(([k, v]) => {
    const key = parseStyleScopeKey(k);
    return key?.scope === scope && (anyState || key.state === (state ?? undefined)) && !!v && Object.keys(v).length > 0;
  });
/** The rules of a set of styles in one state (or, with none, its resting rules): what the controls show. */
const rulesIn = (s: ResponsiveStyles | undefined, state?: StyleState | null) =>
  Object.entries(s ?? {}).flatMap(([k, v]) => (parseStyleScopeKey(k)?.state === (state ?? undefined) ? [v] : []));
const listJoin = (items: string[]) =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

const tokenOf = (tokens: TokenDef[], id: string) => tokens.find((t) => t.id === id);
const isToken = (v: StyleValue | undefined): v is StyleTokenRef => typeof v === 'object' && v !== null && typeof v.token === 'string';
/** A link's strength as a whole percentage, for a colour painted see-through. */
const strengthText = (ref: StyleTokenRef) => `${Math.round((ref.alpha ?? 1) * 1000) / 10}%`;

/** A site style's final value, following aliases (one style pointing at another). */
function resolved(tokens: TokenDef[], id: string, depth = 0): TokenDef['value'] | undefined {
  const t = tokenOf(tokens, id);
  if (!t) return undefined;
  if (typeof t.value === 'object' && 'token' in t.value && depth < 5)
    return resolved(tokens, (t.value as { token: string }).token, depth + 1);
  return t.value;
}

/** A site style as the panel names it everywhere: its label, plus its size when that is short enough to help. */
function tokenText(def: StylePropDef, tokens: TokenDef[], id: string): string {
  const t = tokenOf(tokens, id);
  if (!t) return id;
  const v = resolved(tokens, id);
  if (def.kind === 'length' && typeof v === 'string' && v.length < 14) return `${t.label} (${v})`;
  if (def.kind === 'textStyle' && v && typeof v === 'object' && 'size' in v && v.size.length < 14) return `${t.label} (${v.size})`;
  return t.label;
}

/**
 * A value as the panel reads it. A text style saved the older way, as its bare ID ("text.h2"), is the Site styles link
 * it is. A choice holding some other object (a hand-edited document) reads as that text, so it can be seen and
 * replaced: such an object may have no way to turn into a string, which would throw and take the panel with it.
 */
const linkOf = (def: StylePropDef, v: StyleValue | undefined): StyleValue | undefined => {
  if (def.kind === 'textStyle' && typeof v === 'string' && /^text\.[a-z0-9-]+$/.test(v.trim())) return { token: v.trim() };
  if (def.kind === 'enum' && v !== null && typeof v === 'object' && !isToken(v) && !isStylePropRef(v)) return JSON.stringify(v);
  return v;
};
/** Whether a value is a Site styles link, however it was saved. */
export const isStyleLink = (def: StylePropDef, v: StyleValue | undefined) => isToken(linkOf(def, v));
/** A unit as the panel writes it after a number: degrees as °, scale as ×. */
/** The screens each size is, in words, for what a change made at that size sets. */
type ScreenSizeKey = 'phone' | 'tablet' | 'desktop' | 'wide';
const SIZE_WORDS: Partial<Record<ScreenSizeKey, string>> = {
  phone: 'phones',
  tablet: 'tablets',
  desktop: 'desktops',
  wide: 'wide screens'
};

/** Column sizes where none are set: the equal columns Columns makes, as tracks. */
function columnsFallback(columns: StyleValue | undefined): { text: string; from: string } | undefined {
  const n = typeof columns === 'number' || typeof columns === 'string' ? Number(columns) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 12
    ? { text: Array(n).fill('1fr').join(' '), from: n === 1 ? 'one column, from Columns' : `${n} equal columns, from Columns` }
    : undefined;
}

const unitText = (def: StylePropDef) => (def.unit === 'deg' ? '°' : def.id === 'scale' ? '×' : def.unit ? ` ${def.unit}` : '');

/**
 * How a value reads in the panel: a site style by name (with its size when short), an option by its label, a component
 * property it follows by the property's label (from `properties`, else its name).
 */
/**
 * An element's own styles under the scope being edited: All sizes', and at a size the narrower sizes' reaching it
 * (Desktop's, at Wide). A container width keeps All sizes' alone.
 */
function ownUnder(own: ResponsiveStyles | undefined, scope: StyleScope): ResponsiveStyles {
  if (isContainerScope(scope) || scope === 'base') return { base: own?.base };
  return Object.fromEntries(
    responsiveScopesAt(scope)
      .filter((s) => s !== scope)
      .map((s) => [s, own?.[s]])
  );
}

export function describeStyleValue(
  def: StylePropDef,
  raw: StyleValue | undefined,
  tokens: TokenDef[],
  properties?: Record<string, { label?: string }>
): string {
  if (isStylePropRef(raw)) return `${propertyLabel(raw.$prop, properties)} (property)`;
  if (def.kind === 'media') return describeBackgroundImage(raw);
  if (def.kind === 'filter') return raw === undefined ? '' : describeFilter(raw);
  if (def.kind === 'transform') return raw === undefined ? '' : describeTransform(raw);
  if (def.kind === 'origin') return raw === undefined ? '' : describeOrigin(raw);
  if (def.kind === 'textShadow') return raw === undefined ? '' : describeTextShadow(raw);
  if (def.kind === 'transition' && isTransitionValue(raw)) return describeTransition(raw);
  if (def.kind === 'clipPath') return raw === undefined ? '' : describeClipPath(raw);
  if (def.kind === 'easing') return raw === undefined ? '' : describeEasing(raw);
  if (def.kind === 'areas') return raw === undefined ? '' : describeGridAreas(raw);
  const v = linkOf(def, raw);
  if (v === undefined) return '';
  if (isToken(v)) return partStrength(v) ? `${tokenText(def, tokens, v.token)} at ${strengthText(v)}` : tokenText(def, tokens, v.token);
  if (def.kind === 'boolean') return def.id === 'hidden' ? (v ? 'Hidden' : 'Visible') : v ? 'Yes' : 'No';
  // However a ratio is spaced, it reads as its preset's name or as W:H.
  if (def.kind === 'ratio') {
    const preset = ratioPreset(v, def.options!);
    const pair = parseRatioPair(v);
    if (preset) return def.options!.find((o) => o.value === preset)!.label;
    if (pair) return `${pair.w}:${pair.h}`;
  }
  return (
    def.options?.find((o) => o.value === String(v))?.label ??
    (typeof v === 'number' ? `${v}${unitText(def)}` : def.unit ? `${v} ${def.unit}` : refWords(String(v), tokens))
  );
}

/** The words a text style's metric is named by after the style's own name, on a chip. */
const METRIC_WORDS: Record<string, string> = { size: 'size', 'line-height': 'line height', tracking: 'letter spacing' };

/** How a chip names the site style it reads: its label, a text style's metric after it, what it writes, its colour. */
function chipInfo(tokens: TokenDef[], ref: Pick<TokenVarTarget, 'id' | 'group' | 'metric'>): ChipInfo {
  const t = tokenOf(tokens, ref.id);
  const name = t?.label ?? ref.id;
  return {
    label: ref.metric ? `${name} ${METRIC_WORDS[ref.metric] ?? ref.metric}` : name,
    detail: tokenDetail(tokens, ref.id, ref.metric),
    ...(ref.group === 'color' ? { color: colorOf(tokens, ref.id) } : {})
  };
}

/** CSS text as words: each site style it reads by its chip's name, never by its variable (#4530). */
function refWords(text: string, tokens: TokenDef[], index?: ReadonlyMap<string, TokenVarTarget>): string {
  if (!/var\(/i.test(text)) return text;
  const refs = findTokenRefs(text, index ?? tokenVarIndex(tokens));
  let out = '';
  let at = 0;
  for (const r of refs) {
    out += `${text.slice(at, r.from)}${chipInfo(tokens, r).label}`;
    at = r.to;
  }
  return out + text.slice(at);
}

/** A component property as the panel names it: its label, or its name where the panel has no label for it. */
const propertyLabel = (name: string, properties?: Record<string, { label?: string }>) =>
  (properties && Object.hasOwn(properties, name) && properties[name].label) || name;

/**
 * The one size and state the style controls inside edit, whatever the editor shows (a style preset holds resting rules
 * for all sizes alone, #5388): no size or state picker is offered. Null, as everywhere else: the editor's chosen size.
 */
export const FixedStyleScope = createContext<StyleScope | null>(null);

/** The size the style controls edit: a fixed one (FixedStyleScope), or the editor's chosen one. */
function useEditedScope(): StyleScope {
  const fixed = useContext(FixedStyleScope);
  const chosen = useStore((s) => s.styleScope);
  return fixed ?? chosen;
}

function colorOf(tokens: TokenDef[], id: string): string {
  const v = resolved(tokens, id);
  return typeof v === 'string' ? v : 'transparent';
}

/**
 * The colour a link paints, written out: the site style's colour, at the link's strength when below full, as
 * rgb() with that opacity where the colour can be read (so the colour picker starts from it).
 */
function linkedColor(tokens: TokenDef[], ref: StyleTokenRef): string {
  const color = colorOf(tokens, ref.token);
  if (!partStrength(ref)) return color;
  const c = parseColor(color);
  const a = Number(((c?.a ?? 1) * ref.alpha!).toPrecision(4));
  return c ? `rgb(${Math.round(c.r)} ${Math.round(c.g)} ${Math.round(c.b)} / ${a})` : colorAtStrength(color, ref.alpha!);
}

/** The colour a colour value paints, for a swatch beside its name; undefined for anything that isn't a colour. */
export function styleSwatch(def: StylePropDef, v: StyleValue | undefined, tokens: TokenDef[]): string | undefined {
  if (def.kind !== 'color' || v === undefined) return undefined;
  return isToken(v) ? linkedColor(tokens, v) : String(v);
}

/**
 * The scope band: where the next change goes, in one row at the top of Style (#4139). The screen sizes first, in the
 * toolbar's order and with its glyphs (All sizes, then Desktop, Tablet and Phone), and they are the toolbar's sizes:
 * choosing one shows the canvas at it, and the canvas changing size takes the choice along (store.ts), so the size
 * styled is always the size shown. Then Container width and State, as menu buttons at the row's end. A dot marks each
 * choice that already holds changes (on its menu button while its menu hides it). One line under the row says where
 * changes go whenever that is narrower than every size at rest, and for a container width whether it reaches the
 * element at this preview width, as the page measures it (`measured`: these are the selected element's own styles).
 * `stateControl` draws the State control, given the line's ID to be described by.
 *
 * Container width is there only where it can mean something without being looked for (#4047): the element sits in a
 * query container at this preview, it holds container width rules (`contained`), or one is chosen. Elsewhere its place
 * holds More style options, whose one item shows it, for this selection, on the same button.
 */
export function ScopePicker({
  styles,
  state,
  measured = false,
  contained = false,
  stateControl
}: {
  styles?: ResponsiveStyles;
  state?: StyleState | null;
  measured?: boolean;
  /** These styles hold a rule for a container width, in any state, changed or as they started. */
  contained?: boolean;
  stateControl?: (describedBy: string | undefined) => ReactNode;
}) {
  const scope = useEditedScope();
  const selection = useStore((s) => s.selection);
  const query = useOverlay((o) => o.queryWidth);
  const ref = useRef<HTMLDivElement>(null);
  const noteId = useId();
  const menu = useMenu();

  // Stay in view under the inspector's own sticky header while the Style section scrolls, and keep focused
  // controls from scrolling in underneath the two of them.
  useEffect(() => {
    const el = ref.current;
    const head = el?.closest('.panel-body')?.querySelector<HTMLElement>('.insp-head');
    if (!el || !head) return;
    const place = () => {
      el.style.setProperty('--style-scope-top', `${head.offsetHeight}px`);
      el.parentElement?.style.setProperty('--style-scroll-top', `${head.offsetHeight + el.offsetHeight + 12}px`);
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(head);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const choose = (v: StyleScope) => setState({ styleScope: v });
  // A container range applies at every screen size, wherever the element sits in a query container that wide.
  const range = isContainerScope(scope) ? scope : undefined;
  // In a state, a mark is for that state's changes there, and says so. At rest a mark is for any changes there, in
  // any state: one made only in a state (Tablet hover) still shows on its size, and the State button's dot then leads
  // to the state.
  const stateName = state ? STATE_LABEL[state].toLowerCase() : '';
  const marks = (v: StyleScope) => has(styles, v, state, !state);
  const markWords = (v: StyleScope) =>
    state ? `has ${stateName} changes` : v === 'base' ? 'has changes for all sizes' : 'has its own changes';
  const dot = <span className="style-scope-dot" aria-hidden="true" />;
  const sizes = (['base', ...TRAY_SIZES] as ResponsiveScope[]).map((v) => {
    const marked = marks(v);
    const Icon = v === 'base' ? null : SIZE_ICON[v];
    const name = `${SCOPE_LABEL[v]}${marked ? `, ${markWords(v)}` : ''}`;
    const tip =
      v === 'base' ? 'Every screen size. A size given its own value keeps it' : `${cap(SIZE_RANGE[v])}. Shows the canvas at this size`;
    return {
      value: v,
      name,
      tip: `${tip}${marked ? `. ${cap(markWords(v))}` : ''}`,
      icon: Icon ? (
        <>
          <Icon aria-hidden="true" />
          {marked && dot}
        </>
      ) : undefined,
      // All sizes says "All" where the row is too narrow for the chosen state's name beside it (StyleControls.css).
      label: Icon ? undefined : (
        <span className="seg-label style-scope-all" data-label={SCOPE_LABEL[v]}>
          <span>
            All<span className="style-scope-all-rest"> sizes</span>
          </span>
          {marked && dot}
        </span>
      )
    };
  });

  // Container width shows by itself where the page measures a query container around the element, where its styles
  // hold container width rules, and while one is chosen; elsewhere only once asked for, for the selection it was
  // asked for on (another starts without it, as it starts back at All sizes).
  const shownFor = selection ? queryKey(selection) : '';
  const [revealedFor, setRevealedFor] = useState<string | null>(null);
  const inQuery = measured && !!selection && query?.key === queryKey(selection) && typeof query.width === 'number';
  const containerShown = !!range || contained || inQuery || revealedFor === shownFor;
  const moreItems = (): MenuItem[] => [
    { heading: 'More style options' },
    {
      label: 'Style by container width',
      description: 'Narrow, medium and wide query containers',
      onSelect: () => setRevealedFor(shownFor)
    }
  ];

  // Container width: a menu of the three ranges, and Any width for the screen sizes alone.
  const rangeMarked = CONTAINER_SCOPES.filter((c) => marks(c));
  const containerItems = (): MenuItem[] => [
    { heading: 'Container width' },
    {
      label: 'Any width',
      // What choosing it does, from a range: back to All sizes; else what it is.
      description: range ? 'Back to All sizes' : 'The screen sizes decide',
      checked: !range,
      onSelect: () => range && choose('base')
    },
    ...CONTAINER_SCOPES.map((c): MenuItem => ({
      label: RANGE_SHORT[c],
      description: cap(CONTAINER_SCOPE_RANGE[c]),
      checked: scope === c,
      marked: rangeMarked.includes(c),
      ariaLabel: `${CONTAINER_SCOPE_LABEL[c]}, ${CONTAINER_SCOPE_RANGE[c]}${rangeMarked.includes(c) ? `, ${markWords(c)}` : ''}`,
      onSelect: () => choose(c)
    })),
    { separator: true },
    { info: true, label: CONTAINER_INFO }
  ];
  const openContainer = (el: HTMLElement, focusLast = false) =>
    containerShown
      ? menu.openAt(el, containerItems, 'Container width', { focusLast, end: true })
      : menu.openAt(el, moreItems, 'More style options', { focusLast, end: true });
  // The button carries a dot while its menu holds changes (the chosen range's too), and says which.
  const changedWords = rangeMarked.length
    ? `${listJoin(rangeMarked.map((c) => RANGE_SHORT[c]))} ${rangeMarked.length === 1 ? 'has' : 'have'} changes`
    : '';

  // Where a container width's changes show: the page measures the query container around the selected element at this
  // preview width. Undefined where it cannot be measured (another element's styles, or no report yet).
  const around =
    range && measured && selection && query?.key === queryKey(selection)
      ? query.width === null
        ? ('none' as const)
        : // Compared as measured, shown whole and never past its range's bound (479.6px is under 480px).
          { width: Math.floor(query.width), shown: containerScopeAt(query.width) === range }
      : undefined;
  // One line, only when changes go somewhere narrower than every size at rest: the size, range or state, and the
  // widths it covers (a state alone: when it applies; a container width: whether it shows here).
  // With a state as well, the state leads, named as its menu names it, and then where: "Selected on tablets only",
  // "Hover in narrow containers only".
  const lead = (what: string) =>
    !state
      ? `${what} only`
      : range
        ? `${STATE_LABEL[state]} in ${what.toLowerCase()}s only`
        : `${STATE_LABEL[state]} on ${what.toLowerCase()}s only`;
  const status: { lead: string; rest: ReactNode; off?: boolean } | null = range
    ? around === 'none'
      ? { lead: lead(CONTAINER_SCOPE_LABEL[range]), rest: 'no query container here', off: true }
      : around && !around.shown
        ? { lead: lead(CONTAINER_SCOPE_LABEL[range]), rest: `not shown here at ${around.width}px`, off: true }
        : around
          ? { lead: lead(CONTAINER_SCOPE_LABEL[range]), rest: `shown here at ${around.width}px` }
          : { lead: lead(CONTAINER_SCOPE_LABEL[range]), rest: `in a query container ${CONTAINER_SCOPE_RANGE[range]}` }
    : scope !== 'base'
      ? { lead: lead(SCOPE_LABEL[scope as Size]), rest: SIZE_RANGE[scope as Size] }
      : state
        ? { lead: `${STATE_LABEL[state]} only`, rest: stateWhen(state) }
        : null;
  const containerTip = range
    ? `${CONTAINER_SCOPE_LABEL[range]} only, ${CONTAINER_SCOPE_RANGE[range]}`
    : 'Style it by the width of the column around it';
  return (
    <div className="style-scope" ref={ref}>
      <div className="style-scope-row">
        <Segmented
          sizes
          label="Edit styles for"
          value={range ? null : (scope as ResponsiveScope)}
          narrowed={!range && scope !== 'base'}
          describedBy={status && !range ? noteId : undefined}
          onChange={choose}
          options={sizes}
        />
        {/* One button either way, so focus stays on it when More style options shows Container width. */}
        <Tooltip
          label={containerShown ? 'Container width' : 'More style options'}
          state={containerShown ? `${containerTip}${changedWords ? `. ${changedWords}` : ''}` : 'Style by container width'}
        >
          <button
            type="button"
            className={`style-scope-menu ${containerShown ? 'style-container-trigger' : 'style-scope-more'}${range ? ' on' : ''}`}
            aria-label={
              containerShown
                ? `Container width, ${range ? RANGE_SHORT[range] : 'any width'}${changedWords ? `, ${changedWords}` : ''}`
                : 'More style options'
            }
            aria-describedby={range ? noteId : undefined}
            {...menu.triggerProps('container')}
            onClick={(e) => openContainer(e.currentTarget)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
              e.preventDefault();
              openContainer(e.currentTarget, e.key === 'ArrowUp');
            }}
          >
            {containerShown ? (
              <>
                <RulerDimensionLine aria-hidden="true" />
                <ChevronDown className="chev" aria-hidden="true" />
                {rangeMarked.length > 0 && dot}
              </>
            ) : (
              <Ellipsis aria-hidden="true" />
            )}
          </button>
        </Tooltip>
        {menu.node}
        {stateControl?.(state && status ? noteId : undefined)}
      </div>
      {status && (
        <p className={`style-scope-note${status.off ? ' off' : ''}`} id={noteId}>
          <strong>{status.lead}</strong>, <span className="style-scope-rest">{status.rest}</span>
        </p>
      )}
    </div>
  );
}

export function StyleControls({
  styles,
  inherited,
  allowed,
  textElement,
  tokens,
  onSet,
  onSetMany,
  onReset,
  resetLabel,
  target,
  designSizesWin,
  image,
  wideColumns,
  gridChild,
  gridAreas,
  gridParent,
  orderedChild,
  layers,
  layerInfo,
  previewOver,
  overriddenOn,
  inheritedFrom = 'the design',
  defaultLabel = 'Theme default',
  stored,
  states = true,
  measured = false,
  measureDefaults = false,
  over,
  grouped,
  ownStates,
  statePart,
  properties,
  onNewProperty,
  onPreview,
  onPoint,
  hoverPresets,
  start,
  spacingHints,
  stacksInCode,
  laidOutInCode,
  layoutActions,
  variables
}: {
  styles: ResponsiveStyles | undefined;
  inherited: ResponsiveStyles | undefined;
  allowed?: string[];
  /** The element is a heading, paragraph or other text of its own: Text color joins its type rows. */
  textElement?: boolean;
  tokens: TokenDef[];
  /**
   * `expectedRevision`: the change applies only to the project as it was then (a drag started there). What it
   * returns may be the change's promise, settling to null when the project refused it. `state`: the change is for
   * that interactive state (hover, focus, pressed) rather than the resting style. `ownStep`: the change is a step of its
   * own in History, never joined to the one before it (a field or a slider dragged and let go, #5204).
   */
  onSet: (prop: string, value: StyleValue | null, expectedRevision?: number, state?: StyleState, opts?: { ownStep?: boolean }) => unknown;
  /**
   * Several resting styles saved as one change (a pin sets all four offsets); `doing` leads its History step. Without
   * it, no pins are offered.
   */
  onSetMany?: (changes: Array<{ property: string; value: StyleValue }>, doing: string) => unknown;
  /**
   * A resting style being picked, before `onSet` is given it: a colour dragged in its picker, whose saves wait for the
   * one before (see pick-gate), so the canvas may show each step at once.
   */
  /** Null takes the control's pick off the canvas. */
  onPreview?: (prop: string, value: StyleValue | null) => void;
  /**
   * An option pointed at, or moved to with the keys, in a style's list (a preset, a site style) before it is chosen, so
   * the canvas may show it; null when none is (the list closed, or the pointer left the option). Never saved.
   */
  onPoint?: (prop: string, value: StyleValue | null) => void;
  /**
   * Clears this element's changes: at one size when a size is given, otherwise at every size. With `states`, only the
   * changes for those interactive states (at that size, or at every size), in one step.
   */
  onReset?: (scope?: StyleScope, states?: StyleState[]) => void;
  /** Replaces the every-size reset's wording (for example, "Restore original design"). */
  resetLabel?: string;
  /** What the reset covers, when it is narrower than everything on screen (for example, "the split hero itself"). */
  target?: string;
  /**
   * True when `inherited` is this same element's own design (editing a component everywhere): its values for
   * one size then win over a change made for All sizes, as they do on the page.
   */
  designSizesWin?: boolean;
  /** For an image: the picture Image focus is chosen on, and the rules under these styles. */
  image?: FocusImage;
  /**
   * `styles` are a placement's overrides (or a variant's): the stylesheet keeps a multi-column value set for All
   * sizes off phones, where the design's own layout still applies.
   */
  wideColumns?: boolean;
  /** The element sits directly in a grid at the edited size: its spans are offered and shown (see `isGridChild`). */
  gridChild?: boolean;
  /** With `gridChild`: the named areas of the grid around it, which Grid area offers (see `gridAreasAround`). */
  gridAreas?: string[];
  /** With `gridChild`: the grid around it at each size, drawn at the head of its placement (see `gridAround`). */
  gridParent?: GridAround | null;
  /** The element sits directly in a grid or stack at the edited size: Order is offered (see `isOrderedChild`). */
  orderedChild?: boolean;
  /**
   * The design's rules under `styles` as stored, weakest first (see `designLayers`), so the values a hover, focus or
   * pressed state shows through include the design's and the chosen look's own states.
   */
  layers?: StyleLayer[];
  /**
   * What the provenance popover (#4605) calls each of `layers`, and how to open it for editing, index for index. A layer
   * without one is named by its strength and cannot be gone to from here.
   */
  layerInfo?: Array<ProvenanceLayerInfo | undefined>;
  /**
   * Options Component Studio's preview shows that the stylesheet writes after these styles (#6873), weakest first, by
   * name ("Roomy"): a property one of them sets is what the canvas shows, and its row says so.
   */
  previewOver?: Array<{ name: string; styles?: ResponsiveStyles }>;
  /**
   * Who a change to a property here reaches in fact (#6873), at the size being edited, where options the placements
   * show, or their own changes, set it over these styles ("Roomy overrides this on the only Ink placement"); nothing
   * where they all get it (component-reach's styleKeptOn).
   */
  overriddenOn?: (prop: string, scope: StyleScope) => KeptOn | undefined;
  /** Where `inherited` values come from, as a sentence names it ("From the design"); "a style preset" for an element's (#5388). */
  inheritedFrom?: string;
  /**
   * What a row with no value here and nothing under it shows in place of a value: where its look comes from, since the
   * value itself can't be known here. The theme's by default; a code component of the project's own says its own.
   */
  defaultLabel?: string;
  /** With `designSizesWin`, when `styles` hold only a design's changes: its rules as stored, which the CSS is written from. */
  stored?: ResponsiveStyles;
  /** False where these styles are not the selected element's own (Column layout edits a part inside it): no states. */
  states?: boolean;
  /**
   * These styles are those of the box the canvas outlines for the selection (an element, or a placement as a whole), so
   * what the page measures of it holds for them: whether a container width chosen reaches it at this preview (#4139).
   */
  measured?: boolean;
  /**
   * These are the selected canvas element's own styles, and what they inherit comes from rules the panel cannot read (a
   * code component's stylesheet): a row with nothing set or showing through shows the value the page computes for it
   * in place of `defaultLabel` (32px, a colour's swatch and hex), where it can be measured for the size being edited,
   * and names `defaultLabel` as its source in its tooltip, its list and its reset. All sizes is measured at the
   * previewed width, which the source names; another size than the preview's, a state or a container width keeps
   * `defaultLabel` alone.
   */
  measureDefaults?: boolean;
  /**
   * Styles the element measured has over these (those of the one item picked, while these are what every item shares):
   * the page's value of what they set is theirs, and says nothing of what a row here inherits.
   */
  over?: ResponsiveStyles;
  /**
   * Whether an interaction group encloses the element these styles are for, so its group hover and group focus states
   * can show: they are offered there, and wherever such changes are already set (so they can be seen and reset).
   */
  grouped?: boolean;
  /**
   * Which of the element's own states besides hover (chosen, keyboard focus, pressed) it can ever be in, when that is
   * known (`ownStatesOf`, #4047): the others are not offered unless it already holds rules for them, or one is chosen.
   */
  ownStates?: readonly StyleState[];
  /** The part of the selected element these styles are for, when not its whole self: the canvas shows that part in a state. */
  statePart?: string;
  /**
   * A managed design's own element: its component's properties, whose site style properties (type "token") a style
   * may follow, so each placement's choice paints it. They are offered beside Site styles where the group fits.
   */
  properties?: Record<string, PropSchema>;
  /**
   * With `properties`: make a new site style property that a style follows, starting at `start` (the value it shows),
   * so each placement chooses it. Offered beside the component's properties.
   */
  onNewProperty?: (prop: string, start: StyleValue | undefined, state?: StyleState) => void;
  /** Where the named hover effects (#3492) are applied, when they are offered here. */
  hoverPresets?: HoverPresetsAt;
  /**
   * The styles the element started with (#4172), stored in the same rules as `styles`: only where `styles` differs from
   * them is a change, counted, marked and reset (to its starting value), while every value in `styles` shows in effect.
   */
  start?: ResponsiveStyles;
  /**
   * These are the selected canvas element's own styles: pointing at or focusing a padding or margin row marks the sides
   * it sets on that box on the canvas, with their sizes (#4512).
   */
  spacingHints?: boolean;
  /** The component's own code stacks this box (see `partStacksInCode`), though no style says so. */
  stacksInCode?: boolean;
  /**
   * A part of a code component: its own code lays the box out, so a list that offers its gaps or columns without Layout
   * offers them on a box already laid out as a row, stack or grid (#4934).
   */
  laidOutInCode?: boolean;
  /**
   * Quick restructuring of the container these styles belong to (#4898): switching it to a Stack, Row or Grid, and a
   * grid's column actions, offered from a menu in the Layout group's header.
   */
  layoutActions?: MenuItem[];
  /** The variables a code component's part declares (shared/part-variables.ts), set at rest in the Layout group. */
  variables?: Array<[string, PartVariable]>;
}) {
  const scope = useEditedScope();
  const fixedScope = useContext(FixedStyleScope) !== null;
  const chosenState = useStore((s) => s.styleState);
  const viewport = useStore((s) => s.viewport);
  // The changes, keyed as the styles are (a starting rule taken away kept as null): what every mark, count and reset
  // reads. Without starting styles, every stored rule is a change.
  const marks = (start ? changedStyles(styles, start) : styles) as ResponsiveStyles | undefined;
  const preview = sizeForWidth(viewport);
  // The shape of the selected element's box on the canvas, for a crop no aspect ratio declares (a fixed height, say):
  // or of the part the picture shows in, measured for as long as these controls show it (see framedPart).
  const box = image?.box;
  const framed = box ? framedKey(box) : null;
  const hidden = usePanelHidden();
  useEffect(() => {
    if (!box || hidden) return;
    setState({ framedPart: box });
    return () => {
      const now = getState().framedPart;
      if (now && framedKey(now) === framed) setState({ framedPart: null });
    };
  }, [framed, hidden]); // eslint-disable-line react-hooks/exhaustive-deps
  const boxRatio = useOverlay((s) => (!image ? null : framed ? framedRatio(s, framed) : selectedRatio(s)));
  // The groups opened to show every option they hold.
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  // The shape map's one tab stop (#6836): the part last moved to with the arrow keys.
  const [mapAt, setMapAt] = useState('radiusStartStart');
  const groupMenu = useMenu();
  const moreId = useId();
  const resetHintId = useId();
  const root = useRef<HTMLDivElement>(null);
  // Where keyboard focus goes once an action has removed the control that had it: the first of these
  // selectors that exists after the next update.
  const pendingFocus = useRef<{ selectors: string[]; least: boolean } | null>(null);
  useEffect(() => {
    const want = pendingFocus.current;
    if (!want || !root.current) return;
    for (const sel of want.selectors) {
      const el = root.current.querySelector<HTMLElement>(sel);
      if (el) {
        el.focus({ preventScroll: want.least });
        if (want.least) uncover(el);
        break;
      }
    }
    pendingFocus.current = null;
  });
  const focusNext = (...selectors: string[]) => {
    if (root.current?.contains(document.activeElement)) pendingFocus.current = { selectors, least: false };
  };
  // The same, where the list is to move no further than shows the control's row: focus alone would centre it.
  const focusNear = (selector: string) => {
    if (root.current?.contains(document.activeElement)) pendingFocus.current = { selectors: [selector], least: true };
  };
  // Scrolls up to a row above the top of the list's view, which the sizes and states stay pinned over.
  const uncover = (el: Element) => {
    const at = el.closest('.style-row') ?? el;
    const box = scroller(at);
    if (!box) return;
    const pinned = root.current?.querySelector('.style-scope')?.getBoundingClientRect().bottom ?? 0;
    const over = Math.max(box.getBoundingClientRect().top, pinned) + 8 - at.getBoundingClientRect().top;
    if (over > 0) box.scrollTop -= over;
  };
  // What must stay where it is on screen through the next update (#6836): a side or corner reset or cleared lists the
  // others that follow, some above it, and a pair's summary lists or tucks them above itself; the list scrolls by as
  // much, so the row or the summary stays under the pointer.
  // A change saved later (the map appearing above Border once it has a value) is waited for a moment; a scroll of the
  // list meanwhile is the author's, and is never undone.
  const placeKept = useRef<{ selector: string; top: number; scroll: number; at: number } | null>(null);
  const scroller = (el: Element) => {
    let box = el.parentElement;
    while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
    return box;
  };
  const keepPlace = (selector: string) => {
    const el = root.current?.querySelector(selector);
    placeKept.current = el
      ? { selector, top: el.getBoundingClientRect().top, scroll: scroller(el)?.scrollTop ?? 0, at: performance.now() }
      : null;
  };
  useLayoutEffect(() => {
    const kept = placeKept.current;
    if (!kept || !root.current) return;
    const el = root.current.querySelector(kept.selector);
    const box = el && scroller(el);
    // A list made shorter than where it was scrolled to is pulled back to its end, which is no scroll of the author's.
    const pulled = !!box && box.scrollTop < kept.scroll && box.scrollTop >= box.scrollHeight - box.clientHeight - 1;
    if (!el || ((box?.scrollTop ?? 0) !== kept.scroll && !pulled)) {
      placeKept.current = null;
      return;
    }
    const moved = el.getBoundingClientRect().top - kept.top;
    if (Math.abs(moved) >= 0.5 && box) {
      box.scrollTop += moved;
      placeKept.current = null;
    } else if (performance.now() - kept.at > 1500) placeKept.current = null;
  });
  const [liveShape] = useState(liveValues);
  // Group states are offered inside a group, or where one already holds changes or a rule the element started with
  // (one taken away stays offered, for its reset).
  const groupOffered = !!states && (!!grouped || hasGroupStyles(styles) || hasGroupStyles(start));
  const listed = withChildProps(allowed, !!gridChild, !!orderedChild);
  const candidates = listed?.length ? listed : STYLE_PROPS.map((p) => p.id);
  // Hover, focus and pressed states are offered where a property a state can change is, or where one is already set.
  const statesOffered =
    states &&
    (candidates.some((p) => isStateStyleProp(p) || (groupOffered && isStateStyleProp(p, 'groupHover'))) ||
      hasStateStyles(styles) ||
      hasStateStyles(start));
  // The element's own states besides hover that apply (#4047): those it can be in, any it holds rules for (so they can
  // be seen and reset), and the one chosen, which stays until Default or another selection.
  // Every set of rules on this element is read: its own, as it started, and the design's under a placement's (a part's
  // focus rule, or its container widths, set in its design).
  const ruleSets = [styles, stored, start, inherited, ...(layers ?? []).map((l) => l.styles)];
  const holds = (st: StyleState) =>
    ruleSets.some((sx) =>
      Object.entries(sx ?? {}).some(([k, v]) => parseStyleScopeKey(k)?.state === st && !!v && Object.keys(v).length > 0)
    );
  const ownOffered = ownStates && OWN_STATES.filter((st) => ownStates.includes(st) || chosenState === st || holds(st));
  // Container width rules, in any state, changed or as the element started: Container width shows for them (#4047).
  const contained = ruleSets.some((sx) => CONTAINER_SCOPES.some((c) => has(sx, c, null, true)));
  // A group state chosen for another element is no state of this one.
  const state = statesOffered && (!isGroupStyleState(chosenState) || groupOffered) ? chosenState : null;
  // A drag's value is drawn in the shape map until what it saved arrives, or the size or state changes.
  useEffect(() => liveShape.clear(), [liveShape, styles, scope, state]);
  // A value set outside the offered controls (by the AI, say) still gets a row, so it can be seen and reset.
  const setOutside = listed?.length
    ? [...new Set([...rulesIn(styles, state), ...rulesIn(start, state)].flatMap((sc) => Object.keys(sc ?? {})))].filter(
        (id) => !listed.includes(id)
      )
    : [];
  // A container width range being edited, rather than a screen size; or the one screen size being edited.
  const range = isContainerScope(scope) ? scope : undefined;
  const edited: Size | undefined = scope === 'base' || isContainerScope(scope) ? undefined : scope;
  // In a state, only what a state can change; in a container width, only what one can hold (never Hidden).
  const props = (listed?.length ? [...listed, ...setOutside].map((id) => STYLE_PROP_MAP[id]).filter(Boolean) : STYLE_PROPS).filter(
    (p) => (!state || isStateStyleProp(p.id, state)) && (!range || !containerStyleError(p.id))
  );
  // Where the values shown are stored: the size being edited, in the chosen state or at rest.
  const at = (sc: StyleScope) => styleScopeKey(sc, state ?? undefined);
  const own = styles?.[at(scope)] ?? {};
  const offered = (id: string) => !listed?.length || listed.includes(id);
  // Every layer of rules on the element, weakest first, with these styles in it as the strongest when the design's
  // layers given leave them out. A design's changes are written in the same rules as what they change, so its rules as
  // stored are one layer.
  const ownIndex = layers?.findIndex((l) => l.styles === styles) ?? -1;
  const cascadeLayers: StyleLayer[] =
    ownIndex >= 0
      ? layers!
      : designSizesWin && !layers
        ? [{ styles: stored ?? styles, strength: 1 }]
        : [
            ...(layers ?? (inherited ? [{ styles: inherited, strength: 1 }] : [])),
            { styles, strength: Number.MAX_SAFE_INTEGER, wideColumns }
          ];
  // What shows through in the container width being edited when nothing is set there: the previewed size's cascade,
  // with each layer's own rules for that width over its screen sizes.
  const rangeUnder = (prop: string, at: Size = preview, from = { styles, inherited, cascadeLayers }) =>
    containerUnder({
      prop,
      range: range!,
      preview: at,
      styles: from.styles,
      layers: from.cascadeLayers,
      ownLayer: ownIndex >= 0 ? ownIndex : designSizesWin && !layers ? 0 : cascadeLayers.length - 1,
      inherited: from.inherited,
      designSizesWin
    });
  // The same sources with Border given to each side, or Corner radius to each corner (see partRules). A set of rules
  // read twice stays one object, which is how the edited one is told among the layers.
  const partSources = (short: PartShorthand) => {
    const made = new Map<ResponsiveStyles, ResponsiveStyles | undefined>();
    const give = (rules: ResponsiveStyles | undefined, beside?: ResponsiveStyles) => {
      if (!rules) return rules;
      if (!made.has(rules)) made.set(rules, partRules(rules, beside, short));
      return made.get(rules);
    };
    // Editing a design everywhere, a changed Border or Corner radius sits in one rule with the design's own parts.
    const mine = give(styles, designSizesWin ? inherited : undefined);
    const theirs = give(inherited);
    const layered = <T extends StyleLayer>(list: T[]) =>
      list.map((l) => ({ ...l, styles: give(l.styles, designSizesWin ? inherited : undefined) }));
    return { styles: mine, inherited: theirs, layers: layers && layered(layers), cascadeLayers: layered(cascadeLayers) };
  };
  // The layer these controls edit among cascadeLayers.
  const ownLayer = ownIndex >= 0 ? ownIndex : designSizesWin && !layers ? 0 : cascadeLayers.length - 1;
  // The layers the provenance popover traces (#4605). A resolved design given without its layers repeats its value for
  // all sizes at every size, so only what a size changes is kept as that size's rule.
  const traced: StyleLayer[] = cascadeLayers.map((l, i) =>
    i === ownLayer || layers || !l.styles
      ? l
      : {
          ...l,
          styles: Object.fromEntries(
            Object.entries(l.styles).map(([k, v]) => {
              const at = parseStyleScopeKey(k);
              const all = at && at.scope !== 'base' ? l.styles?.[styleScopeKey('base', at.state)] : undefined;
              return [
                k,
                all ? Object.fromEntries(Object.entries(v ?? {}).filter(([p, x]) => JSON.stringify(all[p]) !== JSON.stringify(x))) : v
              ];
            })
          ) as ResponsiveStyles
        }
  );
  const layerName = (i: number) =>
    (layers ? layerInfo?.[i]?.name : undefined) ??
    (i === ownLayer ? 'This element' : !layers ? 'The design' : traced[i].strength >= 2 ? 'The selected look' : 'Component design');
  const traceInfo: ProvenanceLayerInfo[] = traced.map((_, i) => ({
    name: layerName(i),
    open: i === ownLayer || !layers ? undefined : layerInfo?.[i]?.open
  }));
  // The popover open, for which property, and what the browser computes for it once measured.
  const provenance = useMenu();
  const [computed, setComputed] = useState<{ prop: string; values: ComputedValues | null } | null>(null);
  // Read by the open popover's rows, which are asked again on every render.
  const computedRef = useRef(computed);
  computedRef.current = computed;
  const asked = useRef(0);
  // Where a provenance row in this layer goes: its scope and state here, with its property's control focused.
  const goTo = (e: ProvenanceEntry) => {
    if (e.layer !== ownLayer) return traceInfo[e.layer]?.open?.({ scope: e.scope, ...(e.state ? { state: e.state } : {}), prop: e.prop });
    // Controls fixed to one size and state (a style preset) leave the editor's own where they are.
    if (fixedScope) return setState({ styleFocus: { prop: e.prop, at: Date.now(), owner: moreId } });
    setState({
      styleScope: e.scope,
      styleState: e.state ?? null,
      styleStatePart: e.state ? (statePart ?? null) : null,
      styleFocus: { prop: e.prop, at: Date.now(), owner: moreId }
    });
  };
  // The width range of the query container around the selected element, as the canvas measures it: its container
  // rules apply there too, so the trace reads them (when these are its own styles, and no range is being edited).
  const traceSelection = useStore((s) => s.selection);
  const traceQuery = useOverlay((o) => o.queryWidth);
  const measuredRange =
    measured && !range && traceSelection && traceQuery?.key === queryKey(traceSelection) && typeof traceQuery.width === 'number'
      ? containerScopeAt(traceQuery.width)
      : undefined;
  // What the page computes for the rows that fall back to `defaultLabel` (measureDefaults): measured for the selection
  // at the previewed size, when that is the size being edited or All sizes, at rest, and again a moment after each
  // change to the project, the preview's width or the website's palette, once the canvas has drawn it. Each reading is
  // tagged with the revision, width and palette it was taken at, so one taken before a change (an override since reset)
  // is never read as after. A page still drawing an earlier revision is asked again a moment later, a few times; until
  // it shows this one, nothing it answers counts.
  // The selected box's layout as the page measures it at the previewed size, when these are its own styles: a grid's
  // columns and rows, and a grid item's grid and the cells it covers, for the grid diagrams (#5940).
  const spacingReport = useOverlay((o) => o.spacing);
  // The area pointed at or focused in a grid item's placement map, whose consequence the line under it says.
  const [placeAim, setPlaceAim] = useState<string | null>(null);
  const layoutNow =
    measured &&
    traceSelection &&
    spacingReport &&
    spacingReport.desc.node === traceSelection.nodeId &&
    !spacingReport.desc.part &&
    spacingReport.desc.slot === undefined
      ? spacingReport.layout
      : null;
  /**
   * A grid's own map: its columns and rows as the page lays them out at the previewed size, where that is the size
   * being edited (or All sizes) and the page lays out as many columns as `text` gives, or as-many-as-fit ones;
   * otherwise its columns in proportion to their sizes.
   */
  const gridMap = (text: StyleValue | undefined) => {
    const parsed = diagramColumns(text);
    const fit = typeof text === 'string' && /auto-fi(t|ll)/i.test(text);
    const fits =
      layoutNow?.kind === 'grid' &&
      !state &&
      (scope === 'base' || scope === preview) &&
      layoutNow.cols.length > 0 &&
      (fit || layoutNow.cols.length === parsed.length);
    return {
      columns: fits ? layoutNow.cols.map((w) => Math.max(w, 1)) : parsed,
      rowSizes: fits ? layoutNow.rows : undefined,
      hint: fits
    };
  };
  /**
   * The head of a grid item's placement: its grid, drawn small at the size being edited (the previewed one under All
   * sizes), with the cells the item covers outlined and the grid's areas to place it in, and the grid's name to select
   * it by. `shownUnder` reads what shows through at the edited size.
   */
  const placement = (shownUnder: (prop: string) => StyleValue | undefined) => {
    if (!gridParent) return null;
    // All sizes is drawn at the previewed size, but never a phone's, whose own layout All sizes' areas do not reach.
    const mapSize: typeof preview = scope === 'base' || range ? (preview === 'phone' ? 'desktop' : preview) : (scope as typeof preview);
    const shape = gridParent.sizes[mapSize];
    // The page's own layout is only this map's when it is the size the preview shows.
    const cell = mapSize === preview ? layoutNow?.cell : undefined;
    const areas = areasOf(shape?.gridTemplateAreas);
    const columns = cell
      ? cell.cols.map(([, size]) => Math.max(size, 1))
      : diagramColumns(shape?.gridTemplate ?? columnsFallback(shape?.columns as StyleValue | undefined)?.text, shape?.columns);
    // The item's placement as it is at the drawn size: its own at the edited size, or under All sizes the narrowest
    // rule that reaches that size, its own before its design's.
    const read = (prop: string) => {
      let v: StyleValue | undefined;
      if (scope === mapSize) v = own[prop] ?? shownUnder(prop);
      else
        for (const sc of [...responsiveScopesAt(mapSize)].reverse()) {
          v = styles?.[sc]?.[prop] ?? inherited?.[sc]?.[prop];
          if (v !== undefined) break;
        }
      return typeof v === 'string' || typeof v === 'number' ? String(v) : undefined;
    };
    const area = read('gridArea');
    const named = area && area !== 'auto' ? areas.find((a) => a.name === area) : undefined;
    const start = Number(read('columnStart'));
    const span = read('columnSpan');
    const rows = diagramRows(shape?.gridTemplateRows, areas, cell?.rows.length ?? 0);
    const rect: GridCover | null = named
      ? { col: [named.columnStart, named.columnEnd - named.columnStart + 1], row: [named.rowStart, named.rowEnd - named.rowStart + 1] }
      : null;
    // Unmeasured, a start line and span say its columns, but not its row, which page order gives: no row is drawn.
    // Full width runs from the first line to the last, whatever start is set beside it.
    const startAt = span === 'full' ? 1 : Number.isInteger(start) && start >= 1 ? start : null;
    const colsOnly: [number, number] | null =
      startAt === null ? null : [startAt, span === 'full' ? Math.max(1, columns.length - startAt + 1) : Math.max(1, Number(span) || 1)];
    const cover: GridCover | null = cell ? { col: cell.col, row: cell.row } : rect;
    const where = cover ? coverPlace(cover) : null;
    const lower = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);
    const span2 = (a: number, n: number) => (n === 1 ? `Column ${a}` : `Columns ${a} to ${a + n - 1}`);
    // A start or span set alongside an area still moves its edges, which the page shows.
    const moved =
      !!rect &&
      !!cell &&
      (rect.col[0] !== cell.col[0] || rect.col[1] !== cell.col[1] || rect.row[0] !== cell.row[0] || rect.row[1] !== cell.row[1]);
    const resting =
      !shape || shape.layout !== 'grid'
        ? `Not a grid on ${SCOPE_LABEL[mapSize]}`
        : named
          ? moved
            ? `In ${named.name}, moved to ${lower(where!)} by its start or span`
            : `In ${named.name}: ${lower(where ?? areaPlaceWords(named))}`
          : area && area !== 'auto' && areas.length
            ? `${area} is not an area of this grid at this size${where ? `. ${where}` : ''}`
            : where
              ? `${where}${startAt !== null ? '' : ', in page order'}`
              : colsOnly
                ? `${span2(colsOnly[0], colsOnly[1])}, in the row page order gives it`
                : 'In page order';
    // What pressing the area pointed at or focused will do, said before it is done.
    const aimed = placeAim && areas.some((a) => a.name === placeAim) ? placeAim : null;
    const others = aimed ? (gridParent.occupants[mapSize]?.[aimed] ?? []) : [];
    const listed = others.length <= 2 ? others.join(' and ') : `${others.slice(0, -1).join(', ')} and ${others.at(-1)}`;
    const backTo = own.gridArea !== undefined ? shownUnder('gridArea') : undefined;
    // Pressing the chosen area takes back only a rule of the size being edited: its own, or under the size it is drawn
    // at, Auto set here. Where a narrower size's own rule places it, pressing sets this size's to the same.
    const mine = own.gridArea === aimed;
    const how = !aimed
      ? resting
      : aimed === named?.name && mine
        ? `Click again to take it out of ${aimed}${typeof backTo === 'string' && backTo !== 'auto' ? `, back to ${backTo}` : ''}`
        : aimed === named?.name && scope === mapSize
          ? `Click again to set it back to Auto here`
          : aimed === named?.name
            ? `${SCOPE_LABEL[mapSize]} places it in ${aimed} by a rule of its own. Clicking sets ${scopeLabel(scope)} to ${aimed} too`
            : others.length
              ? `${aimed} already holds ${listed}: ${others.length === 1 ? 'both' : 'all'} would share it`
              : `Place it in ${aimed}`;
    const title = gridParent.name;
    // Pressing the chosen area again takes it back: to the value under it where this size has its own, else Auto.
    const choose = (name: string) =>
      own.gridArea === name
        ? onSet('gridArea', null)
        : name === named?.name && scope === mapSize
          ? onSet('gridArea', 'auto')
          : onSet('gridArea', name);
    return (
      <div className="grid-place" data-grid-place key="grid-place">
        <div className="grid-place-head">
          <span className="grid-place-title">
            <span className="grid-place-in">In</span> <strong>{title}</strong>
            <span className="grid-place-size">{SCOPE_LABEL[mapSize]}</span>
          </span>
          {gridParent.ref && (
            <button
              type="button"
              className="btn sm ghost"
              aria-label={`Select ${title}`}
              onClick={() => setState({ selection: gridParent.ref })}
            >
              Select grid
            </button>
          )}
        </div>
        {shape?.layout === 'grid' && (
          <>
            {areas.length > 0 && <p className="grid-place-cue">Choose an area to place it there.</p>}
            <GridDiagram
              label={`${title} map`}
              columns={columns}
              rows={rows}
              rowSizes={cell?.rows.map(([, size]) => size)}
              areas={areas}
              active={named?.name ?? null}
              cover={cover}
              areaAction="assign"
              onArea={choose}
              onAim={setPlaceAim}
              hint={cell ? 'parent' : false}
            />
          </>
        )}
        <p className={`grid-place-where${aimed ? ' is-aim' : ''}`} aria-live="polite">
          {how}
        </p>
      </div>
    );
  };
  const scheme = useCanvasScheme();
  const measureAt =
    measureDefaults && traceSelection && !state && !range && (scope === 'base' || scope === preview)
      ? measuredAt(`${queryKey(traceSelection)}|${preview}`, viewport, scheme)
      : null;
  const revision = useStore((s) => (measureDefaults ? (s.snapshot?.revision ?? null) : null));
  const sampleFor = measureAt ? sampleKey(measureAt, revision) : null;
  const [measuredNow, setMeasuredNow] = useState<MeasuredSample | null>(null);
  useEffect(() => {
    if (!sampleFor) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Under the pointer the fill may be the hovered one, so it is left out and asked again until the pointer is away.
    let held = false;
    const read = (tries: number) => {
      timer = setTimeout(() => {
        void readComputedReading(MEASURED_NAMES).then((got) => {
          if (!live) return;
          if (got && !readingShows(got.revision, revision)) return void (tries > 1 && read(tries - 1));
          if (got?.hovered) {
            if (!held) setMeasuredNow({ key: sampleFor, values: withoutFill(got.values) });
            held = true;
            return read(5);
          }
          if (!got && held) return void (tries > 1 && read(tries - 1));
          setMeasuredNow(got ? { key: sampleFor, values: got.values } : null);
        });
      }, 300);
    };
    read(5);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [sampleFor, revision]);
  // The values measured while nothing set a property, kept for its reset once something does: what the reset brings
  // back. Site styles changing, which may change any of them, forgets them all.
  const tokensKey = useMemo(() => (measureDefaults ? JSON.stringify(tokens.map((t) => [t.id, t.value])) : ''), [measureDefaults, tokens]);
  const remembered = useRef<{ tokens: string; values: Map<string, Measured> }>({ tokens: '', values: new Map() });
  if (remembered.current.tokens !== tokensKey) remembered.current = { tokens: tokensKey, values: new Map() };
  /**
   * The value the page computes for `p` where it is the theme's alone: nothing here, under it or as the element started
   * sets the property at any size or state (nor, for type, a text style, or for a fill, a picture over it), which the page's value would include. With a
   * value set here, or no reading yet of the page as it is now, the one measured before, if any.
   */
  const measuredFor = (p: StylePropDef): Measured | undefined => {
    if (!measureAt || !sampleFor) return undefined;
    const ruled = (id: string) => setsStyle([styles, inherited, start, over], id);
    const theirs =
      !ruled(p.id) && !(TEXT_STYLE_SETS.has(p.id) && ruled('textStyle')) && !(p.id === 'background' && ruled('backgroundImage'));
    return measuredDefault(p, { at: measureAt, current: sampleFor, sample: measuredNow, theirs, baseline: remembered.current.values });
  };
  // Where a measured value comes from, as its row's description and its list's heading say: All sizes names the size
  // it was measured at.
  const measuredFrom = scope === 'base' ? `${defaultLabel} on ${SCOPE_LABEL[preview]}` : defaultLabel;
  // A property to focus, from a provenance row here or one that opened this layer: the Style section that offers it
  // opens its group to show it, and focuses its control.
  const styleFocus = useStore((s) => s.styleFocus);
  useEffect(() => {
    if (!styleFocus || !root.current) return;
    if (Date.now() - styleFocus.at > 2000) return void setState({ styleFocus: null });
    // A jump within one Style section is that section's alone; one that opened another layer goes to whichever shows it.
    if (styleFocus.owner && styleFocus.owner !== moreId) return;
    // Taken once the popover that asked has closed: focus moved while a menu is open goes back to the menu.
    if (document.activeElement?.closest('[role="menu"]')) return;
    const def = STYLE_PROP_MAP[styleFocus.prop];
    const sel = `[data-prop="${CSS.escape(styleFocus.prop)}"] .style-control :is(select, input, textarea, button:not(:disabled))`;
    const el = root.current.querySelector<HTMLElement>(sel);
    if (el) {
      setState({ styleFocus: null });
      el.focus();
      el.scrollIntoView?.({ block: 'nearest' });
    } else {
      // The group that lists it here: Column gap moves to Multi-column on a box that flows. A side or corner that
      // follows its shorthand is listed once its pair's followers are shown.
      const group = grouping.find((x) => x.id === def?.id)?.group;
      const short = partShorthand(styleFocus.prop);
      const opens = [group, short && partsKey(short)].filter((k): k is string => !!k && !open.has(k));
      if (opens.length) setOpen((was) => new Set([...was, ...opens]));
    }
  });
  // Under All sizes every size counts, so a phone-only preset still offers the duration that would apply to it. A
  // container width applies at every screen size too, so what the element shows there at each of them counts.
  const reached = (id: string): StyleValue[] => {
    if (!range) return styleReached({ prop: id, scope: scope as ResponsiveScope, styles, inherited, designSizesWin, wideColumns });
    const v = styles?.[range]?.[id];
    return v !== undefined ? [v] : SIZES.map((z) => rangeUnder(id, z).value).filter((x): x is StyleValue => x !== undefined);
  };
  // Layout controls that only mean something for a stack or grid show when the layout is one at a size the edit
  // reaches, and offsets when the element is positioned there: a stack on phones offers Gap under All sizes.
  const layouts = reached('layout');
  // A code part whose list names them without Layout is laid out by its own code (a theme section's row of buttons or
  // grid of cards, #4934): no style says so, and nothing here could make it a stack or grid, so they always show there.
  const layoutInCode = !!laidOutInCode && !offered('layout');
  const flexLike = layouts.some((l) => l === 'stack' || l === 'row' || l === 'grid');
  const grid = layouts.includes('grid');
  // Text columns need a box that flows: stacked or a grid at every size the edit reaches, they draw nothing. Read size
  // by size, since a size with no layout of its own flows (unless the component's code stacks the box).
  const layoutAt = (z: Size) =>
    range
      ? (styles?.[range]?.layout ?? rangeUnder('layout', z).value)
      : styleEffective({ prop: 'layout', scope: z, styles, inherited, designSizesWin, wideColumns });
  const stacked = !(
    scope === 'base' || isContainerScope(scope) ? SIZES : SIZES.filter((z) => scopeAppliesAt(scope as ResponsiveScope, z))
  ).some((z) => {
    const v = layoutAt(z);
    return v === 'block' || (v === undefined && !stacksInCode);
  });
  // On a box that flows, Column gap is the space between its text columns, and is listed with them.
  const textColumnGap = offered('columnCount') && !flexLike && !stacked;
  const positioned = reached('position').some((v) => v !== 'static');
  // Set at any size: such a row always shows, so "From All sizes" and "Phone uses …" are never hidden.
  const setAnywhere = (id: string) =>
    own[id] !== undefined || [...rulesIn(styles, state), ...rulesIn(start, state)].some((sc) => sc?.[id] !== undefined);
  // A side or corner with a value of its own, here at any size or in a rule under it, is listed under its shorthand
  // whatever its summary shows (#6836). One with none follows its shorthand.
  const partOwn = (id: string) =>
    setAnywhere(id) ||
    [inherited, ...cascadeLayers.map((l) => l.styles)].some((rules) => rulesIn(rules, state).some((r) => r?.[id] !== undefined));
  // A side or corner of a shorthand among `rel`, the rows a group lists, which lists it (see partsBlock).
  const inListedPair = (id: string, rel: StylePropDef[]) => {
    const short = partShorthand(id);
    return !!short && rel.some((p) => p.id === short);
  };
  const relevant = (id: string) => {
    if (setAnywhere(id)) return true;
    // Order moves only an item of a grid or stack.
    if (id === 'order') return !!orderedChild;
    if (
      id === 'columns' ||
      id === 'gridTemplate' ||
      id === 'gridTemplateRows' ||
      id === 'gridAutoFlow' ||
      id === 'gridAutoRows' ||
      id === 'gridAutoColumns' ||
      id === 'gridTemplateAreas'
    )
      return grid || layoutInCode;
    // Wrap is flex-wrap, which a grid ignores: it shows for a stack or row, or once set so it can be reset.
    if (id === 'wrap') return layoutInCode || wrapApplies(layouts);
    if (id === 'align' || id === 'justify' || id === 'gap' || id === 'rowGap') return flexLike || layoutInCode;
    if (id === 'columnGap') return flexLike || textColumnGap || layoutInCode;
    // Offsets do nothing until the element is positioned, and show as one box of four.
    if (isInsetSide(id)) return positioned || INSET_SIDES.some(setAnywhere);
    // An origin, duration or easing shows once what it refines is in effect.
    return refinementShown(id, reached, offered) ?? true;
  };
  const total = Object.values(marks ?? {}).reduce((n, s) => n + Object.keys(s ?? {}).length, 0);
  // A size's reset clears its hover, focus and pressed changes with it, so they count as its changes. In a state,
  // only that state's changes at this size count.
  const here = state
    ? Object.keys(marks?.[at(scope)] ?? {}).length
    : Object.entries(marks ?? {}).reduce((n, [k, s]) => n + (parseStyleScopeKey(k)?.scope === scope ? Object.keys(s ?? {}).length : 0), 0);
  const sizeName = (s: StyleScope) => scopeLabel(s).toLowerCase();
  // " on hover", " with keyboard focus", " while pressed": after a property or a size, in the chosen state.
  const inState = state ? ` ${STATE_WORDS[state]}` : '';

  // What shows through when nothing is set here, and where it comes from. In a state, that is this state's value for
  // All sizes, the design's (or its look's) in this state, or the resting style.
  // In a container width, it is what the previewed size shows, from this element's own value for that size, for all
  // sizes, or the design.
  // A side is also set by Border, and a corner by Corner radius, so each is looked up in rules that give it its
  // shorthand's value.
  // Where a value showing through comes from, as its row's note says it and the shape map names it.
  const fromWords = (shows: { from?: string; fromScope?: Size }, shortName: string) =>
    shows.from === 'shorthand'
      ? `From ${shortName}`
      : shows.from === 'all-sizes'
        ? 'From All sizes'
        : shows.from === 'size'
          ? `From ${SCOPE_LABEL[shows.fromScope ?? preview]}`
          : shows.from === 'design'
            ? `From ${inheritedFrom}`
            : shows.from === 'default'
              ? 'From Default'
              : undefined;
  const showingOf = (id: string) => {
    const short = partShorthand(id);
    const read = short ? partSources(short) : { styles, inherited, layers, cascadeLayers };
    const showsThrough = (prop: string) =>
      state
        ? stateUnder({ ...read, prop, scope, state, preview, designSizesWin, wideColumns })
        : range
          ? rangeUnder(prop, preview, read)
          : styleUnder({ ...read, prop, scope: scope as ResponsiveScope, designSizesWin, wideColumns });
    // An unset side or corner takes the Border or Corner radius set in the very rule being edited, which is written
    // before it; a design's own side or corner in that rule still comes after.
    const here: Record<string, StyleValue | undefined> = short
      ? { ...(designSizesWin ? inherited?.[at(scope)] : undefined), ...own, [id]: undefined }
      : {};
    const kept = designSizesWin ? inherited?.[at(scope)]?.[id] : undefined;
    const overruled = !!short && cornerOverruled({ layers: read.cascadeLayers, ownLayer: ownIndex, prop: id, scope, state, preview });
    const shows =
      kept !== undefined && short
        ? ({ value: kept, from: 'design' } as const)
        : short && here[short] !== undefined && !overruled
          ? ({ value: here[short]!, from: 'shorthand' } as const)
          : showsThrough(id);
    // Whether a side or corner follows its shorthand (#6836): Border or Corner radius set in the very rule being edited
    // gives it its value, as nothing of its own in that rule, a design's own there, or a later layer stops it. That is
    // the question the summary answers: which parts a change to the shorthand here moves. One showing a value of its own
    // from a weaker rule (All sizes under Phone, the resting style under Hover) still follows: a shorthand set here would
    // replace it, as the canvas would.
    const follows = !!short && own[id] === undefined && kept === undefined && !overruled;
    return { short, read, showsThrough, shows, follows };
  };

  const row = (p: StylePropDef, side = false) => {
    // One of the Position box's four cells, named by its side alone.
    const cell = isInsetSide(p.id);
    const value = own[p.id];
    const label = labelOf(p);
    const { short, read, showsThrough, shows } = showingOf(p.id);
    const shortName = short ? labelOf(STYLE_PROP_MAP[short]) : '';
    const shownUnder = (prop: string) => showsThrough(prop).value;
    // Border, Corner radius, or one of their sides or corners: drawn in the shape map.
    const shapeRow = !!short || Object.hasOwn(SHORTHAND_PARTS, p.id);
    // A side or corner that comes to follow its shorthand here stays listed, where it was.
    // Border or Corner radius cleared keeps its place too, as the map above it goes.
    const keepPart = () => {
      if (!shapeRow) return;
      keepPlace(`[data-prop="${CSS.escape(p.id)}"]`);
      if (short) setOpen((was) => new Set(was).add(partsKey(short)));
    };
    const under = shows.value;
    const underText = describeStyleValue(p, under, tokens, properties);
    // Where nothing shows through: the theme's value, where the page measures it.
    const rowMeasured = under === undefined ? measuredFor(p) : undefined;
    const underFrom = fromWords(shows, shortName);
    // Under All sizes, a size with its own value here wins over whatever is set for all sizes; so does the
    // design's own value for the previewed size when nothing here overrides it (or, for a component's own
    // design, whenever it has one).
    // A column count that the same styles' column sizes override is never written, so it is no exception.
    const written = read.styles ? withColumnSizes(read.styles) : read.styles;
    const exceptions = scope === 'base' ? SIZES.filter((s) => (state ? read.styles?.[at(s)] : written?.[s])?.[p.id] !== undefined) : [];
    const lines: Array<{ text: string; previewed?: boolean; quiet?: boolean }> = [];
    // A size's own value, led by what it means for the canvas when that size is the one previewed.
    // A value never breaks before its own size ("2XS (4px)").
    const whole = (v: StyleValue) => describeStyleValue(p, v, tokens, properties).replace(/ \(/g, '\u00a0(');
    const uses = (s: Size, v: StyleValue, from = '') => ({
      text: `${SCOPE_LABEL[s]}${s === preview ? ' preview' : ''} uses ${whole(v)}${from}`,
      previewed: s === preview
    });
    // Another control writing the same CSS, set at a size: a size's own rule beats All sizes, and within one rule the
    // later declaration wins (Column sizes over Columns). The winner at a size is named on this row.
    // Column sizes set for All sizes also override a column count saved for tablet or desktop: that count is never written.
    const rivalAt = (s: StyleScope) => (state ? undefined : winningRival(p.id, s, styles));
    const rivalName = (r: string) => (STYLE_PROP_MAP[r] ? labelOf(STYLE_PROP_MAP[r]) : r);
    const insteadAt = (s: Size) => {
      const r = rivalAt(s);
      return r
        ? { text: `${SCOPE_LABEL[s]}${s === preview ? ' preview' : ''} uses ${rivalName(r)} instead`, previewed: s === preview }
        : undefined;
    };
    // A background image showing through says where it comes from inside its own card.
    if (value === undefined && underFrom && p.kind !== 'media')
      lines.push({ text: underFrom, quiet: underFrom === `From ${inheritedFrom}` });
    // The theme is where anything not changed here is expected to come from, as the design is: the control shows its
    // measured value (its own or its field's placeholder, which a screen reader reads with it), and its source is named
    // for screen readers here and in the control's tooltip and list.
    if (value === undefined && rowMeasured) lines.push({ text: measuredFrom, quiet: true });
    for (const s of exceptions) lines.push(insteadAt(s) ?? uses(s, read.styles![at(s)]![p.id]!));
    // At one size, a value set here that a rival set here outranks.
    const outranked = scope !== 'base' && value !== undefined ? rivalAt(scope) : undefined;
    if (outranked) lines.push({ text: `${rivalName(outranked)} wins here`, previewed: scope === preview });
    const designAtPreview = read.inherited?.[preview]?.[p.id];
    // A value for All sizes that the stylesheet keeps off phones (a grid of several columns): phones show the design.
    const ownReachesPreview = allSizesReach(p.id, value, preview, wideColumns);
    const designOnPhone = read.inherited?.phone?.[p.id];
    const skipsPhone =
      !state &&
      scope === 'base' &&
      value !== undefined &&
      !exceptions.includes('phone') &&
      !rivalAt('phone') &&
      !allSizesReach(p.id, value, 'phone', wideColumns);
    if (skipsPhone)
      lines.push(
        designOnPhone !== undefined
          ? uses('phone', designOnPhone, ` from ${inheritedFrom}`)
          : { text: 'Tablet and desktop only', previewed: preview === 'phone' }
      );
    if (state) {
      // In a state, the sizes above are the exceptions there are; the design's resting values are what shows through.
    } else if (scope === 'base' && designSizesWin) {
      // Editing a design: each size it gives its own value keeps that value over any change for All sizes, even one
      // that happens to match it now, so it is always named, size by size.
      for (const s of SIZES) {
        const own = read.inherited?.[s]?.[p.id];
        if (!exceptions.includes(s) && !(s === 'phone' && skipsPhone) && own !== undefined)
          lines.push({
            text: `${SCOPE_LABEL[s]}${s === preview ? ' preview' : ''} keeps ${whole(own)} from the design`,
            previewed: s === preview
          });
      }
    } else if (
      !skipsPhone &&
      scope === 'base' &&
      !ownReachesPreview &&
      !exceptions.includes(preview) &&
      designAtPreview !== undefined &&
      JSON.stringify(designAtPreview) !== JSON.stringify(read.inherited?.base?.[p.id])
    )
      lines.push(uses(preview, designAtPreview, ` from ${inheritedFrom}`));
    // A size where only a rival is set (nothing of this property's own there) is named too.
    if (scope === 'base')
      for (const s of SIZES) {
        const line = exceptions.includes(s) ? undefined : insteadAt(s);
        if (line) lines.push(line);
      }
    // A side with a value of its own (Padding top) that beats this pair (Vertical padding) where it is set: the pair
    // still moves the other side, so the side keeping its own value is named, size by size when they differ.
    if (!state && Object.hasOwn(SPACING_PAIRS, p.id)) {
      const over = pairSidesOverridden(cascadeLayers, p.id);
      const reach =
        scope === 'base' ? SIZES : isContainerScope(scope) ? [] : SIZES.filter((s) => scopeAppliesAt(scope as ResponsiveScope, s));
      const named = (sides: string[]) => sides.map(rivalName).join(' and ');
      const each = reach.map((s) => ({ s, sides: over[s] ?? [] }));
      const same = each.every((e) => named(e.sides) === named(each[0].sides));
      const wins = (sides: string[]) => `${named(sides)} ${sides.length > 1 ? 'win on their sides' : 'wins on its side'}`;
      if (scope === 'base' && same && each[0].sides.length)
        lines.push({ text: `${wins(each[0].sides)} at every screen size`, previewed: true });
      else
        for (const { s, sides } of each)
          if (sides.length)
            lines.push({ text: `${SCOPE_LABEL[s]}${s === preview ? ' preview' : ''}: ${wins(sides)}`, previewed: s === preview });
      // A container width's rules apply wherever that width holds, which the canvas cannot tell: a side set there here
      // is named, without saying which wins.
      for (const c of CONTAINER_SCOPES) {
        const sides = SPACING_PAIRS[p.id].filter((side) => styles?.[c]?.[side] !== undefined);
        if (sides.length) lines.push({ text: `${CONTAINER_SCOPE_LABEL[c]} (${CONTAINER_SCOPE_RANGE[c]}) also sets ${named(sides)}` });
      }
    }
    // Rules for the width of the container around it beat every screen size wherever that width holds, so the
    // previewed size's value above may not be what a placement in a narrow column shows. Named in each state too, so a
    // reset for every size says what it clears; each is changed by choosing its width above. The width being edited
    // shows its own value in the control.
    for (const c of CONTAINER_SCOPES) {
      if (c === range) continue;
      const key = styleScopeKey(c, state ?? undefined);
      const mine = read.styles?.[key]?.[p.id];
      const v = mine ?? read.inherited?.[key]?.[p.id];
      if (v !== undefined)
        lines.push({
          text: `${CONTAINER_SCOPE_LABEL[c]} (${CONTAINER_SCOPE_RANGE[c]}) uses ${whole(v)}${mine === undefined ? ` from ${inheritedFrom}` : ''}`
        });
    }
    // A change for one size: what its reset brings back, when that is known and different.
    if (scope !== 'base' && value !== undefined && under !== undefined && JSON.stringify(under) !== JSON.stringify(value))
      lines.push({
        text: `${shows.from === 'shorthand' ? `${shortName} has` : underFrom === 'From All sizes' ? 'All sizes has' : underFrom === 'From Default' ? 'Default has' : shows.from === 'size' ? `${SCOPE_LABEL[preview]} has` : `${inheritedFrom.charAt(0).toUpperCase()}${inheritedFrom.slice(1)} has`} ${whole(under)}`
      });
    // An outline draws nothing without a line style. The theme's keyboard focus ring brings its own.
    if (
      (p.id === 'outlineWidth' || p.id === 'outlineOffset' || p.id === 'outlineColor') &&
      value !== undefined &&
      state !== 'focus' &&
      state !== 'groupFocus' &&
      ![styles, inherited].some((rules) => Object.values(rules ?? {}).some((r) => r?.outlineStyle && r.outlineStyle !== 'none'))
    )
      lines.push({ text: 'Draws once Outline style is set' });
    // A line wrapping set beside it wins over the one line it needs.
    if (p.id === 'truncate' && value === 'ellipsis' && !['nowrap', 'pre', undefined].includes(own.whiteSpace as string | undefined))
      lines.push({ text: 'Line wrapping set here wins, so the text can still wrap' });
    // A column rule draws nothing without a line style either.
    if (
      (p.id === 'columnRuleWidth' || p.id === 'columnRuleColor') &&
      value !== undefined &&
      ![styles, inherited].some((rules) => Object.values(rules ?? {}).some((r) => r?.columnRuleStyle && r.columnRuleStyle !== 'none'))
    )
      lines.push({ text: 'Draws once Column rule is set' });
    if ((p.id === 'columnCount' || p.id === 'columnWidth') && stacked && offered('layout'))
      lines.push({ text: `Needs ${labelOf(STYLE_PROP_MAP.layout)} set to Flow` });
    // Every rule that sets this property or competes with it, for the note below and the provenance popover (#4605).
    const trace = styleProvenance({ prop: p.id, layers: traced, ownLayer, scope, state, preview, measuredRange });
    // A column count for All sizes can lose in the preview with no size's own rule to name: Column sizes for All sizes
    // are written after it from tablet up (#6506). It takes the place of whatever else was said of the previewed size.
    // Neither shows in a preview that flows or stacks.
    const gridShown = p.id === 'columns' && scope === 'base' && !state && (layoutAt(preview) ?? 'grid') === 'grid';
    const beatenBy = gridShown ? rivalShown(trace, p.id) : undefined;
    if (beatenBy) {
      const others = lines.filter((l) => !l.previewed);
      lines.length = 0;
      lines.push({ text: `${SCOPE_LABEL[preview]} preview uses ${rivalName(beatenBy)} instead`, previewed: true }, ...others);
    }
    // An option Component Studio's preview shows over these styles (#6873) sets this property too: the canvas shows
    // its value at the previewed size whatever is set here, so that leads, in place of what the size says of these.
    // Placements whose options, or own changes, set it over these styles keep that value, so a change here never shows
    // on them: where the option the preview shows is the only one doing it, one line says both.
    const keptOn = !state && !range ? overriddenOn?.(p.id, scope) : undefined;
    let shownOver: { name: string; value: StyleValue } | undefined;
    if (previewOver?.length && !state && (scope === 'base' || scope === preview)) {
      const pair = Object.entries(SPACING_PAIRS).find(([, sides]) => (sides as readonly string[]).includes(p.id))?.[0];
      const valueIn = (o: (typeof previewOver)[number]) =>
        [p.id, pair]
          .filter((k): k is string => !!k)
          .flatMap((k) => [o.styles?.[at(preview)]?.[k], o.styles?.[at('base')]?.[k]])
          .find((v) => v !== undefined);
      const over = [...previewOver].reverse().find((o) => valueIn(o) !== undefined);
      if (over) shownOver = { name: over.name, value: valueIn(over)! };
    }
    if (shownOver) {
      const others = lines.filter((l) => !l.previewed);
      lines.length = 0;
      const one = keptOn?.whole && keptOn.who.length === 1 && keptOn.who[0] === shownOver.name;
      lines.push(
        one
          ? {
              text: `${uses(preview, shownOver.value, ` from ${shownOver.name}`).text}, which ${keptOn!.on} ${/^(the only|1[ \u00a0])/.test(keptOn!.on) ? 'keeps' : 'keep'}`,
              previewed: true
            }
          : uses(preview, shownOver.value, ` from ${shownOver.name}`),
        ...others
      );
      if (!one && keptOn) lines.push({ text: keptOn.text });
    } else if (keptOn) lines.push({ text: keptOn.text });
    // The previewed size leads: it is why the canvas may not match the value above.
    lines.sort((a, b) => Number(!!b.previewed) - Number(!!a.previewed));
    const sourceId = `${moreId}-${p.id}-src`;
    // The popover is offered where the row says where its value comes from, or where more takes part than the value here
    // and one design value under it at the same size and state (which the row's placeholder or reset already says).
    // Plain: nothing the row's placeholder or the Text style row does not already say (see quietTrace).
    // Border's sides and Corner radius's corners are listed with it (#6836): one of them set in the very rule this row
    // edits, or a side's or corner's own shorthand there, is nothing the rows do not already say.
    const kin: readonly string[] = short ? [short] : Object.hasOwn(SHORTHAND_PARTS, p.id) ? SHORTHAND_PARTS[p.id as PartShorthand] : [];
    const told = trace.filter((e) => !(kin.includes(e.prop) && e.layer === ownLayer && e.scope === scope && (e.state ?? null) === state));
    const plain = quietTrace(told, {
      prop: p.id,
      ownLayer,
      scope,
      state,
      canOpen: (layer) => !!traceInfo[layer]?.open,
      textStyleRow: rowShown('textStyle'),
      unset: traced[ownLayer]?.styles?.[at(scope)]?.[p.id] === undefined
    });
    // Hidden is written folded into the display every layout sets, which the trace does not follow: it is never offered.
    // "From Border" says all there is of a side that takes Border's value in the rule it edits.
    const offersTrace =
      p.id !== 'hidden' && (!plain || lines.some((l) => !l.quiet && !(shows.from === 'shorthand' && l.text === underFrom)));
    const showProvenance = (trigger: HTMLElement) => {
      const id = ++asked.current;
      // The CSS this property writes, from the rule in effect: its own when it is this property's (Padding top read as
      // padding-block-start even where Vertical padding supplies it), else the rival's or composite's that wins.
      const shown = trace.find((e) => e.wins) ?? trace.find((e) => e.winsSide) ?? trace[0];
      const mine =
        (shown?.prop === p.id ? shown : undefined) ??
        trace.find((e) => e.prop === p.id && (!e.loss || e.loss.kind === 'beaten')) ??
        trace.find((e) => e.prop === p.id);
      const own = mine ? cssNames(p.id, mine.value) : [];
      // With no value of its own, the CSS property named after it where the winner writes it (Row gap read as row-gap
      // where Gap supplies it), else whatever the winner writes.
      const fromShown = shown ? cssNames(shown.prop, shown.value) : [];
      const kebab = p.id.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
      const names = (own.length ? own : fromShown.some((c) => cssCovers(c, kebab)) ? [kebab] : fromShown).slice(0, 8);
      setComputed(measured && names.length ? null : { prop: p.id, values: null });
      if (measured && names.length)
        void readComputedStyle(names).then((got) => {
          if (asked.current !== id) return;
          setComputed({ prop: p.id, values: got ? names.map((name) => ({ name, value: got[name] ?? '' })) : null });
        });
      provenance.openAt(
        trigger,
        () =>
          provenanceItems({
            entries: trace,
            words: {
              prop: p.id,
              propName: (id) => (STYLE_PROP_MAP[id] ? labelOf(STYLE_PROP_MAP[id]) : id),
              value: (id, v) => (STYLE_PROP_MAP[id] ? describeStyleValue(STYLE_PROP_MAP[id], v, tokens, properties) : String(v)),
              layerName
            },
            layers: traceInfo,
            editable: (e) => e.layer === ownLayer || !!traceInfo[e.layer]?.open,
            go: goTo,
            computed: computedRef.current?.prop === p.id ? computedRef.current.values : undefined
          }),
        `Provenance of ${label}${inState}`
      );
    };
    // With starting styles, a rule is a change only where it differs from how the element started, and its reset brings
    // that starting value back (#4172).
    const startValue = start?.[at(scope)]?.[p.id];
    const changed = start ? styleRuleChanged(styles, start, at(scope), p.id) : value !== undefined;
    // What a reset brings back: the value, where it is known, else where the look comes from.
    const resetTo =
      startValue !== undefined
        ? ` to ${describeStyleValue(p, startValue, tokens, properties)}`
        : underText
          ? ` to ${underText} ${shows.from === 'shorthand' ? `from ${shortName}` : underFrom === 'From All sizes' ? 'from All sizes' : underFrom === 'From Default' ? 'from Default' : shows.from === 'size' ? `from ${SCOPE_LABEL[preview]}` : `from ${inheritedFrom}`}`
          : p.id === 'hidden'
            ? ' to Visible'
            : ` to ${defaultLabel.charAt(0).toLowerCase()}${defaultLabel.slice(1)}${rowMeasured ? ` (${scope === 'base' ? `${rowMeasured.text} on ${SCOPE_LABEL[preview]}` : rowMeasured.text})` : ''}`;
    const resetName = `Reset ${label}${inState}${scope === 'base' ? '' : ` on ${sizeName(scope)}`}${resetTo}`;
    // A grid item's placement rows are led by its grid, drawn small, with the cells it covers (#5940).
    const lead = p.id === GRID_CHILD_PROPS[0] && gridChild && gridParent && !state ? placement(shownUnder) : null;
    const rowEl = (
      <div
        className={`style-row${changed ? ' set' : ''}${side ? ' is-side' : ''}${side && hasPartGlyph(p.id) ? ' has-glyph' : ''}${cell ? ` is-inset inset-${p.id}` : ''}`}
        key={p.id}
        data-prop={p.id}
      >
        {/* Not a <label>: the reset button beside the name must never be the target of a click on the name.
            Each control carries its own accessible name. Pressed and moved sideways, the name drags the row's
            numeric field, if it has one (#5204); clicked, it focuses that field. */}
        <div className="style-label" onPointerDown={scrubFromName}>
          {side && hasPartGlyph(p.id) && (
            <PartGlyph
              part={p.id}
              // A corner drawn square where it shows none.
              square={(() => {
                const v = value ?? under;
                const end = isToken(v) ? resolved(tokens, v.token) : v;
                return short === 'radius' && (typeof end === 'string' || typeof end === 'number') && squareCorner(String(end));
              })()}
            />
          )}
          <Tooltip state={p.description}>
            <span>{cell ? INSET_NAMES[p.id as InsetSide] : side ? SIDES[p.id].short : label}</span>
          </Tooltip>
          {changed && (
            <Tooltip label="Reset" state={resetName.replace(/^Reset /, '')}>
              <button
                type="button"
                className="reset-dot"
                aria-label={resetName}
                onClick={() => {
                  // A side or corner reset here follows its shorthand again, and stays listed to show what it now takes.
                  keepPart();
                  focusNext(
                    `[data-prop="${p.id}"] .style-control :is(select, input, textarea, button:not(:disabled))`,
                    `[data-group="${p.group}"] :is(.style-group-toggle, .style-group-more)`,
                    '[role="radio"][aria-checked="true"]'
                  );
                  onSet(p.id, startValue ?? null, undefined, state ?? undefined);
                }}
              >
                <RotateCcw aria-hidden="true" />
              </button>
            </Tooltip>
          )}
        </div>
        <HintedControl prop={spacingHints && !hidden && isSpacingRow(p.id) ? p.id : null}>
          {p.kind === 'media' ? (
            // Each size and state has its own fields: an overlay refused in one never shows, or saves, in another.
            <BackgroundImageControl
              key={`${scope}:${state ?? ''}`}
              label={label}
              value={value}
              underText={underText}
              under={under}
              underFrom={underFrom}
              // Its Reset shows the layers beneath again only where it takes this size's own away (no starting layers).
              resets={changed && startValue === undefined}
              // At any screen size with no layers beneath, the last one removed removes the rule: an empty stack there
              // would also turn off a gradient the Background row paints for all sizes. A container width's rule can sit
              // over another size's own layers whichever size is previewed, so it keeps an empty stack.
              clears={!state && under === undefined && !isContainerScope(scope)}
              describedBy={lines.length ? sourceId : undefined}
              scope={scope}
              size={edited ?? preview}
              tokens={tokens}
              // The crop is drawn only where the canvas shows this value: not where the row names something else showing
              // in the preview (a size's own picture, or one the design keeps there). A container width's shows at the
              // previewed size, in a container that wide.
              previewed={
                (scope === preview || !!range || (scope === 'base' && !exceptions.includes(preview))) && !lines.some((l) => l.previewed)
              }
              revealKey={JSON.stringify(styles)}
              onSet={(v, rev) => onSet(p.id, v, rev, state ?? undefined)}
              onPreview={onPreview && !state ? (v) => onPreview(p.id, v as StyleValue | null) : undefined}
            />
          ) : p.kind === 'areas' ? (
            // Each size and state has its own list, as the other layered editors do.
            <GridAreasControl
              key={`${scope}:${state ?? ''}`}
              label={label}
              value={value}
              under={under}
              // The map draws the columns and rows the same size shows, beside the areas: as the page lays them out
              // where it measures that many, else in proportion to their sizes.
              {...gridMap(own.gridTemplate ?? shownUnder('gridTemplate') ?? columnsFallback(own.columns ?? shownUnder('columns'))?.text)}
              rows={own.gridTemplateRows ?? shownUnder('gridTemplateRows')}
              // On a phone with none of its own, areas set for all sizes are kept off it: say so rather than "No areas".
              emptyNote={
                scope === 'phone' &&
                (areasOf(styles?.base?.gridTemplateAreas).length > 0 || areasOf(inherited?.base?.gridTemplateAreas).length > 0)
                  ? 'The areas in All sizes apply on tablets and up. Add an area to give phones a layout of their own.'
                  : undefined
              }
              // In a container width, a rule taken away lets every screen size's areas back into that width.
              clears={under === undefined && !range}
              describedBy={lines.length ? sourceId : undefined}
              onSet={(v) => onSet(p.id, v, undefined, state ?? undefined)}
            />
          ) : p.kind === 'tracks' ? (
            // Each size and state has its own tracks, as the other layered editors do.
            <GridTracksControl
              key={`${scope}:${state ?? ''}`}
              propId={p.id}
              label={label}
              value={value}
              under={under}
              fallback={p.id === 'gridTemplate' ? columnsFallback(own.columns ?? shownUnder('columns')) : undefined}
              measuredShares={p.id === 'gridTemplate' ? gridMap(value ?? under).columns : undefined}
              sizeWords={SIZE_WORDS[scope as ScreenSizeKey]}
              options={p.options}
              // In a container width, a rule taken away lets every screen size's tracks back into that width.
              clears={under === undefined && !range}
              describedBy={lines.length ? sourceId : undefined}
              onSet={(v) => onSet(p.id, v, undefined, state ?? undefined)}
            />
          ) : p.kind === 'area' ? (
            <GridAreaControl
              key={`${scope}:${state ?? ''}`}
              label={label}
              value={value}
              underText={underText}
              names={gridAreas ?? []}
              describedBy={lines.length ? sourceId : undefined}
              onSet={(v) => onSet(p.id, v, undefined, state ?? undefined)}
            />
          ) : p.kind === 'clipPath' ? (
            // A shape has no interactive states, so it is shown on the canvas as it is dragged.
            <ClipPathControl
              key={scope}
              label={label}
              value={value}
              under={under}
              underText={underText}
              describedBy={lines.length ? sourceId : undefined}
              onSet={(v, rev) => onSet(p.id, v, rev, state ?? undefined)}
              onPreview={onPreview && !state ? (v) => onPreview(p.id, v) : undefined}
            />
          ) : p.kind === 'easing' ? (
            // The preview runs at the duration in effect here: this size's own, else what shows through.
            <EasingControl
              key={scope}
              label={label}
              value={value}
              under={under}
              underText={underText}
              duration={own.transitionDuration ?? shownUnder('transitionDuration')}
              describedBy={lines.length ? sourceId : undefined}
              onSet={(v, rev) => onSet(p.id, v, rev, state ?? undefined)}
            />
          ) : p.kind === 'filter' ? (
            // Each size and state has its own fields, as the other layered editors do.
            <FilterControl
              key={`${scope}:${state ?? ''}`}
              label={label}
              value={value}
              under={under}
              underText={underText}
              clears={scope === 'base' && !state && under === undefined}
              colors={tokens.filter((t) => t.group === 'color')}
              paint={(id) => linkedColor(tokens, { token: id })}
              describedBy={lines.length ? sourceId : undefined}
              onSet={(v) => onSet(p.id, v, undefined, state ?? undefined)}
            />
          ) : p.kind === 'textShadow' ? (
            // Each size and state has its own fields, as the other layered editors do.
            <TextShadowControl
              key={`${scope}:${state ?? ''}`}
              label={label}
              value={value}
              under={under}
              underText={underText}
              clears={scope === 'base' && !state && under === undefined}
              colors={tokens.filter((t) => t.group === 'color')}
              paint={(id) => linkedColor(tokens, { token: id })}
              describedBy={lines.length ? sourceId : undefined}
              onSet={(v) => onSet(p.id, v, undefined, state ?? undefined)}
            />
          ) : p.kind === 'transform' ? (
            // Each size and state has its own stack, as the other layered editors do; only the resting one previews as
            // it is dragged.
            <TransformControl
              key={`${scope}:${state ?? ''}`}
              label={label}
              value={value}
              under={under}
              underText={underText}
              underFrom={underFrom}
              scope={scope}
              // Its Reset shows the stack beneath again only where it takes this size's own away (no starting stack).
              resets={changed && startValue === undefined}
              clears={scope === 'base' && !state && under === undefined}
              describedBy={lines.length ? sourceId : undefined}
              onSet={(v, rev, o) => onSet(p.id, v, rev, state ?? undefined, o)}
              onPreview={onPreview && !state ? (v) => onPreview(p.id, v) : undefined}
            />
          ) : p.kind === 'origin' ? (
            <OriginControl
              key={`${scope}:${state ?? ''}`}
              label={label}
              value={value}
              under={under}
              describedBy={lines.length ? sourceId : undefined}
              onSet={(v) => onSet(p.id, v, undefined, state ?? undefined)}
            />
          ) : p.kind === 'transition' ? (
            // A preset reads as the one layer it is, timed by the Duration and Easing in effect here.
            (() => {
              const duration = own.transitionDuration ?? shownUnder('transitionDuration');
              const easing = own.transitionEasing ?? shownUnder('transitionEasing');
              return (
                <TransitionControl
                  key={`${scope}:${state ?? ''}`}
                  label={label}
                  value={value}
                  under={under}
                  underText={underText}
                  clears={scope === 'base' && !state && under === undefined}
                  presetTiming={{
                    durationMs: typeof duration === 'number' ? duration : undefined,
                    easing: typeof easing === 'string' ? easing : undefined
                  }}
                  describedBy={lines.length ? sourceId : undefined}
                  onSet={(v, rev) => onSet(p.id, v, rev, state ?? undefined)}
                />
              );
            })()
          ) : p.kind === 'fontFeatures' || p.kind === 'fontVariations' ? (
            // What the element's font offers (#4527): its own font, else its text style's, else Body's.
            (() => {
              const kind = p.kind === 'fontFeatures' ? 'features' : 'variations';
              const textStyle = own.textStyle ?? shownUnder('textStyle');
              const metrics = textStyleMetrics(tokens, textStyle);
              // With nothing set here or showing through, the text style's own settings are in effect.
              const inEffect = typeof under === 'string' ? under : metrics?.[kind];
              const weight = textWeight(own.fontWeight ?? shownUnder('fontWeight') ?? metrics?.weight);
              return (
                <FontSettingsField
                  key={`${scope}:${state ?? ''}`}
                  kind={kind}
                  label={label}
                  value={typeof value === 'string' ? value : inEffect}
                  stack={textFontStack(tokens, own.fontFamily ?? shownUnder('fontFamily'), textStyle)}
                  style={String(own.fontStyle ?? shownUnder('fontStyle') ?? '') === 'italic' ? 'italic' : 'normal'}
                  weight={Number.isFinite(weight) ? weight : 400}
                  // Clearing what is in effect from elsewhere saves "normal", so it stays cleared here.
                  clearTo={inEffect !== undefined ? 'normal' : null}
                  onSet={(v) => onSet(p.id, v, undefined, state ?? undefined)}
                  // A drag let go where it began, or cut short, takes its preview off: the page shows what is saved.
                  onLive={onPreview && !state ? (v) => onPreview(p.id, v) : undefined}
                />
              );
            })()
          ) : (
            <Control
              // A Position side's drag is called off, preview and all, by the box being set to another position
              // meanwhile at any size the edit reaches (Normal, under which a moving picture's box sets its offsets to auto).
              scrubSource={cell ? JSON.stringify([own.position ?? shownUnder('position') ?? null, reached('position')]) : undefined}
              def={p}
              // A side's full name, led by its short one where the full one does not start with it ("Top, padding top"):
              // "Top right corner" and "Top border" already do.
              label={
                side && !label.toLowerCase().startsWith(SIDES[p.id].short.toLowerCase())
                  ? `${SIDES[p.id].short}, ${label.charAt(0).toLowerCase()}${label.slice(1)}`
                  : label
              }
              value={value}
              under={under}
              underText={underText}
              underFrom={underFrom}
              defaultLabel={defaultLabel}
              measuredDefault={value === undefined ? rowMeasured : undefined}
              measuredFrom={measuredFrom}
              seedFrom={SIDES[p.id]?.pair === 'border' ? { here: own.border, under: shownUnder('border') } : undefined}
              tokens={tokens}
              properties={properties}
              onNewProperty={properties && onNewProperty ? (start) => onNewProperty(p.id, start, state ?? undefined) : undefined}
              state={state}
              describedBy={lines.length ? sourceId : undefined}
              onSet={(v, rev, o) => {
                // Cleared in its field or menu, a side or corner stays listed, as a reset leaves it. Border, Corner
                // radius and their parts keep their row in place as the map above them comes, goes or changes height.
                if (v === null || v === undefined) keepPart();
                else if (shapeRow) keepPlace(`[data-prop="${CSS.escape(p.id)}"]`);
                return onSet(p.id, v, rev, state ?? undefined, o);
              }}
              // The canvas shows a drag at rest only; the shape map draws it in a state too.
              onPreview={
                (onPreview && !state) || shapeRow
                  ? (v) => {
                      if (shapeRow) liveShape.set(p.id, v);
                      if (onPreview && !state) onPreview(p.id, v);
                    }
                  : undefined
              }
              onPoint={onPoint && !state ? (v) => onPoint(p.id, v) : undefined}
              changed={changed}
            />
          )}
        </HintedControl>
        {(lines.length > 0 || offersTrace) && (
          <div className={lines.every((l) => l.quiet) && !offersTrace ? 'sr-only' : 'style-source'}>
            {lines.length > 0 && (
              <span className="style-source-lines" id={sourceId}>
                {lines.map((l) => (
                  // The design is the expected source of anything not changed here, so it is named for screen
                  // readers only; everything else is shown.
                  <span key={l.text} className={l.quiet ? 'sr-only' : l.previewed ? 'previewed' : undefined}>
                    {/* The same mark as the scope's warning: a change here does not show at the previewed size. */}
                    {l.previewed && <EyeOff aria-hidden="true" />}
                    {l.text}
                  </span>
                ))}
              </span>
            )}
            {offersTrace && (
              // The source indicator: every rule behind the value, in cascade order (#4605).
              <button
                type="button"
                className="style-provenance"
                {...provenance.triggerProps(p.id)}
                // The visible words lead its name, which a voice command says to press it.
                aria-label={`Where it comes from, ${label}${inState}`}
                onClick={(e) => showProvenance(e.currentTarget)}
              >
                <Layers aria-hidden="true" />
                Where it comes from
              </button>
            )}
          </div>
        )}
        {p.kind === 'focus' && focusEditor(p, label, value, under)}
      </div>
    );
    return lead ? (
      <Fragment key={p.id}>
        {lead}
        {rowEl}
      </Fragment>
    ) : (
      rowEl
    );
  };

  // The crop a focal point is chosen in: the size being edited, or the previewed one under All sizes, worked
  // out the way the exported site applies the rules.
  const focusEditor = (p: StylePropDef, label: string, value: StyleValue | undefined, rowUnder: StyleValue | undefined) => {
    const own = image?.own ?? styles;
    const below = image?.below ?? (inherited ? [[inherited]] : []);
    const tiers = [[own], ...below];
    // In a container width, its fit and aspect ratio as every layer cascades them with that width's rules in play.
    const inRange = (z: Size, prop: string) => (range ? styleWinnerInRange(cascadeLayers, z, range, prop)?.value : undefined);
    const validFocus = (v: StyleValue) => parseFocus(v) !== null;
    // Under All sizes the crop shown is the previewed size's, unless that size keeps its own focus: then the
    // first size the all-sizes value does reach. When every size keeps its own, it reaches none.
    const keepsOwn = (z: Size) => own?.[z]?.[p.id] !== undefined && validFocus(own[z]![p.id]!);
    const fitAt = (z: Size) => {
      const v = inRange(z, 'objectFit') ?? cascadedStyle(tiers, z, 'objectFit');
      return typeof v === 'string' ? v.trim() : v;
    };
    // The ratio the site applies: a value that is not written there (a zero in it, say) is skipped here too, and
    // "auto" keeps the picture's own shape.
    const readable = (v: StyleValue) => String(v).trim() === 'auto' || parseRatioPair(v) !== null;
    const declaredAt = (z: Size) => {
      const v = inRange(z, 'aspectRatio');
      return parseRatio(v !== undefined && readable(v) ? v : cascadedStyle(tiers, z, 'aspectRatio', readable));
    };
    // The rules that can reach a size (Desktop's, at Wide): in a container width, that width's too.
    const reach = (z: Size): StyleScope[] => [...responsiveScopesAt(z), ...(range ? [range] : [])];
    const has = (z: Size, keys: string[]) =>
      tiers.some((t) => t.some((l) => reach(z).some((sc) => keys.some((k) => l?.[sc]?.[k] !== undefined))));
    // Among the sizes it reaches, one its ratio crops, so the pad has a crop to show.
    const sourceRatio = image?.width && image.height ? image.width / image.height : null;
    const crops = (z: Size) => {
      const r = declaredAt(z);
      return r !== null && fitCrops(fitAt(z)) && (sourceRatio === null || cropAxis(sourceRatio, r) !== null);
    };
    const reachable = TRAY_SIZES.filter((z) => !keepsOwn(z));
    const reached = edited ?? (range || !keepsOwn(preview) ? preview : (reachable.find(crops) ?? reachable[0]));
    const size = reached ?? preview;
    // The box's shape: a declared ratio; else, when a height can crop the picture, the box the canvas shows for
    // this size, which is the picture's own box only without borders or custom CSS. Otherwise it is unknown.
    const heightSet = has(size, ['height', 'maxHeight', 'minHeight', 'customCss']);
    const plainBox = !has(size, ['border', 'borderBlockStart', 'borderBlockEnd', 'borderInlineStart', 'borderInlineEnd', 'customCss']);
    // A code part's box takes the shape its code gives it unless a ratio is set here: the canvas's box is that shape,
    // unless a border set here takes room from the picture inside it.
    const measured = (heightSet || !!image?.codeBox) && plainBox && size === preview ? boxRatio : null;
    const ratio = declaredAt(size) ?? measured;
    const fit = fitAt(size);
    // Custom CSS is written after these properties, so it can set the crop itself.
    const custom = tiers.some((t) =>
      t.some((l) => reach(size).some((sc) => /\b(object-position|object-fit|aspect-ratio)\s*:/i.test(String(l?.[sc]?.customCss ?? ''))))
    );
    // What shows when nothing is set here: this element's value at this size when only its changes are listed
    // (Edit everywhere), its all-sizes value when a size is being edited, then whatever lies under it.
    // In a container width, what the row shows through there: the point a change to one axis keeps the other of.
    const current = value === undefined ? own?.[scope]?.[p.id] : undefined;
    const rangeUnderFocus = range && rowUnder !== undefined && validFocus(rowUnder) ? rowUnder : undefined;
    const under =
      (current !== undefined && validFocus(current) ? current : undefined) ??
      rangeUnderFocus ??
      cascadedStyle([[scope === 'base' ? undefined : ownUnder(own, scope)], ...below], size, p.id, validFocus);
    // What only the author changes about the crop: this element's own styles (a height that gives its box a new shape,
    // from here or a handle on the canvas, or an undo) and the ratio and fit that reach each size. The picture's size
    // and the box the canvas measures are left out, since both arrive after the picture is selected (#6468), and so is
    // which size the crop is shown at, which the picture's size can choose.
    const revealKey = JSON.stringify([own, TRAY_SIZES.map((z) => [declaredAt(z), fitCrops(fitAt(z))])]);
    return (
      <FocusEditor
        label={label}
        value={value}
        revealKey={revealKey}
        under={under}
        scope={scope}
        size={size}
        previewed={size === preview}
        unreached={scope === 'base' && !reached}
        uncertain={ratio === null && heightSet}
        custom={custom}
        bordered={!plainBox}
        ratio={ratio}
        fit={fit}
        image={image}
        onSet={(v, rev) => onSet(p.id, v, rev)}
        // The page's picture follows the point as it is dragged or stepped (#6935).
        onPreview={onPreview && !state ? (v) => onPreview(p.id, v) : undefined}
      />
    );
  };

  // Each group once, in registry order. A group in a long list shows its common rows and anything set at any size;
  // the rest open from a line under those rows, or from the heading of a group that shows none.
  // The four offsets stay together: one set anywhere keeps the whole box in view.
  const columned = textColumnGap ? props.map((p) => (p.id === 'columnGap' ? { ...p, group: 'multicol' as const } : p)) : props;
  const grouping = textElement ? withTextColor(columned) : columned;
  const groupList = styleRowGroups(grouping, {
    relevant,
    setAnywhere: (id) => (isInsetSide(id) ? INSET_SIDES.some(setAnywhere) : setAnywhere(id)),
    gridChild
  });
  // Whether a row is drawn: in its group's rows at rest, or among the rest once its group is opened.
  const rowShown = (id: string) =>
    groupList.some(
      ({ g, rel, visible, hidden }) => visible.some((p) => p.id === id) || (hidden > 0 && open.has(g) && rel.some((p) => p.id === id))
    );
  // Where the element is placed against a box (or the screen), the pins set all four offsets at once.
  const pinnable = reached('position').some((v) => v === 'absolute' || v === 'fixed');
  const insetBox = (sides: StylePropDef[]) => {
    const cellOf = (id: InsetSide) => {
      const p = sides.find((s) => s.id === id);
      return p ? row(p) : null;
    };
    // Each side's offset as the edited size shows it: set here, or showing through.
    const offsets = Object.fromEntries(
      INSET_SIDES.map((id) => [
        id,
        own[id] ??
          (range
            ? rangeUnder(id)
            : styleUnder({ prop: id, scope: scope as ResponsiveScope, styles, inherited, designSizesWin, wideColumns })
          ).value
      ])
    );
    const chosen = activePin(offsets);
    return (
      <div className="style-inset" key="inset" role="group" aria-label="Offsets">
        {cellOf('top')}
        {cellOf('left')}
        <div className="inset-center">
          {onSetMany && pinnable && sides.length === INSET_SIDES.length ? (
            <div className="inset-pins" role="group" aria-label="Pin presets">
              {INSET_PINS.map((pin) => (
                <Tooltip key={pin.id} label={pin.id === 'fill' ? 'Fill' : `Pin ${pin.label.toLowerCase()}`}>
                  <button
                    type="button"
                    className={`inset-pin pin-${pin.id}`}
                    aria-label={pin.id === 'fill' ? 'Fill' : `Pin ${pin.label.toLowerCase()}`}
                    aria-pressed={chosen === pin}
                    onClick={() => onSetMany(pinValues(pin), pin.id === 'fill' ? 'Pin all edges' : `Pin ${pin.label.toLowerCase()}`)}
                  >
                    <span aria-hidden="true" />
                  </button>
                </Tooltip>
              ))}
            </div>
          ) : (
            <span className="inset-element" aria-hidden="true" />
          )}
        </div>
        {cellOf('right')}
        {cellOf('bottom')}
      </div>
    );
  };
  // Border's sides, or Corner radius's corners (#6836): those listed, in the order the box is read, then a line saying
  // which follow it, which lists the rest. One with a value of its own here, or a rule of its own at another size or
  // state, is always listed. One reset or cleared here stays where it is (the change lists the followers), so it keeps
  // focus and its place under the pointer. Where every follower is listed already, the line only says so.
  const partsBlock = (short: PartShorthand, parts: StylePropDef[]) => {
    const key = partsKey(short);
    const followers = parts.filter((p) => showingOf(p.id).follows);
    const tucked = followers.filter((p) => !partOwn(p.id));
    const listing = tucked.length > 0 && open.has(key);
    const id = `${moreId}-${short}-parts`;
    // The shorthand's name is never left alone on a line of its own.
    const name = labelOf(STYLE_PROP_MAP[short]).replace(/ /g, '\u00a0');
    const noun = short === 'border' ? 'sides' : 'corners';
    // A part's name is never split across lines ("bottom left").
    const word = (p: StylePropDef) => SIDES[p.id].short.toLowerCase().replace(/ /g, '\u00a0');
    const all = SHORTHAND_PARTS[short].length;
    const rest = parts.filter((p) => !followers.includes(p));
    // With the shorthand set in the rule being edited, the parts that follow it show its value now. Without it, one may
    // still show a value of its own from a weaker rule (Bottom's 6px for All sizes, read under Phone): the line then
    // says what setting the shorthand here would do, which is what "follow" means here.
    const shorthandShows = JSON.stringify(showingOf(short).shows.value ?? null);
    const prospective =
      own[short] === undefined && followers.some((p) => JSON.stringify(showingOf(p.id).shows.value ?? null) !== shorthandShows);
    const where = `${scope !== 'base' ? `for ${scopeLabel(scope)}` : state ? '' : 'here'}${inState}`.trim();
    const text = prospective
      ? `Setting ${name} ${where} sets ${
          followers.length === all
            ? `all ${noun}`
            : followers.length === all - 1 && rest.length === 1
              ? `all ${noun} but ${word(rest[0])}`
              : listJoin(followers.map(word))
        }`
      : followers.length === all
        ? `All ${noun} follow ${name}`
        : followers.length === all - 1 && rest.length === 1
          ? `All ${noun} but ${word(rest[0])} follow ${name}`
          : `${listJoin(followers.map((p, i) => (i ? word(p) : SIDES[p.id].short.replace(/ /g, '\u00a0'))))} follow${followers.length === 1 ? 's' : ''} ${name}`;
    return (
      <Fragment key={key}>
        <div id={id} className="style-pair-parts">
          {parts.filter((p) => listing || partOwn(p.id) || !followers.includes(p)).map((p) => row(p, true))}
        </div>
        {followers.length > 0 &&
          (tucked.length ? (
            <button
              type="button"
              className="style-pair-toggle"
              data-pair={short}
              aria-expanded={listing}
              aria-controls={id}
              onClick={(e) => {
                // The line stays under the pointer as the rows above it come and go. From the keyboard, the first part
                // it lists takes focus, so Tab goes on through what was opened.
                keepPlace(`[data-pair="${short}"]`);
                if (!listing && e.detail === 0)
                  focusNext(`[data-prop="${CSS.escape(tucked[0].id)}"] .style-control :is(select, input, textarea, button:not(:disabled))`);
                toggle(key);
              }}
            >
              <ChevronRight aria-hidden="true" />
              <span>{text}</span>
            </button>
          ) : (
            <p className="style-pair-toggle is-told" data-pair={short}>
              <span className="style-pair-mark" aria-hidden="true" />
              <span>{text}</span>
            </p>
          ))}
      </Fragment>
    );
  };
  // The box's border and corners at a glance (#6836): each side and corner where it sits, with what it takes, around a
  // drawing of the shape they make. A part with a value of its own is drawn and named full strength, with a firmer edge
  // (tinted where it is a change here); one following its shorthand reads muted. Choosing one focuses its row, listing
  // it first if it is tucked away. One tab stop: the arrow keys move between the parts by where they sit. A drag on
  // Border's or Corner radius's fields is drawn as it goes, before it is saved.
  const shapeMap = (offered: StylePropDef[]) => <LiveShape key="shape" store={liveShape} render={(live) => shapeMapNow(offered, live)} />;
  const shapeMapNow = (offered: StylePropDef[], live: Readonly<Record<string, StyleValue>>) => {
    const ids = [...BORDER_SIDES, ...RADIUS_CORNERS];
    const text = (v: StyleValue | undefined) => {
      const end = isToken(v) ? resolved(tokens, v.token) : v;
      return typeof end === 'string' || typeof end === 'number' ? String(end).trim() : undefined;
    };
    const parts = Object.fromEntries(
      ids.map((id) => {
        const set = own[id] !== undefined;
        const short = partShorthand(id)!;
        const { shows, follows } = showingOf(id);
        // A value being dragged: the part's own, or its shorthand's where it follows it.
        const dragged = live[id] ?? (follows ? live[short] : undefined);
        const value = dragged ?? (set ? own[id] : shows.value);
        // Tinted as its row's field is: where it is a change here, which its row offers to reset.
        const changed = start ? styleRuleChanged(styles, start, at(scope), id) : set;
        const from = set ? 'set here' : fromWords(shows, labelOf(STYLE_PROP_MAP[short]))?.replace(/^From/, 'from');
        // One that follows but shows a value unlike its shorthand's, from a weaker rule (Bottom's 6px for All sizes,
        // read under Phone), is drawn full strength like one with its own value, without the edge or tint of one set here.
        const unlike =
          follows &&
          dragged === undefined &&
          JSON.stringify(value ?? null) !== JSON.stringify(live[short] ?? own[short] ?? showingOf(short).shows.value ?? null);
        return [id, { set, changed, follows, unlike, value, text: text(value), from }];
      })
    );
    // Nothing to draw where no side or corner takes anything but the theme's.
    if (ids.every((id) => parts[id].value === undefined)) return null;
    // A colour as the editor paints it: a site colour followed to its value.
    const paintOf = (color: string) => {
      const v = siteColorVar(color);
      const t = v ? tokens.find((x) => tokenVar(x.id) === v) : undefined;
      return t ? linkedColor(tokens, { token: t.id }) : v ? undefined : color.toLowerCase() === 'currentcolor' ? undefined : color;
    };
    const shared = text(live.border ?? own.border ?? showingOf('border').shows.value);
    const sharedBorder = shared ? parseBorder(shared) : null;
    // A width written as a keyword, as the page draws it.
    const WIDTH_WORDS: Readonly<Record<string, number>> = { thin: 1, medium: 3, thick: 5 };
    const side = (id: string) => {
      const t = parts[id].text;
      const b = t ? parseBorder(t) : null;
      const words = t?.toLowerCase().split(/\s+/) ?? [];
      const px = b ? (WIDTH_WORDS[b.width.toLowerCase()] ?? lengthPx(b.width)) : undefined;
      // No line at all: none or hidden, however the rest is written, or no width.
      const none = !!t && (words.includes('none') || words.includes('hidden') || px === 0);
      // A side drawn unlike Border says how, since its width alone would not: its line, its colour. That holds for one
      // shown from another rule too, though it follows a Border set here.
      // With no Border to compare with, a side's own colour and a line other than solid are shown as they are.
      const color = !b ? undefined : sharedBorder ? (b.color !== sharedBorder.color ? paintOf(b.color) : undefined) : paintOf(b.color);
      const line = !b
        ? undefined
        : sharedBorder
          ? b.line !== sharedBorder.line
            ? b.line
            : undefined
          : b.line !== 'solid'
            ? b.line
            : undefined;
      // A value the fields cannot read is shown as written, and drawn as unknown. A line unlike Border's is drawn in the
      // part's glyph, so the width keeps the room.
      const shown = !t ? undefined : none ? 'None' : b ? b.width : t;
      return { shown, px: none ? 0 : px, line: b?.line, unlike: line, color, known: !!b || none };
    };
    // The drawing: a 72 by 28 box inside a 78 by 34 frame, each side drawn inward from its edge at its own width up to
    // 6px, so a heavier edge reads in proportion. A corner bends at 0.6 of its radius (a share of the box for a
    // percentage); where bends would leave a side too short to see, all of them shrink together, as the page shrinks
    // radii that overlap. A bend between two widths tapers from one to the other, as the page draws it.
    const [x0, y0, x1, y1] = [3, 3, 75, 31];
    const bend = (id: string) => {
      const l = mapLength(parts[id].text);
      if (parts[id].value === undefined) return { r: 0, known: false };
      if (!l) return { r: 6, known: true };
      return { r: Math.min(14, 'share' in l ? l.share * 28 : l.px * 0.6), known: true };
    };
    const ink = (id: string) => (parts[id].follows && !parts[id].unlike ? 'var(--text-3)' : 'var(--text)');
    // An edge as the page draws it: its weight, its ink, and its line (a double line as two, the panel between). One
    // with no value, or no line, is a faint guide; one the fields cannot read is drawn at half strength.
    const paint = (id: string) => {
      const { px, line, known } = side(id);
      if (parts[id].value === undefined)
        return { stroke: 'var(--border-control)', width: 0, dash: '3 3', double: false, line: undefined, opacity: 1 };
      if (px === 0) return { stroke: 'var(--border-control)', width: 0, dash: '1 3', double: false, line: undefined, opacity: 1 };
      const width = px === undefined ? 2 : Math.min(6, Math.max(1, px));
      // Dashes as long as the line is wide, so a short side still shows them.
      const dash = line === 'dashed' ? `${width} ${width * 0.75}` : line === 'dotted' ? `0.01 ${width * 1.75}` : undefined;
      return {
        stroke: ink(id),
        width: line === 'double' ? Math.max(3, width) : width,
        dash,
        double: line === 'double',
        line,
        opacity: known ? 1 : 0.5
      };
    };
    const raw = RADIUS_CORNERS.map(bend);
    const room = 6;
    const fit = Math.min(
      1,
      ...[
        [raw[0].r + raw[1].r, x1 - x0],
        [raw[2].r + raw[3].r, x1 - x0],
        [raw[0].r + raw[2].r, y1 - y0],
        [raw[1].r + raw[3].r, y1 - y0]
      ].map(([sum, length]) => (sum > length - room ? (length - room) / sum : 1))
    );
    const radii = Object.fromEntries(RADIUS_CORNERS.map((id, i) => [id, { ...raw[i], r: raw[i].r * fit }]));
    // Each corner drawn as the top left is, turned into place: its side along the top (Top or Bottom border) and its
    // side down the left (Left or Right border).
    const CORNERS: ReadonlyArray<[string, string, string, string]> = [
      ['radiusStartStart', 'borderBlockStart', 'borderInlineStart', `translate(${x0} ${y0})`],
      ['radiusStartEnd', 'borderBlockStart', 'borderInlineEnd', `translate(${x1} ${y0}) scale(-1 1)`],
      ['radiusEndStart', 'borderBlockEnd', 'borderInlineStart', `translate(${x0} ${y1}) scale(1 -1)`],
      ['radiusEndEnd', 'borderBlockEnd', 'borderInlineEnd', `translate(${x1} ${y1}) scale(-1 -1)`]
    ];
    // How far along each side a corner reaches: its bend, and a short arm when it is square, so its ink shows.
    const reach = Object.fromEntries(
      CORNERS.map(([id, across, down]) => [id, Math.max(radii[id].r, 5, paint(across).width, paint(down).width)])
    );
    const corner = ([id, across, down, place]: (typeof CORNERS)[number]) => {
      const { r, known } = radii[id];
      const e = reach[id];
      const [a, d] = [paint(across), paint(down)];
      // A following corner beside a side drawn full strength carries that side's ink round the bend, as the page does.
      const fill = !known
        ? 'var(--border-control)'
        : [id, across, down].some((x) => (x === id || paint(x).width > 0) && ink(x) === 'var(--text)')
          ? 'var(--text)'
          : 'var(--text-3)';
      // Neither side drawn: the corner's shape alone, thin.
      if (!a.width && !d.width) {
        const k = 0.75;
        const path = r > k ? `M${k} ${e}V${r}A${r - k} ${r - k} 0 0 1 ${r} ${k}H${e}` : `M${k} ${e}V${k}H${e}`;
        return <path key={id} d={path} transform={place} stroke={fill} strokeWidth={1.5} strokeDasharray={known ? undefined : '2 2'} />;
      }
      // Two sides with the same broken or double line: the line carried round the bend.
      if (a.line && a.line !== 'solid' && a.line === d.line) {
        const w = (a.width + d.width) / 2;
        const k = w / 2;
        const path = r > k ? `M${k} ${e}V${r}A${r - k} ${r - k} 0 0 1 ${r} ${k}H${e}` : `M${k} ${e}V${k}H${e}`;
        const dash = a.line === 'dashed' ? `${w} ${w * 0.75}` : a.line === 'dotted' ? `0.01 ${w * 1.75}` : undefined;
        return (
          <g key={id} transform={place}>
            <path d={path} stroke={fill} strokeWidth={w} strokeDasharray={dash} strokeLinecap={a.line === 'dotted' ? 'round' : 'butt'} />
            {a.double && <path d={path} stroke="var(--panel)" strokeWidth={w / 3} />}
          </g>
        );
      }
      // Otherwise filled: the outer bend on the box's edge, the inner one short of it by each side's width.
      const [wh, wv] = [a.width, d.width];
      const outer = r > 0 ? `M0 ${e}V${r}A${r} ${r} 0 0 1 ${r} 0H${e}` : `M0 ${e}V0H${e}`;
      const inner = r > wv && r > wh ? `V${wh}H${r}A${r - wv} ${r - wh} 0 0 0 ${wv} ${r}V${e}` : `V${wh}H${wv}V${e}`;
      return <path key={id} d={`${outer}${inner}Z`} transform={place} fill={fill} opacity={Math.min(a.opacity, d.opacity)} />;
    };
    // A side between its corners' reach, drawn inward from the box's edge, or as a guide along it.
    const SIDE_LINES: ReadonlyArray<[string, (inset: number) => string]> = [
      ['borderBlockStart', (k) => `M${x0 + reach.radiusStartStart} ${y0 + k}H${x1 - reach.radiusStartEnd}`],
      ['borderInlineEnd', (k) => `M${x1 - k} ${y0 + reach.radiusStartEnd}V${y1 - reach.radiusEndEnd}`],
      ['borderBlockEnd', (k) => `M${x0 + reach.radiusEndStart} ${y1 - k}H${x1 - reach.radiusEndEnd}`],
      ['borderInlineStart', (k) => `M${x0 + k} ${y0 + reach.radiusStartStart}V${y1 - reach.radiusEndStart}`]
    ];
    const edge = ([id, at]: (typeof SIDE_LINES)[number]) => {
      const e = paint(id);
      if (!e.width) return <path key={id} d={at(0.5)} stroke={e.stroke} strokeWidth={1} strokeDasharray={e.dash} strokeLinecap="round" />;
      const d = at(e.width / 2);
      return (
        <g key={id} opacity={e.opacity}>
          <path
            d={d}
            stroke={e.stroke}
            strokeWidth={e.width}
            strokeDasharray={e.dash}
            strokeLinecap={e.line === 'dotted' ? 'round' : 'butt'}
          />
          {e.double && <path d={d} stroke="var(--panel)" strokeWidth={e.width / 3} />}
        </g>
      );
    };
    const reachable = new Set(offered.map((p) => p.id));
    const stop = reachable.has(mapAt) ? mapAt : MAP_GRID.flat().find((id) => id && reachable.has(id));
    // The next part from `id` in a direction, past the drawing in the middle.
    const step = (id: string, dr: number, dc: number) => {
      const r0 = MAP_GRID.findIndex((row) => row.includes(id));
      const c0 = MAP_GRID[r0].indexOf(id);
      for (let r = r0 + dr, c = c0 + dc; r >= 0 && r < 3 && c >= 0 && c < 3; r += dr, c += dc) {
        const at = MAP_GRID[r][c];
        if (at && reachable.has(at)) return at;
      }
      return undefined;
    };
    // Its row takes focus; only a part tucked under its summary lists the others that follow with it.
    const go = (id: string) => {
      setMapAt(id);
      setState({ styleFocus: { prop: id, at: Date.now(), owner: moreId } });
    };
    const cell = (id: string, at: 'start' | 'center' | 'end') => {
      const p = STYLE_PROP_MAP[id];
      const short = partShorthand(id)!;
      const { changed, follows, unlike, value, text: written, from } = parts[id];
      const s = short === 'border' ? side(id) : undefined;
      const shown = s ? s.shown : written;
      const said = value === undefined ? defaultLabel : describeStyleValue(p, value, tokens, properties);
      // Its value and where it comes from, in the words of its row.
      const name = [labelOf(p), said, from].filter(Boolean).join(', ');
      const content = (
        <>
          <PartGlyph part={id} square={short === 'radius' && squareCorner(written)} line={s?.unlike} />
          <span>{shown ?? (value === undefined ? 'Default' : said)}</span>
          {s?.color && <ColorChip className="shape-part-swatch" color={s.color} />}
        </>
      );
      const className = `shape-part at-${at}${follows ? (unlike ? ' is-unlike' : '') : ' is-own'}${changed ? ' is-set' : ''}`;
      // A part this list does not offer is drawn, not pressed: there is no row to go to.
      if (!reachable.has(id))
        return (
          <span key={id} className={`${className} is-shown`} role="img" aria-label={name}>
            {content}
          </span>
        );
      // Its tip opens away from the drawing, above the top row and the middle one and below the bottom row, from the
      // cell's outer edge.
      const line = MAP_GRID.findIndex((row) => row.includes(id));
      return (
        <Tooltip key={id} label={`Edit ${labelOf(p).toLowerCase()}`} side={line === 2 ? 'bottom' : 'top'} align={at}>
          <button
            type="button"
            className={className}
            data-part={id}
            aria-label={name}
            tabIndex={id === stop ? 0 : -1}
            onClick={() => go(id)}
            onKeyDown={(e) => {
              const moves: Record<string, [number, number]> = {
                ArrowUp: [-1, 0],
                ArrowDown: [1, 0],
                ArrowLeft: [0, -1],
                ArrowRight: [0, 1]
              };
              const order = MAP_GRID.flat().filter((x): x is string => !!x && reachable.has(x));
              const next =
                e.key === 'Home' ? order[0] : e.key === 'End' ? order.at(-1) : moves[e.key] ? step(id, ...moves[e.key]) : undefined;
              if (!moves[e.key] && e.key !== 'Home' && e.key !== 'End') return;
              e.preventDefault();
              if (!next) return;
              setMapAt(next);
              e.currentTarget.closest('.shape-map')?.querySelector<HTMLElement>(`[data-part="${next}"]`)?.focus();
            }}
          >
            {content}
          </button>
        </Tooltip>
      );
    };
    return (
      // A toolbar: one stop, the arrow keys between its parts, as a screen reader announces it.
      <div className="shape-map" role="toolbar" aria-label="Sides and corners">
        {cell('radiusStartStart', 'start')}
        {cell('borderBlockStart', 'center')}
        {cell('radiusStartEnd', 'end')}
        {cell('borderInlineStart', 'start')}
        <svg className="shape-map-box" width="78" height="34" viewBox="0 0 78 34" fill="none" aria-hidden="true">
          {SIDE_LINES.map(edge)}
          {CORNERS.map(corner)}
        </svg>
        {cell('borderInlineEnd', 'end')}
        {cell('radiusEndStart', 'start')}
        {cell('borderBlockEnd', 'center')}
        {cell('radiusEndEnd', 'end')}
      </div>
    );
  };
  const toggle = (g: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(g)) next.add(g);
      return next;
    });
  const group = ({ g, rel, visible, hidden: tucked }: (typeof groupList)[number]) => {
    // A side or corner tucked away that follows a shorthand listed here is reached from that shorthand's summary, not
    // counted among what opening the group shows.
    const hidden = tucked - rel.filter((p) => !visible.includes(p) && inListedPair(p.id, rel)).length;
    const expanded = hidden > 0 && open.has(g);
    const title = STYLE_GROUP_LABELS[g];
    const bodyId = `${moreId}-${g}`;
    // One control a group, one job each (#7024): a group that shows nothing closed opens from its header; one that shows
    // some rows (a code part's own variables among them) has a plain heading, and a line under its rows shows the rest.
    const partial = visible.length > 0 || (g === 'layout' && !!variableFields);
    // Border's sides and Corner radius's corners, under a shorthand listed here (#6836), are listed by its summary of
    // those that follow it (see partsBlock).
    const shown = expanded ? rel : visible;
    const pairs = SHORT_PAIRS.filter((short) => shown.some((p) => p.id === short));
    const inPair = (p: StylePropDef) => {
      const short = partShorthand(p.id);
      return !!short && pairs.includes(short);
    };
    const rows = withSidesUnderPairs(shown.filter((p) => !inPair(p)));
    const listed = new Set(rows.map((p) => p.id));
    const head =
      hidden > 0 && !partial ? (
        <button type="button" className="style-group-toggle" aria-expanded={expanded} aria-controls={bodyId} onClick={() => toggle(g)}>
          <span className="style-group-name">{title}</span>
          <ChevronRight aria-hidden="true" />
        </button>
      ) : (
        <div className="style-group-title" aria-hidden="true">
          {title}
        </div>
      );
    // The first control among the rows opening the group adds, as they are drawn. A side or corner is left to its
    // shorthand's summary.
    const firstRevealed = () =>
      `:is(${rel
        .filter((p) => !visible.includes(p) && !inListedPair(p.id, rel))
        .map((p) => `[data-prop="${CSS.escape(p.id)}"]`)
        .join(', ')}) .style-control :is(select, input, textarea, button):not(:disabled)`;
    // The Layout group's header offers the container's quick restructuring (#4898) beside its name.
    const actions = g === 'layout' && layoutActions?.length ? layoutActions : null;
    return (
      <div key={g} className="style-group" role="group" aria-label={title} data-group={g}>
        {actions ? (
          <div className="style-group-head">
            {head}
            <Tooltip label="Layout actions">
              <button
                type="button"
                className="icon-btn style-group-action"
                {...groupMenu.triggerProps()}
                aria-label="Layout actions"
                onClick={(e) => groupMenu.openAt(e.currentTarget, actions, 'Layout actions')}
              >
                <Ellipsis />
              </button>
            </Tooltip>
          </div>
        ) : (
          head
        )}
        <div id={bodyId} className="style-group-body">
          {rows.map((p) => {
            if (!isInsetSide(p.id)) {
              const el = row(p, Object.hasOwn(SIDES, p.id) && listed.has(SIDES[p.id].pair));
              // A shorthand is followed by its sides or corners; the box's shape leads the first of Border and Corner
              // radius.
              const short = pairs.find((x) => x === p.id);
              if (!short) return el;
              return (
                <Fragment key={p.id}>
                  {short === rows.find((r) => pairs.some((x) => x === r.id))?.id &&
                    pairs.length === SHORT_PAIRS.length &&
                    shapeMap(rel.filter((r) => partShorthand(r.id) !== null))}
                  {el}
                  {partsBlock(
                    short,
                    rel.filter((r) => partShorthand(r.id) === short)
                  )}
                </Fragment>
              );
            }
            // The four draw once, where the first of them is listed.
            const sides = rows.filter((r) => isInsetSide(r.id));
            return sides[0] === p ? insetBox(sides) : null;
          })}
          {g === 'layout' && variableFields}
        </div>
        {hidden > 0 && partial && (
          <button
            type="button"
            className="style-pair-toggle style-group-more"
            aria-expanded={expanded}
            aria-controls={bodyId}
            onClick={() => {
              // The line stays under the pointer as rows come and go above it, as far as the first row it shows stays
              // in view: that row takes focus, so Tab goes on through what was opened.
              keepPlace(`[data-group="${g}"] .style-group-more`);
              if (!expanded) focusNear(firstRevealed());
              toggle(g);
            }}
          >
            <ChevronRight aria-hidden="true" />
            <span>{expanded ? 'Show fewer' : `Show ${hidden} more`}</span>
          </button>
        )}
      </div>
    );
  };
  // A code part's own variables, at rest: in the Layout group, or a Layout group of their own where it offers none.
  const variableFields =
    !state && variables?.length
      ? variables.map(([name, spec]) => {
          // What shows through is what the page writes: a value the part does not take (a theme update put it out of
          // range) is left out of every layer, as the stylesheet leaves it out, so the one under it shows.
          const sieved = new Map<ResponsiveStyles, ResponsiveStyles>();
          const valid = (rs: ResponsiveStyles | undefined): ResponsiveStyles | undefined => {
            if (!rs || typeof rs !== 'object') return rs;
            let out = sieved.get(rs);
            if (!out) {
              out = Object.fromEntries(
                Object.entries(rs).map(([k, r]) => {
                  if (!r || typeof r !== 'object' || !Object.hasOwn(r, name)) return [k, r];
                  const value = (r as Record<string, unknown>)[name];
                  if (variableValueProblem(spec, value) === null) return [k, r];
                  const { [name]: _dropped, ...rest } = r as Record<string, unknown>;
                  return [k, rest];
                })
              ) as ResponsiveStyles;
              sieved.set(rs, out);
            }
            return out;
          };
          const shows = range
            ? rangeUnder(name, preview, {
                styles: valid(styles),
                inherited: valid(inherited),
                cascadeLayers: cascadeLayers.map((l) => ({ ...l, styles: valid(l.styles) }))
              })
            : styleUnder({
                prop: name,
                scope: scope as ResponsiveScope,
                styles: valid(styles),
                inherited: valid(inherited),
                designSizesWin,
                wideColumns
              });
          return (
            <VariableField
              key={name}
              name={name}
              spec={spec}
              value={own[name]}
              under={shows.value}
              underFrom={
                shows.from === 'all-sizes'
                  ? 'From All sizes'
                  : shows.from === 'size'
                    ? `From ${SCOPE_LABEL[(shows as { fromScope?: Size }).fromScope ?? preview]}`
                    : undefined
              }
              onSet={(v) => onSet(name, v)}
              onPreview={onPreview ? (v) => onPreview(name, v) : undefined}
            />
          );
        })
      : null;
  const variablesAlone = !!variableFields && !groupList.some((x) => x.g === 'layout');

  const size = scopeLabel(scope);
  const subject = target ? ` to ${target}` : '';
  // The reset clears the size being edited and nothing else; clearing every size is a separate, named choice.
  const others = total - here;
  const resetText =
    scope === 'base' && resetLabel && !others ? resetLabel : `Reset ${here === 1 ? 'the change' : `${here} changes`} for ${size}`;
  const ranged = CONTAINER_SCOPES.some((c) => has(marks, c, null, true));
  const resetHint =
    scope === 'base'
      ? others
        ? `Clears ${here === 1 ? 'the change' : 'the changes'} made for all sizes${subject}. Changes made for one size${ranged ? ' or container width' : ''} stay.`
        : `Clears ${here === 1 ? 'the style change' : 'every style change'}${subject || ' made here'}.`
      : `Clears only ${here === 1 ? `this ${sizeName(scope)} change` : `the ${sizeName(scope)} changes`}${subject}. All sizes and the other ${range ? 'sizes and container widths' : 'sizes'} stay as they are.`;
  // At rest, a size's reset also clears its hover, focus and pressed changes, which are counted but not listed here:
  // the hint names them, so the count matches what the author can see.
  const statesHere = state
    ? []
    : Object.entries(marks ?? {}).flatMap(([k, v]) => {
        const key = parseStyleScopeKey(k);
        return key?.scope === scope && key.state && v ? Object.keys(v).map(() => key.state!) : [];
      });
  const statesNote = statesHere.length
    ? ` Includes ${statesHere.length === 1 ? 'a' : statesHere.length} ${listJoin([...new Set(statesHere)].map((st) => STATE_LABEL[st].toLowerCase()))} change${statesHere.length === 1 ? '' : 's'}.`
    : '';
  const everyText = resetLabel ?? `Reset ${total === 1 ? '1 change' : total === 2 ? 'both changes' : `all ${total} changes`} at every size`;
  const everyHint = `Clears ${others === 1 ? 'the change' : 'the changes'} made for single sizes${ranged ? ' and container widths' : ''}${subject}.`;
  // In a state: its changes at this size, the same state at every size, and every state at once. The resting style
  // stays in each case.
  const stateResets: Array<{ text: string; hint: string; run: () => void }> = [];
  if (state && onReset) {
    const name = STATE_LABEL[state].toLowerCase();
    const everySize = stateChangeCount(marks, state);
    const withChanges = statesWithChanges(marks);
    if (here > 0)
      stateResets.push({
        text: `Reset ${here === 1 ? `the ${name} change` : `${here} ${name} changes`} for ${size}`,
        hint:
          scope === 'base'
            ? `Clears the ${name} ${here === 1 ? 'change' : 'changes'} made for all sizes${subject}.${everySize > here ? ` ${STATE_LABEL[state]} changes for one size stay.` : ''} Default stays as it is.`
            : `Clears only the ${sizeName(scope)} ${name} ${here === 1 ? 'change' : 'changes'}${subject}. Default and the other sizes stay as they are.`,
        run: () => onReset(scope, [state])
      });
    if (everySize > here)
      stateResets.push({
        text: `Reset ${name} at every size`,
        hint: `Clears every ${name} change${subject}, at every size${CONTAINER_SCOPES.some((c) => marks?.[styleScopeKey(c, state)]) ? ' and container width' : ''}. Default stays as it is.`,
        run: () => onReset(undefined, [state])
      });
    if (withChanges.some((st) => st !== state))
      stateResets.push({
        text: 'Reset all states',
        hint: `Clears every ${withChanges.map((st) => STATE_LABEL[st].toLowerCase()).join(', ')} change${subject}. Default stays as it is.`,
        run: () => onReset(undefined, withChanges)
      });
  }
  return (
    <div className="style-controls" ref={root}>
      {groupMenu.node}
      {!fixedScope && (
        <ScopePicker
          styles={marks}
          state={state}
          measured={measured}
          contained={contained}
          stateControl={
            statesOffered
              ? (describedBy) => (
                  <StatePicker
                    styles={marks}
                    state={state}
                    scope={scope}
                    part={statePart}
                    grouped={groupOffered}
                    offered={ownOffered}
                    describedBy={describedBy}
                  />
                )
              : undefined
          }
        />
      )}
      {hoverPresets && !range && <HoverPresetField at={hoverPresets} scope={scope} />}
      {groupList.map(group)}
      {variablesAlone && (
        <div className="style-group" role="group" aria-label={STYLE_GROUP_LABELS.layout} data-group="layout">
          <div className="style-group-title" aria-hidden="true">
            {STYLE_GROUP_LABELS.layout}
          </div>
          <div className="style-group-body">{variableFields}</div>
        </div>
      )}
      {provenance.node}
      {stateResets.length > 0 && (
        <div className="style-footer">
          {stateResets.map((r, i) => (
            <Fragment key={r.text}>
              <button
                type="button"
                className={i === 0 ? 'btn btn-sm' : 'link-btn style-footer-every'}
                aria-describedby={i === 0 ? resetHintId : undefined}
                onClick={() => {
                  // The button goes with its changes: focus lands on the state, never on a wider reset below.
                  focusNext('.style-state-trigger');
                  r.run();
                }}
              >
                {i === 0 ? (
                  <>
                    <RotateCcw aria-hidden="true" /> {r.text}
                  </>
                ) : (
                  r.text
                )}
              </button>
              {i === 0 && (
                <span className="style-footer-hint" id={resetHintId}>
                  {r.hint}
                </span>
              )}
            </Fragment>
          ))}
        </div>
      )}
      {!state && onReset && (here > 0 || (scope === 'base' && others > 0)) && (
        <div className="style-footer">
          {here > 0 && (
            <>
              <button
                type="button"
                className="btn btn-sm"
                aria-describedby={resetHintId}
                onClick={() => {
                  // The button goes with its changes. Focus lands on the size, never on the wider reset below.
                  focusNext('[role="radio"][aria-checked="true"]');
                  onReset(scope);
                }}
              >
                <RotateCcw aria-hidden="true" /> {resetText}
              </button>
              <span className="style-footer-hint" id={resetHintId}>
                {resetHint}
                {statesNote}
              </span>
            </>
          )}
          {/* Under All sizes, the changes made for single sizes can go too, in one step. */}
          {scope === 'base' && others > 0 && (
            <>
              <button
                type="button"
                className={here > 0 ? 'link-btn style-footer-every' : 'btn btn-sm'}
                aria-describedby={here > 0 ? undefined : resetHintId}
                onClick={() => {
                  focusNext('[role="radio"][aria-checked="true"]');
                  onReset(undefined);
                }}
              >
                {here > 0 ? (
                  everyText
                ) : (
                  <>
                    <RotateCcw aria-hidden="true" /> {everyText}
                  </>
                )}
              </button>
              {here === 0 && (
                <span className="style-footer-hint" id={resetHintId}>
                  {everyHint}
                </span>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

const tokenOptions = menuTokens;

/** The mark for a value linked to Site styles: the colour itself for a colour, the Site styles glyph otherwise. */
function Lead({ def, v, tokens }: { def: StylePropDef; v: StyleTokenRef; tokens: TokenDef[] }) {
  if (def.kind === 'color') return <ColorChip className="style-lead" color={linkedColor(tokens, v)} />;
  return <Palette className="style-lead" aria-hidden="true" />;
}

function Control({
  def,
  label,
  value: saved,
  under: below,
  underText,
  underFrom,
  defaultLabel = 'Theme default',
  measuredDefault,
  measuredFrom,
  seedFrom,
  tokens,
  properties,
  onNewProperty,
  state: styleState,
  describedBy,
  scrubSource,
  onSet,
  onPreview,
  onPoint,
  changed
}: {
  def: StylePropDef;
  label: string;
  value: StyleValue | undefined;
  under: StyleValue | undefined;
  underText: string;
  /** Where the value showing through comes from, named in the open menu. */
  underFrom?: string;
  /** What shows with no value here and nothing under it (see StyleControls' `defaultLabel`). */
  defaultLabel?: string;
  /**
   * With no value here and nothing under it, the theme's value as the page computes it (see StyleControls'
   * `measureDefaults`): shown on the control's face in place of `defaultLabel`, a colour with its swatch, and named as
   * coming from `measuredFrom` ("Theme default on Desktop") in its tooltip and over it in the open list. The face stays
   * one line: the source never joins the value there.
   */
  measuredDefault?: Measured;
  measuredFrom?: string;
  /**
   * For a side of the border: the whole Border set here and the one showing through. A side with no value of its own
   * starts its custom fields from the one here, which draws over a side value from elsewhere, else from the side's, else
   * from the one showing through.
   */
  seedFrom?: { here?: StyleValue; under?: StyleValue };
  tokens: TokenDef[];
  /** The component properties a style here may follow (see StyleControls). */
  properties?: Record<string, PropSchema>;
  /** Make a new site style property this style follows, starting at the value it shows. */
  onNewProperty?: (start: StyleValue | undefined) => void;
  /** The interactive state being edited, or null for the resting style. */
  state: StyleState | null;
  describedBy?: string;
  /** Calls a drag of the field off when it changes (what the field's value means, beyond the value). */
  scrubSource?: string;
  /** `ownStep`: a step of its own in History (a numeric field dragged and let go). */
  onSet: (v: StyleValue | null, expectedRevision?: number, opts?: { ownStep?: boolean }) => unknown;
  /** A colour picked, or a number dragged, before its save is sent (see StyleControls); null takes it off. */
  onPreview?: (v: StyleValue | null) => void;
  /** An option of the list pointed at before it is chosen, null when none is (see StyleControls). */
  onPoint?: (v: StyleValue | null) => void;
  /** False for a value the element started with (#4172): it shows in effect, untinted, as no change. */
  changed?: boolean;
}) {
  // Choosing "Custom value…" opens an editor first; nothing is written until a value is entered, and the
  // stored value (a site style, a preset) stays in place until then.
  const scope = useEditedScope();
  // A font is chosen from the project's, the theme's, the library's and system fonts (#2328).
  const project = useStore((s) => (def.kind === 'font' ? s.snapshot?.state : undefined));
  const workspace = useStore((s) => (def.kind === 'font' ? s.snapshot?.workspaceKey : undefined));
  // Where "Custom value…" was chosen: another size or state, or a value saved meanwhile, ends the draft at once, so
  // the custom field never opens (or takes focus) somewhere it was not chosen.
  const [draftingAt, setDraftingAt] = useState<string | null>(null);
  const picker = useRef<HTMLSelectElement>(null);
  const linkId = useId();
  const draftId = useId();
  const value = linkOf(def, saved);
  const under = linkOf(def, below);
  // A commit, a reset, an undo, another size or another state all end the draft.
  const valueKey = JSON.stringify(value ?? null);
  const here = `${scope}:${styleState ?? ''}:${valueKey}`;
  const drafting = draftingAt === here;
  // Gone for good once left: coming back to the same size, state and value never opens it again.
  useEffect(() => setDraftingAt((at) => (at === here ? at : null)), [here]);
  // The option of the list pointed at, shown on the canvas (see onPoint): the control going, or moving to another size,
  // state or value, takes it off.
  const pointedAt = useRef<string | null>(null);
  const onPointRef = useRef(onPoint);
  onPointRef.current = onPoint;
  useEffect(
    () => () => {
      if (pointedAt.current !== null) onPointRef.current?.(null);
      pointedAt.current = null;
    },
    [here]
  );
  /**
   * A list's options pointed at (see onPoint): a customizable select's open list is on the page, so the option the
   * pointer is on, or the keys moved to, is told as it changes; the list closing hands focus back to the select, which
   * takes it off. `sets` says what an option sets (undefined: nothing shows early). `end` takes it off once a choice is
   * saved, so the save's own pick shows before the option pointed at goes.
   */
  /** A site colour pointed at in the picker's copy list (a literal colour, as copying it saves), or null for none. */
  const pointCopy = (v: string | null) => {
    const key = v === null ? null : `copy:${v}`;
    if (key === pointedAt.current) return;
    pointedAt.current = key;
    onPointRef.current?.(v);
  };
  const pointing = (sets: (v: string) => StyleValue | undefined) => {
    const point = (v: string | null) => {
      const to = v === null ? undefined : sets(v);
      const key = to === undefined ? null : (v as string);
      if (key === pointedAt.current) return;
      pointedAt.current = key;
      onPointRef.current?.(to ?? null);
    };
    const at = (list: HTMLSelectElement, el: EventTarget) => {
      if (el instanceof HTMLOptionElement && list.matches(':open')) point(el.disabled ? null : el.value);
    };
    return {
      end: () => point(null),
      events: {
        onPointerOver: (e: PointerEvent<HTMLSelectElement>) => at(e.currentTarget, e.target),
        onPointerOut: (e: PointerEvent<HTMLSelectElement>) => {
          const to = e.relatedTarget;
          if (e.target instanceof HTMLOptionElement && !(to instanceof HTMLOptionElement && e.currentTarget.contains(to))) point(null);
        },
        onFocus: (e: FocusEvent<HTMLSelectElement>) => (e.target === e.currentTarget ? point(null) : at(e.currentTarget, e.target)),
        onBlur: (e: FocusEvent<HTMLSelectElement>) => !e.currentTarget.contains(e.relatedTarget as Node | null) && point(null)
      }
    };
  };
  const setDrafting = (on: boolean) => setDraftingAt(on ? here : null);
  // A length typed in its own field lists no site styles in a menu: its connect button chooses them.
  const tokOpts = def.fieldFirst ? [] : tokenOptions(tokens, def.tokenGroup, def.containerTokens, def.menuHides);
  const set = value !== undefined;
  // The site styles its connect button offers (#4530): those it takes as a whole, or a text style's one metric (Size).
  const metric = def.tokenMetric;
  const pickRows = useMemo(
    () =>
      def.kind === 'media'
        ? []
        : tokenRows(
            tokens,
            metric
              ? tokens.filter((t) => t.group === 'text')
              : tokenOptions(tokens, def.tokenGroup, def.containerTokens, def.menuHides).filter(
                  (t) => !linkedValueError(tokens, def.id, { token: t.id })
                ),
            metric
          ),
    [tokens, def, metric]
  );
  const refIndex = useMemo(() => tokenVarIndex(tokens), [tokens]);
  const refInfo = useMemo(() => (ref: TokenRefRange) => chipInfo(tokens, ref), [tokens]);
  // A number, a length or a Position side dragged sideways (#5204): what its field shows while it is dragged and while
  // its save is on the way. Another size, state or value (the save landing) shows what is saved again.
  const [scrubbed, setScrubbed] = useState<string | null>(null);
  useEffect(() => setScrubbed(null), [here]);
  const scrubs = def.kind === 'number' ? 'number' : isInsetSide(def.id) ? 'inset' : def.kind === 'length' ? 'length' : null;
  const scrubValueOf = (text: string): StyleValue => (scrubs === 'number' ? Number(text) : text);
  // Where the drag's preview shows: taken off there, though the control has since moved to a state that shows none.
  const scrubShownBy = useRef<((v: StyleValue | null) => void) | undefined>(undefined);
  // Each drag's number: a save answered late never takes a newer drag's value off the field.
  const scrubTurn = useRef(0);
  const scrub = useScrub({
    // What a drag starts from: the value here, or, with none, the one showing through.
    source: `${set ? here : `${here}:${JSON.stringify(under ?? null)}`}:${scrubSource ?? ''}`,
    read: (text) => {
      // Only from what is saved: text refused and kept, or a drag's save still on its way, is not dragged on from.
      if (!scrubs || scrubbed !== null || text.trim() !== (set ? String(value) : '')) return null;
      const own = set ? value : undefined;
      if (scrubs === 'number') return numberScrub(def, own, under);
      return lengthScrub(def, own, scrubs === 'inset' ? (under ?? 'auto') : under, { autoAtZero: scrubs === 'inset' });
    },
    onMove: (text) => {
      if (scrubShownBy.current === undefined) scrubTurn.current++;
      setScrubbed(text);
      scrubShownBy.current ??= onPreview;
      scrubShownBy.current?.(scrubValueOf(text));
    },
    onEnd: (text) => {
      const shownBy = scrubShownBy.current;
      scrubShownBy.current = undefined;
      if (text === null) {
        setScrubbed(null);
        shownBy?.(null);
        return;
      }
      setScrubbed(text);
      // One save, as a step of its own: Undo takes the whole drag back, and nothing typed before it.
      const result = onSet(scrubValueOf(text), undefined, { ownStep: true });
      // Once it is answered the field shows what is saved: the drag's value, or, refused, what was there. A save hands
      // the preview over to itself; a refused one takes it off.
      const turn = ++scrubTurn.current;
      const done = () => requestAnimationFrame(() => scrubTurn.current === turn && setScrubbed((at) => (at === text ? null : at)));
      // Taken off only while no newer drag shows its own in the same place.
      const off = () => {
        done();
        if (scrubTurn.current === turn) shownBy?.(null);
      };
      void Promise.resolve(result).then((r) => (r === null || r === false ? off() : done()), off);
    }
  });
  const scrubShown = scrubbed ?? (set ? String(value) : '');
  // The picker open now: where from, the style it starts at, what a choice does, and where focus goes back to.
  const [picking, setPicking] = useState<{
    anchor: HTMLElement;
    current?: string;
    /** The styles it lists, when not the ones the value takes as a whole: those a chip in its text can be swapped for. */
    rows?: TokenRow[];
    pick: (row: TokenRow) => void;
    back: () => void;
    /** Gone without a choice and without coming back (`press`: where a press closing it landed): a draft left for it is saved. */
    away?: (press?: EventTarget | null) => void;
  } | null>(null);
  // Another size, state or value closes it: a choice never lands somewhere it was not opened for.
  useEffect(() => setPicking(null), [scope, styleState, def.id]);
  const connect = useRef<HTMLButtonElement>(null);
  const chip = useRef<HTMLButtonElement>(null);
  // The custom value's field, which a style can be put into at its caret, and whether it had focus just before the
  // connect button: then a choice goes into its text, else it links the whole value.
  const expr = useRef<TokenExprHandle | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  // A press on this field's own Cancel, closing a picker, takes the draft away rather than saving it.
  const discards = (press?: EventTarget | null) => press instanceof Node && !!cancelRef.current?.contains(press);
  const armed = useRef(false);
  // A chip in the text is swapped for a style of its own kind (a text style by the same metric), whatever the value
  // takes as a whole: Size reading a spacing size inside calc() swaps it for another spacing size.
  const openChip = (el: HTMLElement, ref: TokenRefRange, replace: (text: string) => void, settle: (press?: EventTarget | null) => void) =>
    setPicking({
      anchor: el,
      current: ref.id,
      rows: tokenRows(tokens, menuTokens(tokens, ref.group as TokenDef['group'], def.containerTokens), ref.metric),
      pick: (row) => replace(tokenRefText(row.id, ref.metric)),
      back: () => expr.current?.focus(),
      away: (press) => !discards(press) && settle(press)
    });
  // The style the value follows as a whole now: a link, or a text style's metric by its variable alone.
  const wholeRef = isToken(value) ? value.token : typeof value === 'string' && metric ? findTokenRefs(value, refIndex)[0]?.id : undefined;
  // Linking the whole value: a text style's metric by its variable; else the link, a colour keeping the strength the
  // link in effect paints at.
  const linkWhole = (id: string) => {
    if (metric) return onSet(tokenRefText(id, metric));
    const was = set ? value : under;
    return onSet(def.kind === 'color' && isToken(was) && partStrength(was) ? { token: id, alpha: was.alpha } : { token: id });
  };
  const openWhole = (from: HTMLElement) =>
    setPicking({
      anchor: from,
      current: wholeRef,
      pick: (row) => {
        linkWhole(row.id);
        // Focus goes to the chip the link shows as, once it is drawn.
        requestAnimationFrame(() => (chip.current ?? connect.current)?.focus());
      },
      back: () => from.focus()
    });
  const connectButton = (shown = true) =>
    shown &&
    pickRows.length > 0 && (
      <Tooltip label="Use a site style">
        <button
          ref={connect}
          type="button"
          className="style-connect"
          aria-label={`${label}: use a site style`}
          aria-haspopup="dialog"
          aria-expanded={!!picking && picking.anchor === connect.current}
          // Where focus was just before: in the custom value's field, a choice goes into its text at the caret.
          // The caret is taken now, before leaving the field (which saves it) can move it.
          onPointerDown={() => {
            armed.current = !!expr.current?.owns(document.activeElement);
            expr.current?.capture(armed.current);
          }}
          onFocus={(e) => {
            if (armed.current) return;
            armed.current = !!expr.current?.owns(e.relatedTarget);
            expr.current?.capture(armed.current);
          }}
          onClick={(e) => {
            if (picking) return setPicking(null);
            const btn = e.currentTarget;
            const field = armed.current ? expr.current : null;
            armed.current = false;
            // Straight from the text, with the caret inside its math (or between an offset's values), the style goes in
            // at the caret; otherwise it is the whole value.
            const pad = field ? insertsAt(def.id, field.text(), field.caret()) : null;
            if (!pad) {
              expr.current?.capture(false);
              return openWhole(btn);
            }
            // The field as it is when the choice lands: the typed one may have handed over to the chip field meanwhile.
            setPicking({
              anchor: btn,
              pick: (row) => expr.current?.insert(pad[0] + tokenRefText(row.id, metric) + pad[1]),
              back: () => expr.current?.focus(),
              away: (press) => !discards(press) && expr.current?.settle(press)
            });
          }}
        >
          <Link2 size={14} aria-hidden="true" />
        </button>
      </Tooltip>
    );
  const pickerShown = () =>
    picking && (
      <TokenPicker
        anchor={picking.anchor}
        label={label}
        rows={picking.rows ?? pickRows}
        current={picking.current}
        paint={(id) => linkedColor(tokens, { token: id })}
        onPick={(row) => {
          setPicking(null);
          picking.pick(row);
        }}
        onClose={(back, press) => {
          setPicking(null);
          if (back) picking.back();
          else picking.away?.(press);
        }}
      />
    );
  const state = !set ? ' is-inherited' : changed === false ? ' is-start' : ' is-set';
  // A colour showing through at a strength is named alone: its Strength field, right under it, says how strong.
  const underTok = def.kind === 'color' && !set && isToken(under) && partStrength(under) ? under : undefined;
  // With nothing under it, a property that names what CSS starts it at says so (Back face: Visible).
  // A value measured on the page is what is in effect, so it is named before what CSS would start the property at.
  const measuredHere = !set && !underText && !underTok ? measuredDefault : undefined;
  // A border showing through reads as its width and line, its colour drawn beside them and named for screen readers
  // (#6836): its CSS is the custom value's own field.
  const borderShown = def.kind === 'border' && !set && typeof under === 'string' ? parseBorder(under) : null;
  const borderSite = borderShown && siteColorVar(borderShown.color);
  const borderToken = borderSite ? tokens.find((t) => tokenVar(t.id) === borderSite) : undefined;
  const borderSwatch = !borderShown
    ? undefined
    : borderToken
      ? linkedColor(tokens, { token: borderToken.id })
      : borderSite || borderShown.color.toLowerCase() === 'currentcolor'
        ? undefined
        : borderShown.color;
  const borderColorWords = !borderShown
    ? undefined
    : borderToken
      ? `${borderToken.label} color`
      : borderShown.color.toLowerCase() === 'currentcolor'
        ? 'text color'
        : `color ${borderShown.color}`;
  const ghostText = borderShown
    ? `${borderShown.width} ${borderShown.line}`
    : underTok
      ? tokenText(def, tokens, underTok.token)
      : underText ||
        measuredHere?.text ||
        (def.kind === 'enum' && def.options?.find((o) => o.value === def.placeholder)?.label) ||
        defaultLabel;
  const ghostFrom = underFrom ?? (measuredHere ? measuredFrom : undefined);
  // The "not changed here" choice, grouped under its source so it never reads as picking that value.
  const ghost = ghostFrom ? (
    <optgroup label={ghostFrom}>
      <option value="">{ghostText}</option>
    </optgroup>
  ) : (
    <option value="">{ghostText}</option>
  );
  if (def.id === 'hidden') {
    // Whether it shows is always known, so the two answers are offered as they are, with the one in effect chosen:
    // never a "not set here" choice that reads as a third. Visible takes this rule's own choice away unless something
    // underneath hides it, so nothing that changes nothing is saved; the row's reset does the same.
    const hiddenNow = set ? value === true : under === true;
    return (
      <span className={`style-pointer${state}`}>
        <Segmented<'visible' | 'hidden'>
          full
          label={label}
          describedBy={describedBy}
          value={hiddenNow ? 'hidden' : 'visible'}
          onChange={(v) => {
            if ((v === 'hidden') === hiddenNow) return;
            onSet(v === 'hidden' ? true : under === true ? false : null);
          }}
          options={[
            { value: 'visible', label: 'Visible' },
            { value: 'hidden', label: 'Hidden' }
          ]}
        />
      </span>
    );
  }
  if (def.kind === 'boolean') {
    const yes = 'Yes';
    const no = 'No';
    return (
      <select
        className={`select sm grow style-select${state}`}
        value={set ? String(value) : ''}
        onChange={(e) => onSet(e.target.value === '' ? null : e.target.value === 'true')}
        aria-label={label}
        aria-describedby={describedBy}
      >
        {ghost}
        <option value="true">{yes}</option>
        <option value="false">{no}</option>
      </select>
    );
  }
  if (def.id === 'pointerEvents') {
    // Two choices, both always in view; unset chooses neither, and the row's reset takes a choice away. What shows
    // through (None at rest, seen from Hover) is said under them, since neither is chosen.
    // The row's source line under it says where that comes from.
    const showing = !set && under !== undefined ? `Shows ${ghostText}` : '';
    return (
      <span className={`style-pointer${state}`}>
        <Segmented<string>
          full
          label={label}
          describedBy={[describedBy, showing ? `${linkId}-shows` : ''].filter(Boolean).join(' ') || undefined}
          value={set ? String(value) : null}
          onChange={(v) => onSet(v)}
          options={[
            { value: 'auto', label: 'Auto', title: 'Auto: takes clicks, taps and hovers as usual' },
            { value: 'none', label: 'None', title: 'None: lets them through to whatever is behind' }
          ]}
        />
        {showing && (
          <span className="style-pointer-shows" id={`${linkId}-shows`}>
            {showing}
          </span>
        )}
      </span>
    );
  }
  if (def.id === 'cursor')
    return (
      <CursorPicker
        label={label}
        value={set ? String(value) : undefined}
        ghost={ghostText}
        ghostFrom={underFrom}
        state={state}
        describedBy={describedBy}
        onSet={onSet}
      />
    );
  if (def.kind === 'ratio')
    return (
      // Each size and state keeps its own Custom choice and typed fields.
      <RatioControl
        key={`${scope}:${styleState ?? ''}`}
        label={label}
        value={value}
        under={under}
        options={def.options!}
        ghost={ghost}
        stateClass={state}
        describedBy={describedBy}
        onSet={onSet}
      />
    );
  if (def.id === 'objectFit')
    return (
      <FitControl
        label={label}
        value={set ? String(value) : null}
        options={def.options!}
        underText={underText}
        describedBy={describedBy}
        onSet={onSet}
      />
    );
  if (def.kind === 'enum' || def.kind === 'focus') {
    // Its presets, pointed at, show before one is chosen.
    const presets = pointing((v) => (def.options!.some((o) => o.value === v) ? v : undefined));
    return (
      <Tooltip state={measuredHere ? measuredFrom : undefined}>
        <select
          className={`select sm grow style-select style-pick${state}`}
          value={set ? String(value) : ''}
          onChange={(e) => {
            onSet(e.target.value === '' ? null : e.target.value);
            presets.end();
          }}
          {...presets.events}
          aria-label={label}
          aria-describedby={describedBy}
        >
          {ghost}
          {set && !def.options!.some((o) => o.value === String(value)) && (
            <option value={String(value)}>{def.kind === 'focus' ? focusWords(String(value)) : String(value)}</option>
          )}
          {def.options!.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </Tooltip>
    );
  }
  if (def.kind === 'number') {
    const range = def.min !== undefined && def.max !== undefined ? ` (${def.min} to ${def.max}${unitText(def)})` : '';
    // A set value keeps its unit beside it, so -2 reads as -2°. The unit is drawn after an invisible copy of the
    // number in the field's own type, so it sits right after the digits; it steps aside while typing.
    const shownSet = set || scrubbed !== null;
    const unit = shownSet ? unitText(def) : '';
    // Unset, the field's end says what it takes: its unit ("ms"), or for a bare number its range ("0–1").
    const takes =
      shownSet || underText || measuredHere
        ? ''
        : unitText(def).trim() ||
          (def.min !== undefined && def.max !== undefined ? (def.min < 0 ? `${def.min} to ${def.max}` : `${def.min}–${def.max}`) : '');
    return (
      <span
        className={`style-field${unit ? ' has-unit' : ''}${takes ? ' has-takes' : ''}`}
        style={takes ? ({ '--takes': `${takes.length}ch` } as CSSProperties) : undefined}
        {...scrub}
      >
        <DraftInput
          className={`input sm grow style-input${scrubbed !== null ? ' is-set' : state}`}
          value={scrubShown}
          placeholder={underText || measuredHere?.text || defaultLabel}
          ariaLabel={`${label}${range}`}
          aria-describedby={describedBy}
          onCommit={(t) => {
            // What the field shows ("-2°", "1.05×") reads back as the number it is.
            const n = readStyleNumber(def, t.trim().replace(/\s*[°×]$/, ''));
            if (t.trim() === '') onSet(null);
            else if (n !== null) onSet(n);
            else return false;
          }}
        />
        {takes && (
          <span className="style-takes" aria-hidden="true">
            {takes}
          </span>
        )}
        {unit && (
          <span className={`style-unit${scrubbed !== null ? ' is-set' : state}`} aria-hidden="true">
            <span className="style-unit-digits">{scrubShown}</span>
            {unit}
          </span>
        )}
      </span>
    );
  }
  if (def.kind === 'css') {
    return (
      <DraftInput
        className={`textarea style-input mono${state}`}
        multiline
        rows={3}
        value={set ? String(value) : ''}
        placeholder={underText || (def.placeholder ? `For example: ${def.placeholder}` : defaultLabel)}
        ariaLabel={label}
        aria-describedby={describedBy}
        onCommit={(t) => onSet(t.trim() ? t.trim() : null)}
      />
    );
  }
  if (isInsetSide(def.id))
    return (
      <InsetField
        // Each size and state has its own field: text refused in one never shows, or saves, in another.
        key={`${scope}:${styleState ?? ''}`}
        def={def}
        className={`input sm style-input${scrubbed !== null ? ' is-set' : state}`}
        value={scrubShown}
        under={under}
        scrub={scrub}
        placeholder={underText || 'Auto'}
        onSet={onSet}
        ariaLabel={label}
        describedBy={describedBy}
      />
    );
  // Token-capable values: a Site styles picker, plus a custom value on its own line when chosen.
  const linked = isToken(value);
  // A component property it follows, or may: only one whose every choice the style takes.
  const bound = isStylePropRef(value) ? value : undefined;
  const followable = Object.entries(properties ?? {}).filter(
    ([name, schema]) => schema.type === 'token' && !stylePropBindingError(def.id, name, schema)
  );
  // A new property takes the place of the site style set here, which it carries over, so no placement changes: one
  // showing through from another size or the design may differ at sizes the canvas is not previewing.
  const shown = set ? value : under;
  const groups = def.tokenGroup === undefined ? [] : Array.isArray(def.tokenGroup) ? def.tokenGroup : [def.tokenGroup];
  const creatable =
    !!onNewProperty &&
    !isStylePropRef(shown) &&
    groups.some((g) => !stylePropBindingError(def.id, 'new', { type: 'token', tokenGroup: g }));
  const carried = creatable && set ? carriedStyleToken(def.id, value) : null;
  // A length with nothing to choose from is its value field: a menu would only be a step on the way to it. A link set
  // here keeps the menu, which names it. A value measured on the page names where it comes from in its tooltip, as a
  // menu's does.
  if (def.kind === 'length' && !def.options?.length && !tokOpts.length && !followable.length && !creatable && !linked && !bound)
    return (
      <Tooltip state={measuredHere ? measuredFrom : undefined}>
        <div className="style-typed" {...scrub}>
          <TokenValueInput
            // Each size and state has its own field: text refused in one never shows, or saves, in another.
            key={`${scope}:${styleState ?? ''}`}
            def={def}
            className={`input sm style-input${scrubbed !== null ? ' is-set' : state}`}
            value={scrubShown}
            placeholder={underText || measuredHere?.text || defaultLabel}
            clearable
            onSet={onSet}
            ariaLabel={label}
            describedBy={describedBy}
            index={refIndex}
            info={refInfo}
            words={(t) => refWords(t, tokens, refIndex)}
            exprRef={expr}
            onChip={openChip}
          />
          {connectButton()}
          {pickerShown()}
        </div>
      </Tooltip>
    );
  const literal = set && !linked && !bound && !def.options?.some((o) => o.value === String(value));
  const selectValue =
    drafting || literal ? 'custom' : !set ? '' : linked ? `token:${value.token}` : bound ? `prop:${bound.$prop}` : String(value);
  const custom = selectValue === 'custom';
  // A link set here shows as a chip, unless a custom value is being drafted over it.
  const chipped = linked && !custom;
  const chipNamed = chipped ? chipInfo(tokens, { id: value.token, group: def.kind === 'color' ? 'color' : '' }) : undefined;
  const chipTip = chipNamed && (chipNamed.detail ? `${chipNamed.label}, ${chipNamed.detail}` : chipNamed.label);
  // A property followed shows, to a custom value and a colour picker, the site style it starts at.
  const followed = (v: StyleValue | undefined): StyleValue | undefined => {
    if (!isStylePropRef(v)) return v;
    const schema = properties && Object.hasOwn(properties, v.$prop) ? properties[v.$prop] : undefined;
    return schema?.type === 'token' ? { token: schema.default.token } : undefined;
  };
  const current = followed(set ? value : under);
  // A property followed has no one site style to lead with or paint see-through: each placement chooses.
  const leadValue = custom || isStylePropRef(set ? value : under) ? undefined : current;
  const lead = isToken(leadValue) ? leadValue : undefined;
  const linkedName = lead ? `${describeStyleValue(def, lead, tokens)}, from Site styles` : undefined;
  // What a custom value starts from: the value in effect, written out, a linked style followed to its end (a colour
  // at the strength the link paints it).
  const currentEnd = isToken(current) ? (def.kind === 'color' ? linkedColor(tokens, current) : resolved(tokens, current.token)) : current;
  const currentText = currentEnd === undefined || typeof currentEnd === 'object' ? undefined : String(currentEnd);
  const writtenOut = (v: StyleValue | undefined): string | undefined => {
    const from = followed(v);
    const end = isToken(from) ? resolved(tokens, from.token) : from;
    return end === undefined || typeof end === 'object' ? undefined : String(end);
  };
  // While a custom value is drafted over a stored or inherited one, that one still applies until the draft commits.
  const keeps = set ? describeStyleValue(def, value, tokens, properties) : underText;
  const cancelDraft = () => {
    setDrafting(false);
    requestAnimationFrame(() => picker.current?.focus());
  };
  // What the colour picker starts from: the colour in effect, a linked style followed to its end.
  const colorText = isToken(current) ? linkedColor(tokens, current) : current === undefined ? '' : String(current);
  // A linked colour can be painted see-through: its strength, set here or showing through, and a field to change it.
  const strength = def.kind === 'color' && lead ? lead : undefined;
  // A strength chosen here: a partial one, or full strength over a partial one showing through from elsewhere.
  const strengthHere = linked && (partStrength(value) || (isToken(under) && partStrength(under)));
  const setStrength = (t: string) => {
    const text = t.trim().replace(/\s*%$/, '');
    if (text && !/^(\d+(\.\d+)?|\.\d+)$/.test(text)) return false;
    if (Number(text) > 100) return false;
    // In tenths of a percent, as the field shows it.
    const n = text ? Math.round(Number(text) * 10) / 10 : 100;
    // Empty or 100 is full strength: the plain link. A strength set here goes back to it; one showing through from
    // elsewhere is made full strength here, as any other strength typed here is.
    if (n === 100) {
      if (linked && partStrength(value)) onSet({ token: value.token });
      else if (!set && strength && partStrength(strength)) onSet({ token: strength.token });
      return;
    }
    onSet({ token: strength!.token, alpha: Math.round(n * 10) / 1000 });
  };
  /**
   * What an option of the list sets: a preset, or a site style (another site color keeps the strength the link in effect
   * paints at). Undefined for the rest (not changed here, a property, a custom value), which show nothing early.
   */
  const listed = (v: string): StyleValue | undefined =>
    v.startsWith('token:')
      ? isToken(current) && partStrength(current) && def.kind === 'color' && !bound
        ? { token: v.slice(6), alpha: current.alpha }
        : { token: v.slice(6) }
      : v && v !== 'custom' && v !== 'newprop' && !v.startsWith('prop:') && def.options?.some((o) => o.value === v)
        ? v
        : undefined;
  const options = pointing(listed);
  // The field that takes the custom value as it is written.
  const customField = (save: (v: StyleValue | null) => unknown, autoFocus: boolean) =>
    def.kind === 'length' || def.kind === 'border' || def.kind === 'shadow' ? (
      // A length's custom value can read site styles inside it (`calc( [Medium] + 1rem)`), drawn as chips (#4530).
      <TokenValueInput
        key={`${scope}:${styleState ?? ''}`}
        def={def}
        className={`input sm grow style-input${scrubbed !== null ? ' is-set' : literal ? (changed === false ? ' is-start' : ' is-set') : ''}`}
        value={scrubbed ?? (literal ? String(value) : '')}
        placeholder={currentText ?? (def.placeholder ? `For example ${def.placeholder}` : undefined)}
        autoFocus={autoFocus}
        onSet={save}
        ariaLabel={def.kind === 'border' || def.kind === 'shadow' ? `${label} CSS value` : `${label} value`}
        describedBy={[describedBy, literal ? undefined : draftId].filter(Boolean).join(' ') || undefined}
        index={refIndex}
        info={refInfo}
        words={(t) => refWords(t, tokens, refIndex)}
        exprRef={expr}
        onChip={openChip}
      />
    ) : (
      <CustomValueInput
        // Each size and state has its own field: text refused in one never shows, or saves, in another.
        key={`${scope}:${styleState ?? ''}`}
        def={def}
        className={`input sm grow style-input${def.kind === 'color' ? ' mono' : ''}${literal ? (changed === false ? ' is-start' : ' is-set') : ''}`}
        value={literal ? String(value) : ''}
        placeholder={currentText ?? (def.kind === 'color' ? '#1c2742' : def.placeholder ? `For example ${def.placeholder}` : undefined)}
        autoFocus={autoFocus}
        onSet={save}
        ariaLabel={project ? `${label} stack` : `${label} value`}
        describedBy={[describedBy, literal ? undefined : draftId].filter(Boolean).join(' ') || undefined}
      />
    );
  // A colour the theme gives, measured on the page, reads as a colour does: its swatch, then its hex.
  const measuredSwatch = !chipped && !lead && def.kind === 'color' ? measuredHere?.color : undefined;
  return (
    <>
      <Tooltip state={chipped ? undefined : (linkedName ?? (measuredHere ? measuredFrom : undefined))}>
        <span className={`style-field${chipped ? ' is-linked' : lead || measuredSwatch || borderSwatch ? ' has-lead' : ''}`}>
          {chipped ? (
            // A link set here, as a chip of its style (#4530): a press chooses another, Backspace removes it.
            <Tooltip state={chipTip}>
              <button
                ref={chip}
                type="button"
                className={`style-token-chip${state}`}
                aria-haspopup="dialog"
                aria-expanded={!!picking && picking.anchor === chip.current}
                aria-describedby={describedBy}
                aria-keyshortcuts="Backspace"
                onClick={(e) => (picking ? setPicking(null) : openWhole(e.currentTarget))}
                onKeyDown={(e) => {
                  if ((e.key !== 'Backspace' && e.key !== 'Delete') || e.repeat) return;
                  e.preventDefault();
                  e.stopPropagation();
                  onSet(null);
                  requestAnimationFrame(() => (picker.current ?? connect.current)?.focus());
                }}
              >
                {def.kind === 'color' ? (
                  <ColorChip className="style-token-chip-swatch" color={linkedColor(tokens, value)} />
                ) : (
                  <Palette className="style-token-chip-glyph" aria-hidden="true" />
                )}
                <span className="ellipsis">{describeStyleValue(def, value, tokens)}</span>
              </button>
            </Tooltip>
          ) : lead ? (
            <Lead def={def} v={lead} tokens={tokens} />
          ) : (
            (measuredSwatch ?? borderSwatch) && <ColorChip className="style-lead" color={(measuredSwatch ?? borderSwatch)!} />
          )}
          {borderColorWords && (
            <span id={`${linkId}-color`} className="sr-only">
              {borderColorWords}
            </span>
          )}
          {lead && !chipped && (
            <span id={linkId} className="sr-only">
              {linkedName}
            </span>
          )}
          <select
            ref={picker}
            className={`select sm grow style-select style-pick${drafting && !literal ? ' is-drafting' : state}${chipped ? ' style-select-more' : ''}`}
            value={selectValue}
            aria-label={label}
            aria-describedby={
              [describedBy, lead && !chipped ? linkId : undefined, borderColorWords ? `${linkId}-color` : undefined]
                .filter(Boolean)
                .join(' ') || undefined
            }
            onKeyDown={(e) => {
              // Beside a link's chip, Backspace removes the link here too, as on the chip.
              if (chipped && (e.key === 'Backspace' || e.key === 'Delete') && !e.repeat) {
                e.preventDefault();
                onSet(null);
                return;
              }
              // An open list's Escape is its own: it closes the list.
              if (e.key === 'Escape' && drafting && !literal && !e.currentTarget.matches(':open')) {
                e.preventDefault();
                setDrafting(false);
              }
            }}
            onChange={(e) => {
              const v = e.target.value;
              setDrafting(false);
              if (v === '') onSet(null);
              else if (v === 'custom') setDrafting(true);
              else if (v.startsWith('token:')) onSet(listed(v)!);
              else if (v.startsWith('prop:')) onSet({ $prop: v.slice(5) });
              else if (v === 'newprop') {
                if (carried) onNewProperty?.(value);
              } else onSet(v);
              // The choice shows as its own pick now (its save's), so the option pointed at comes off with nothing between.
              options.end();
            }}
            {...options.events}
          >
            {ghost}
            {def.options?.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
            {tokOpts.length > 0 && (
              <optgroup label="Site styles">
                {tokOpts.map((t) => (
                  <option key={t.id} value={`token:${t.id}`}>
                    {tokenText(def, tokens, t.id)}
                  </option>
                ))}
              </optgroup>
            )}
            {linked && !tokOpts.some((t) => t.id === value.token) && (
              <option value={`token:${value.token}`}>{describeStyleValue(def, value, tokens)}</option>
            )}
            {(followable.length > 0 || creatable) && (
              <optgroup label="Component properties">
                {followable.map(([name, schema]) => (
                  <option key={name} value={`prop:${name}`}>
                    {`${schema.label || name} (property)`}
                  </option>
                ))}
                {creatable && (
                  <option value="newprop" disabled={!carried}>
                    {carried ? 'Each placement chooses…' : 'Each placement chooses… (set a full-strength site style here first)'}
                  </option>
                )}
              </optgroup>
            )}
            {bound && !followable.some(([name]) => name === bound.$prop) && (
              <option value={`prop:${bound.$prop}`}>{describeStyleValue(def, bound, tokens, properties)}</option>
            )}
            {def.kind !== 'textStyle' && <option value="custom">{literal ? 'Custom' : project ? 'Another font…' : 'Custom value…'}</option>}
          </select>
        </span>
      </Tooltip>
      {connectButton(!chipped)}
      {pickerShown()}
      {strength && (
        <span className="style-strength">
          <span className="style-strength-label" aria-hidden="true">
            Strength
          </span>
          <span className="focus-number">
            <DraftInput
              className={`input sm style-input${strengthHere ? (changed === false ? ' is-start' : ' is-set') : ' is-inherited'}`}
              value={strengthHere ? strengthText(value).slice(0, -1) : ''}
              placeholder={strengthText(strength).slice(0, -1)}
              ariaLabel={`${label} strength, 0 to 100%`}
              aria-describedby={describedBy}
              onCommit={setStrength}
            />
            <span className="focus-unit" aria-hidden="true">
              %
            </span>
          </span>
        </span>
      )}
      {custom && (
        <div
          // A border's parts take the row's whole width under its name (#6836).
          className={`style-custom${def.kind === 'border' ? ' is-wide' : ''}`}
          // A literal length set here is dragged sideways, as its own field is (#5204).
          {...(def.kind === 'length' && literal ? scrub : {})}
          onKeyDown={(e) => {
            // Keys pressed in a dialog opened from here (the font library) reach this through React, not the page.
            if (e.key !== 'Escape' || literal || e.nativeEvent.isComposing || !e.currentTarget.contains(e.target as Node)) return;
            // Taken here, so the editor never also reads it (as leaving the selection, from a button in the draft).
            e.preventDefault();
            e.stopPropagation();
            // Held down, it discards the draft once.
            if (!e.repeat) cancelDraft();
          }}
        >
          {project && (
            <FontSelect
              // A new choice starts unchosen, so the font showing through can be chosen here too.
              key={`${workspace ?? ''}:${scope}:${styleState ?? ''}`}
              state={project}
              stack={literal ? String(value) : ''}
              label={`${label}: choose a font`}
              importable="this element"
              autoFocus={!literal}
              describedBy={[describedBy, literal ? undefined : draftId].filter(Boolean).join(' ') || undefined}
              onChoose={onSet}
            />
          )}
          {def.kind === 'color' && (
            <ColorPick
              // Its own key: the value field beside it is keyed by scope and state too, and two siblings sharing one leave
              // copies of the swatch behind on every render.
              key={`pick:${scope}:${styleState ?? ''}`}
              className="md"
              value={literal ? String(value) : colorText}
              onPick={onSet}
              onPreview={onPreview}
              onPresetPoint={onPoint ? pointCopy : undefined}
              presets={tokOpts
                .filter((t) => t.group === 'color')
                .map((t) => ({ id: t.id, label: t.label, value: linkedColor(tokens, { token: t.id }), ref: `var(${tokenVar(t.id)})` }))}
              propId={def.id}
              label={label}
              // A background can be a gradient, built in the picker's Gradient mode (#4520), whose stops may follow site colours.
              gradients={def.id === 'background'}
              paint={(css) => overlayPaint(css, tokens)}
            />
          )}
          {def.kind === 'border' || def.kind === 'shadow' ? (
            <StyleParts
              // Each size and state has its own fields, as the CSS field below them does.
              key={`${scope}:${styleState ?? ''}`}
              kind={def.kind}
              label={label}
              value={literal ? String(value) : ''}
              seed={(set ? undefined : writtenOut(seedFrom?.here)) ?? currentText ?? writtenOut(seedFrom?.under)}
              colors={tokens.filter((t) => t.group === 'color')}
              paint={(id) => linkedColor(tokens, { token: id })}
              autoFocus={!literal}
              describedBy={[describedBy, literal ? undefined : draftId].filter(Boolean).join(' ') || undefined}
              onSet={onSet}
              onPreview={onPreview}
            >
              {(save) => (
                <div className="style-piece-css">
                  <span className="style-piece-name" aria-hidden="true">
                    CSS
                  </span>
                  {customField(save, false)}
                </div>
              )}
            </StyleParts>
          ) : (
            customField(onSet, !literal && !project)
          )}
          {literal && def.kind === 'color' && opacityWords(String(value)) && (
            <p className="style-custom-hint">{opacityWords(String(value))}</p>
          )}
          {!literal && (
            <p className="style-custom-hint">
              <span id={draftId}>
                {keeps && (
                  <span className="style-custom-keeps">
                    Using {keeps} until a custom {def.kind === 'color' ? 'color' : 'value'} replaces it
                    {scope === 'base' ? '' : ` for ${scopeLabel(scope)}`}
                    {styleState ? ` ${STATE_WORDS[styleState]}` : ''}.
                  </span>
                )}{' '}
                {def.kind === 'color'
                  ? 'Pick or type a color'
                  : project
                    ? 'Choose a font, or type a font stack and press Enter or leave the field'
                    : def.kind === 'border' || def.kind === 'shadow'
                      ? 'Change a field, or type the CSS'
                      : 'Type a value'}
                {project ? '. Esc discards it.' : ', then press Enter or leave the field. Esc discards it.'}
              </span>{' '}
              {/* For the pointer, pressed without taking focus from the field, so it never commits what was typed. The
                  keyboard has Esc, and Tab leaves the field, which applies it, as every field here does. */}
              <button
                type="button"
                className="style-scope-link"
                tabIndex={-1}
                ref={cancelRef}
                onMouseDown={(e) => e.preventDefault()}
                onClick={cancelDraft}
              >
                Cancel
              </button>
            </p>
          )}
        </div>
      )}
    </>
  );
}

/** One side of the Position box: typed and checked as any length, and stepped with the arrow keys. */
function InsetField({
  under,
  scrub,
  ...field
}: Omit<Parameters<typeof CheckedValueInput>[0], 'handle' | 'clearable' | 'autoFocus'> & {
  under: StyleValue | undefined;
  /** Its field dragged sideways (#5204). */
  scrub?: ReturnType<typeof useScrub>;
}) {
  const handle = useRef<DraftHandle | null>(null);
  // The steps sent from here and not yet shown saved: a held key steps on from the last, never from an earlier step's
  // save arriving and showing in the field meanwhile. Any other value arriving (a step refused, a change made
  // elsewhere) is where the next step starts.
  const stepped = useRef<string[]>([]);
  const seen = useRef(field.value);
  if (seen.current !== field.value) {
    seen.current = field.value;
    const at = stepped.current.indexOf(String(field.value));
    stepped.current = at < 0 ? [] : stepped.current.slice(at + 1);
  }
  const forget = () => {
    stepped.current = [];
  };
  return (
    <div
      className="style-typed"
      {...scrub}
      onInput={forget}
      onBlur={forget}
      onKeyDownCapture={(e) => {
        const input = e.target;
        // Escape, Enter and shortcuts (Undo) change what the field holds some other way.
        if (e.key === 'Escape' || e.key === 'Enter' || e.metaKey || e.ctrlKey) return forget();
        if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.altKey || e.nativeEvent.isComposing) return;
        if (!(input instanceof HTMLInputElement) || input.readOnly) return;
        const next = stepOffset(stepped.current.at(-1) ?? input.value, under, (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1));
        // Math is left for typing, with the arrows moving the caret as usual.
        if (next === null) return;
        e.preventDefault();
        stepped.current.push(next);
        handle.current?.commit(next, { inPlace: true, always: true });
      }}
    >
      <CheckedValueInput {...field} clearable handle={handle} />
    </div>
  );
}

/** A custom value's field: each kind is checked before it is sent: a colour by ColorTextInput, anything else by CheckedValueInput. */
function CustomValueInput({
  def,
  className,
  value,
  placeholder,
  autoFocus,
  onSet,
  ariaLabel,
  describedBy
}: {
  def: StylePropDef;
  className: string;
  value: string;
  placeholder?: string;
  autoFocus: boolean;
  onSet: (v: StyleValue | null) => void;
  ariaLabel: string;
  describedBy?: string;
}) {
  if (def.kind === 'color')
    return (
      <ColorTextInput
        propId={def.id}
        className={className}
        errorClassName="style-custom-error"
        value={value}
        placeholder={placeholder}
        autoFocus={autoFocus}
        onSave={onSet}
        ariaLabel={ariaLabel}
        describedBy={describedBy}
      />
    );
  return (
    <CheckedValueInput
      def={def}
      className={className}
      value={value}
      placeholder={placeholder}
      autoFocus={autoFocus}
      onSet={onSet}
      ariaLabel={ariaLabel}
      describedBy={describedBy}
    />
  );
}

/**
 * A length's value field (#4530): typed text in a plain field, and once it reads a site style (a chip put in at the
 * caret, or a value saved that way), the same text with each style drawn as a chip (TokenExprField). The field's
 * owner puts a style in through `exprRef`, at the caret it left, keeping the text around it.
 */
function TokenValueInput({
  index,
  info,
  words,
  exprRef,
  onChip,
  ...field
}: Omit<Parameters<typeof CheckedValueInput>[0], 'inputRef'> & {
  index: ReadonlyMap<string, TokenVarTarget>;
  info: (ref: TokenRefRange) => ChipInfo;
  words: (text: string) => string;
  exprRef: MutableRefObject<TokenExprHandle | null>;
  onChip: (chip: HTMLElement, ref: TokenRefRange, replace: (text: string) => void, settle: (press?: EventTarget | null) => void) => void;
}) {
  // A style put into typed text: the text with it, and where the caret goes, until the chip field takes it over.
  const [draft, setDraft] = useState<{ text: string; at: number } | null>(null);
  const input = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  // Where the caret was in the typed text when the picker opened: a style goes in there, in this field or in the chip
  // field that takes over once the text is saved with a style in it.
  const caret = useRef<{ from: number; to: number; lead: number } | null>(null);
  // The saved value as of the latest render, for a handle kept from an earlier one.
  const saved = useRef(field.value);
  saved.current = field.value;
  // The chip field's code loads as soon as a field that can hand over to it shows, so a style picked into typed text
  // never finds it still loading (and the handle still pointing at this field).
  useEffect(() => {
    void TokenExprField.load().catch(() => {});
  }, []);
  // The saved text is trimmed: the selection moves with it.
  const shift = caret.current ? caret.current.lead - (field.value.length - field.value.trimStart().length) : 0;
  const handed = caret.current && {
    from: Math.max(0, caret.current.from - shift),
    to: Math.max(0, caret.current.to - shift)
  };
  if (draft || hasTokenRefs(field.value, index))
    return (
      <TokenExprField
        value={field.value}
        initial={draft ?? undefined}
        caret={handed ?? undefined}
        index={index}
        info={info}
        className={field.className}
        placeholder={field.placeholder}
        ariaLabel={field.ariaLabel}
        describedBy={field.describedBy}
        autoFocus={field.autoFocus}
        clearable={field.clearable}
        check={(t) => validateStyleValue(field.def.id, t) ?? metricRefError(field.def.id, t, index)}
        onSet={field.onSet}
        onChip={onChip}
        handle={exprRef}
        words={words}
      />
    );
  const at = () => {
    const el = input.current;
    const end = el?.value.length ?? field.value.length;
    return caret.current
      ? { from: caret.current.from, to: caret.current.to }
      : { from: el?.selectionStart ?? end, to: el?.selectionEnd ?? end };
  };
  // The text and selection a handle kept from an earlier render works on. With the typed field gone (its text saved,
  // the chip field still loading), the saved text as it is now, the selection shifted by the whitespace the save trimmed.
  const where = () => {
    const el = input.current;
    const now = el?.value ?? saved.current;
    let { from, to } = at();
    if (!el && caret.current) {
      const by = caret.current.lead - (now.length - now.trimStart().length);
      from = Math.max(0, Math.min(now.length, from - by));
      to = Math.max(0, Math.min(now.length, to - by));
    }
    return { now, from, to };
  };
  exprRef.current = {
    insert: (text) => {
      const { now, from, to } = where();
      caret.current = null;
      setDraft({ text: now.slice(0, from) + text + now.slice(to), at: from + text.length });
    },
    owns: (el) => !!input.current && (document.activeElement === input.current || el === input.current),
    text: () => where().now,
    focus: () => input.current?.focus(),
    caret: () => {
      const { from, to } = where();
      return { from, to };
    },
    capture: (keep) => {
      caret.current = null;
      const text = input.current?.value ?? saved.current;
      if (keep) caret.current = { ...at(), lead: text.length - text.trimStart().length };
    },
    settle: () => {}
  };
  return <CheckedValueInput {...field} inputRef={input} />;
}

/**
 * Whether a style chosen from the connect button goes into a value's text at the selection rather than replacing the
 * whole value, and the spaces it needs around it there: only where a value can stand. Inside a function's parentheses
 * that is an operand's place (`calc( | + 1rem)`, `calc(1rem + |)`, or a selected operand), so a style is never glued to
 * a number (`1remvar(…)`); in an offset it is between its values. Anywhere else (after `8px`) it is the whole value.
 */
function insertsAt(propId: string, text: string, sel: { from: number; to: number }): [string, string] | null {
  const before = text.slice(0, sel.from);
  const after = text.slice(sel.to);
  let depth = 0;
  for (const ch of before) depth += ch === '(' ? 1 : ch === ')' ? -1 : 0;
  const prev = before.slice(-1);
  const next = after.slice(0, 1);
  const spaced = (c: string) => !c || /\s/.test(c);
  if (depth > 0) {
    // The nearest characters that aren't spaces: an opening bracket, a comma or an operator on each side.
    const p = before.trimEnd().slice(-1);
    const n = after.trimStart().slice(0, 1);
    // The end of the text counts: an expression still being typed (`calc(1rem + |`) takes its next operand there.
    if (!/[(,+\-*/]/.test(p) || (n && !/[),+\-*/]/.test(n))) return null;
    // A selection replaced whole keeps the brackets balanced: never `2rem)` with the bracket closing the expression.
    let open = 0;
    for (const ch of text.slice(sel.from, sel.to)) if ((open += ch === '(' ? 1 : ch === ')' ? -1 : 0) < 0) return null;
    if (open) return null;
    return [spaced(prev) || prev === '(' || prev === ',' ? '' : ' ', spaced(next) || next === ')' || next === ',' ? '' : ' '];
  }
  if (propId !== 'inset' || !text.trim()) return null;
  if (!spaced(prev) && !spaced(next)) return null;
  return [spaced(prev) ? '' : ' ', spaced(next) ? '' : ' '];
}

/**
 * A custom value that isn't a colour, checked as it is typed with the same check the project applies: text it refuses
 * stays in the field with the reason beside it, marked as not saved, until it is corrected or discarded (Escape), so
 * the reason is never left in a toast away from the field.
 */
function CheckedValueInput({
  def,
  className,
  value,
  placeholder,
  autoFocus,
  clearable,
  onSet,
  ariaLabel,
  describedBy,
  handle,
  inputRef
}: {
  def: StylePropDef;
  className: string;
  value: string;
  placeholder?: string;
  autoFocus?: boolean;
  /** Filled in with the field's DraftHandle. */
  handle?: RefObject<DraftHandle | null>;
  /** Emptying the field removes the value; otherwise, beside a menu that does that, it puts the saved text back. */
  clearable?: boolean;
  onSet: (v: StyleValue | null) => void;
  ariaLabel: string;
  describedBy?: string;
  /** The field itself, for a style put in at its caret (TokenValueInput). */
  inputRef?: MutableRefObject<HTMLInputElement | HTMLTextAreaElement | null>;
}) {
  const refuse = (t: string) => {
    const err = t.trim() ? validateStyleValue(def.id, t.trim()) : null;
    return err ? { message: err } : null;
  };
  const [problem, setProblem] = useState<string | null>(null);
  const problemId = useId();
  return (
    <>
      <DraftInput
        handle={handle}
        className={className}
        value={value}
        placeholder={placeholder}
        autoFocus={autoFocus}
        check={refuse}
        onProblem={(p) => setProblem(p?.message ?? null)}
        inputRef={inputRef}
        // Refused text never reaches the project, even from a field that goes away while focused.
        onCommit={(t) => (t.trim() ? (refuse(t) ? false : onSet(t.trim())) : clearable ? onSet(null) : false)}
        ariaLabel={ariaLabel}
        aria-invalid={problem ? true : undefined}
        aria-describedby={[problem ? problemId : undefined, describedBy].filter(Boolean).join(' ') || undefined}
      />
      {problem && (
        <div className="field-error style-custom-error" id={problemId} role="alert">
          {problem}{' '}
          <span className="field-saved">
            Not saved.
            {value && (
              <>
                {' '}
                The saved value is still <bdi>{value}</bdi>.
              </>
            )}
          </span>
        </div>
      )}
    </>
  );
}

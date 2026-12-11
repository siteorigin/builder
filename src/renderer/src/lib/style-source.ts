import type { ContainerScope, ResponsiveScope, ResponsiveStyles, StyleScope, StyleState, StyleValue } from '@shared/types';
import { STYLE_STATES, isContainerScope, parseStyleScopeKey, styleScopeKey } from '@shared/types';
import {
  cascadeStyles,
  columnSizesForAllSizes,
  cssRivals,
  isStateStyleProp,
  styleWinnerInRange,
  wideOnlyStyle,
  type StyleLayer
} from '@shared/styles';
import {
  BUCKET_ORDER,
  RESPONSIVE_SCOPES,
  SCREEN_SIZES,
  TABLET_AND_UP,
  responsiveScopesAt,
  scopeAppliesAt,
  screenBucketAppliesAt,
  type ScreenSize
} from '@shared/responsive-scopes';

export interface StyleSourceInput {
  prop: string;
  /** The size being edited. */
  scope: ResponsiveScope;
  /** The element's own values (a placement's overrides, or a node's own styles). */
  styles: ResponsiveStyles | undefined;
  /**
   * What the element gets from its design: each size's resolved value (see `cascadeStyles`), complete for that size,
   * or, with `designSizesWin`, the same element's original design scope by scope.
   */
  inherited: ResponsiveStyles | undefined;
  /** `inherited` is this element's own design, whose values for one size beat a change made for All sizes. */
  designSizesWin?: boolean;
  /** The own values are a variant or a placement's overrides: multi-column values for all sizes skip phones. */
  wideColumns?: boolean;
}

/** Whether the element's own value for All sizes reaches this size in the generated CSS. */
export function allSizesReach(prop: string, value: unknown, scope: ResponsiveScope, wideColumns?: boolean): boolean {
  // A value kept off phones is written for tablet and up only.
  return (
    value !== undefined && (scope === 'base' || !wideOnlyStyle(prop, value, wideColumns) || screenBucketAppliesAt('tabletAndUp', scope))
  );
}

/**
 * What shows through at the edited size when nothing is set there, and where it comes from: the element's own
 * All sizes value where the stylesheet applies it at that size, otherwise its design.
 */
export function styleUnder({ prop, scope, styles, inherited, designSizesWin, wideColumns }: StyleSourceInput): {
  value: StyleValue | undefined;
  from: 'all-sizes' | 'size' | 'design' | undefined;
  /** With `size`: the narrower size whose rules reach this one and give the value (Desktop's, on a Wide screen). */
  fromScope?: ScreenSize;
} {
  // The last of the narrower sizes whose rules reach this one that sets the property in `src`.
  const narrower = (src: ResponsiveStyles | undefined) =>
    scope === 'base'
      ? undefined
      : responsiveScopesAt(scope)
          .filter((s): s is ScreenSize => s !== 'base' && s !== scope && src?.[s]?.[prop] !== undefined)
          .at(-1);
  // A placement's own values beat its design at every size. With the value at this size taken away, they are
  // cascaded the way the stylesheet writes them: one of them for All sizes may reach this size, or a property
  // writing the same CSS (a grid template, for columns) may win here, leaving nothing of this one to show.
  if (!designSizesWin && scope !== 'base') {
    const rest: ResponsiveStyles = { ...styles, [scope]: { ...styles?.[scope] } };
    delete rest[scope]![prop];
    // Its own "shown" undoes a hide the design gives this size, as the stylesheet writes it.
    const ownAt = cascadeStyles([{ styles: rest, strength: 1, wideColumns, unhides: [inherited] }])[scope] ?? {};
    if (ownAt[prop] !== undefined) {
      const size = narrower(rest);
      return size && JSON.stringify(rest[size]![prop]) === JSON.stringify(ownAt[prop])
        ? { value: ownAt[prop], from: 'size', fromScope: size }
        : { value: ownAt[prop], from: 'all-sizes' };
    }
    if (cssRivals(prop).some((r) => ownAt[r] !== undefined)) return { value: undefined, from: undefined };
    const design = inherited?.[scope]?.[prop];
    return { value: design, from: design !== undefined ? 'design' : undefined };
  }
  // The design's own column sizes for All sizes, as changed here, override its column count from tablet up.
  if (
    designSizesWin &&
    prop === 'columns' &&
    scope !== 'base' &&
    TABLET_AND_UP.sizes.includes(scope) &&
    columnSizesForAllSizes({ base: { ...inherited?.base, ...styles?.base } })
  )
    return { value: undefined, from: undefined };
  // Under All sizes, the design's value shows only where neither it is replaced at that size nor an own value writing
  // the same CSS wins there.
  if (!designSizesWin && cssRivals(prop).length && inherited?.base?.[prop] !== undefined) {
    const own = cascadeStyles([{ styles, strength: 1, wideColumns }]);
    const shows = SCREEN_SIZES.some(
      (s) =>
        JSON.stringify(inherited[s]?.[prop]) === JSON.stringify(inherited.base![prop]) &&
        !cssRivals(prop).some((r) => own[s]?.[r] !== undefined)
    );
    if (!shows) return { value: undefined, from: undefined };
  }
  const designHere = scope !== 'base' ? inherited?.[scope]?.[prop] : undefined;
  // Editing a design, a narrower size's value reaching this one (Desktop's, on a Wide screen) beats All sizes'.
  if (designSizesWin && designHere === undefined && scope !== 'base') {
    const merged = Object.fromEntries(responsiveScopesAt(scope).map((s) => [s, { ...inherited?.[s], ...styles?.[s] }])) as ResponsiveStyles;
    const size = narrower(merged);
    // A property writing the same CSS at this size itself (Wide's column count, under Desktop's column sizes) wins.
    if (size && cssRivals(prop).some((r) => merged[scope]?.[r] !== undefined)) return { value: undefined, from: undefined };
    if (size) return { value: merged[size]![prop], from: 'size', fromScope: size };
  }
  const own = styles?.base?.[prop];
  const allSizes =
    scope !== 'base' && !(designSizesWin && designHere !== undefined) && allSizesReach(prop, own, scope, wideColumns) ? own : undefined;
  if (allSizes !== undefined) return { value: allSizes, from: 'all-sizes' };
  // A resolved size is complete: a property it leaves out is one the design gives nothing there (another property
  // writing the same CSS won, or the design's All sizes value skips that size). Only raw design scopes fall back.
  // The design's own value for All sizes skips phones where its stylesheet does.
  const designAll = scope === 'base' || allSizesReach(prop, inherited?.base?.[prop], scope) ? inherited?.base?.[prop] : undefined;
  const fromDesign = scope === 'base' || designSizesWin ? (designHere ?? designAll) : designHere;
  return { value: fromDesign, from: fromDesign !== undefined ? 'design' : undefined };
}

export interface ContainerSourceInput {
  prop: string;
  /** The container width range being edited. */
  range: ContainerScope;
  /** The screen size the canvas shows: a container range applies at whichever one that is. */
  preview: Exclude<ResponsiveScope, 'base'>;
  /** The element's own values (a placement's overrides, a node's own styles, or a design's changes). */
  styles: ResponsiveStyles | undefined;
  /** Every layer of rules on the element, weakest first, as the stylesheet writes them. */
  layers: StyleLayer[];
  /** Which of `layers` holds `styles` (with a design's changes, its rules as stored). */
  ownLayer: number;
  /** With `designSizesWin`, the design's original rules scope by scope: taking a change away brings its value back. */
  inherited?: ResponsiveStyles;
  designSizesWin?: boolean;
}

/**
 * What shows through in a width range of the container around the element when this element sets nothing for it
 * there, worked out at the previewed screen size the way the stylesheet cascades it (see styleWinnerInRange): a
 * range's rule beats every screen-size rule as strong, while a stronger layer beats it whatever its scope. So a
 * placement's own Desktop value shows over its design's narrow container value. `size` is this element's own value
 * for the previewed size, `all-sizes` its value for every size.
 */
export function containerUnder({ prop, range, preview, styles, layers, ownLayer, inherited, designSizesWin }: ContainerSourceInput): {
  value: StyleValue | undefined;
  from: 'all-sizes' | 'size' | 'design' | undefined;
} {
  // The value being edited comes out of its rule. Editing a design everywhere, a change replaces the original value in
  // the same rule, so taking it away puts that back there.
  const original = designSizesWin ? inherited?.[range]?.[prop] : undefined;
  const rest = layers.map((layer, i) => {
    if (i !== ownLayer || !layer.styles) return layer;
    const inRange: Record<string, StyleValue> = { ...layer.styles[range] };
    if (original !== undefined) inRange[prop] = original;
    else delete inRange[prop];
    return { ...layer, styles: { ...layer.styles, [range]: inRange } };
  });
  const win = styleWinnerInRange(rest, preview, range, prop);
  if (!win) return { value: undefined, from: undefined };
  // This element's own: a value of its own in the winning rule (with a design's changes, not its original values).
  const mine = win.layer === ownLayer && styles?.[win.scope]?.[prop] !== undefined && win.scope !== range;
  return { value: win.value, from: !mine ? 'design' : win.scope === 'base' ? 'all-sizes' : 'size' };
}

/**
 * Editing a look, whether a stronger layer (a placement's own change) sets this corner in a rule that applies to what
 * is being edited, so the look's own Corner radius is not what shows. `layers` give each corner its shorthand's value
 * (see cornerRules). A size's rule says nothing about All sizes.
 */
export function cornerOverruled({
  layers,
  ownLayer,
  prop,
  scope,
  state,
  preview
}: {
  layers: StyleLayer[];
  /** Which of `layers` is being edited; -1 when it is the strongest. */
  ownLayer: number;
  prop: string;
  scope: StyleScope;
  state: StyleState | null;
  preview: Exclude<ResponsiveScope, 'base'>;
}): boolean {
  if (ownLayer < 0) return false;
  const scopes: StyleScope[] = ['base', ...(isContainerScope(scope) ? [preview, scope] : scope === 'base' ? [] : [scope])];
  // A selected rule is heavier than every resting rule, whatever layer either is in: only another selected rule beats it.
  const states = state === 'selected' ? [state] : state ? [undefined, state] : [undefined];
  const keys = scopes.flatMap((s) => states.map((st) => styleScopeKey(s, st)));
  return layers.some((l) => l.strength > layers[ownLayer].strength && keys.some((k) => l.styles?.[k]?.[prop] !== undefined));
}

/** How many changes a set of styles holds in one interactive state, at every size. */
export const stateChangeCount = (styles: ResponsiveStyles | undefined, state: StyleState) =>
  Object.entries(styles ?? {}).reduce((n, [k, v]) => n + (parseStyleScopeKey(k)?.state === state ? Object.keys(v ?? {}).length : 0), 0);
/** The interactive states a set of styles holds changes for, in the order the stylesheet writes them. */
export const statesWithChanges = (styles: ResponsiveStyles | undefined): StyleState[] =>
  STYLE_STATES.filter((st) => stateChangeCount(styles, st) > 0);

export interface StateSourceInput extends Omit<StyleSourceInput, 'scope'> {
  /** The size, or the container width range, being edited. */
  scope: StyleScope;
  /** The interactive state being edited. */
  state: StyleState;
  /** The size the canvas shows: under All sizes, what shows through is the value at this size. */
  preview: Exclude<ResponsiveScope, 'base'>;
  /**
   * The rules under `styles` as they are stored, weakest first (a design's own node styles, then its selected looks),
   * so a look's own hover, focus or pressed value is found. Without them, `inherited` stands for the design's resting
   * values. A layer that is `styles` itself (a look being edited) keeps its own weight and place among them; otherwise
   * `styles` is stronger than all of them. `block`: layers from different definitions' stylesheets, each written whole
   * before the next (resting and state rules alike), so between two as strong the later block wins whatever the state.
   */
  layers?: Array<StyleLayer & { block?: number }>;
}

/**
 * What shows through in an interactive state when this element sets nothing for it at the edited size, and where it
 * comes from, worked out the way the stylesheet cascades it: a stronger layer wins whatever its state; within one
 * layer (one stylesheet block) a state rule beats every resting rule, a size's own rule beats the rule for all sizes,
 * and a later layer beats an earlier one. `all-sizes` is this element's own value for this state at every size,
 * `default` its own resting value, `design` anything from the design or the look in use (resting or in this state).
 * Under All sizes, the element's own values for this state at single sizes are listed as exceptions, so they are
 * left out here too.
 */
export function stateUnder({ prop, scope, state, preview, styles, inherited, designSizesWin, layers }: StateSourceInput): {
  value: StyleValue | undefined;
  from: 'all-sizes' | 'size' | 'default' | 'design' | undefined;
} {
  // A container range applies at whatever screen size the canvas shows, and beats it within one layer.
  const range = isContainerScope(scope) ? scope : undefined;
  const size: ScreenSize = scope === 'base' || isContainerScope(scope) ? preview : scope;
  type Source = { styles: ResponsiveStyles | undefined; strength: number; own: boolean; block?: number };
  // Editing a design everywhere, its changes replace its original values in the same rules: one layer, where a
  // value taken away brings back the original.
  const ownAt = styles && layers ? layers.findIndex((l) => l.styles === styles) : -1;
  const sources: Source[] = designSizesWin
    ? [
        { styles: inherited, strength: 1, own: false },
        { styles, strength: 1, own: true }
      ]
    : ownAt >= 0
      ? layers!.map((l, i) => ({ styles: l.styles, strength: l.strength, own: i === ownAt, block: l.block }))
      : [
          ...(layers ?? (inherited ? [{ styles: inherited, strength: 1 }] : [])).map((l) => ({
            styles: l.styles,
            strength: l.strength,
            own: false,
            block: 'block' in l ? l.block : undefined
          })),
          { styles, strength: Infinity, own: true }
        ];
  const edited = new Set<string>([styleScopeKey(scope, state), ...(scope === 'base' ? [styleScopeKey(size, state)] : [])]);
  let best: { value: StyleValue; rank: number[]; from: 'all-sizes' | 'size' | 'default' | 'design' } | undefined;
  sources.forEach((src, index) => {
    for (const [key, props] of Object.entries(src.styles ?? {})) {
      const at = parseStyleScopeKey(key);
      const applies = at && (isContainerScope(at.scope) ? at.scope === range : scopeAppliesAt(at.scope, size));
      if (!at || !applies || (at.state !== undefined && at.state !== state)) continue;
      if (at.state && !isStateStyleProp(prop, at.state)) continue;
      const value = props?.[prop];
      if (value === undefined) continue;
      // The value being edited (and, under All sizes, this element's own exceptions to it).
      if (src.own && edited.has(key)) continue;
      // Editing a design everywhere, a change replaces the original value in the same place; taking the edited one
      // away brings its original back.
      if (
        designSizesWin &&
        !src.own &&
        key !== styleScopeKey(scope, state) &&
        styles?.[key as keyof ResponsiveStyles]?.[prop] !== undefined
      )
        continue;
      // A selected rule is heavier than every resting rule, whatever layer either is in (the generator's SELECTED_WEIGHT).
      const rank = [
        at.state === 'selected' ? 1 : 0,
        src.strength,
        src.block ?? 0,
        at.state ? 1 : 0,
        isContainerScope(at.scope) ? BUCKET_ORDER.container : BUCKET_ORDER[at.scope],
        index
      ];
      if (best && !rankAfter(rank, best.rank)) continue;
      // In a container range, this element's own value for the previewed screen size is named as that size's.
      best = {
        value,
        rank,
        from: !src.own ? 'design' : range && at.state && at.scope === size ? 'size' : at.state ? 'all-sizes' : 'default'
      };
    }
  });
  return best ? { value: best.value, from: best.from } : { value: undefined, from: undefined };
}

function rankAfter(a: number[], b: number[]): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

/** The value the element ends up with at the edited size: its own value there, else whatever shows through. */
export function styleEffective(input: StyleSourceInput): StyleValue | undefined {
  return input.styles?.[input.scope]?.[input.prop] ?? styleUnder(input).value;
}

/** The values a property ends up with at each size an edit at this scope reaches: under All sizes, every size. */
export function styleReached(input: StyleSourceInput): StyleValue[] {
  const scopes: readonly ResponsiveScope[] = input.scope === 'base' ? RESPONSIVE_SCOPES : [input.scope];
  return scopes.map((scope) => styleEffective({ ...input, scope })).filter((v): v is StyleValue => v !== undefined);
}

/**
 * Whether a row that refines another control has something to refine yet: an origin needs a scale, rotation or
 * transform stack (a perspective origin, a children perspective), a
 * duration or easing a transition preset other than none (a list times itself), at some size the edit reaches (`valuesOf` gives a
 * property's value at each). A row with a value there, or whose control is not on offer here, always shows.
 * Undefined for every other property.
 */
export function refinementShown(
  prop: string,
  valuesOf: (prop: string) => StyleValue[],
  offered: (prop: string) => boolean
): boolean | undefined {
  const any = (p: string) => valuesOf(p).length > 0;
  const moves = ['scale', 'rotate', 'transform'];
  if (prop === 'transformOrigin') return any(prop) || moves.some(any) || !moves.some(offered);
  if (prop === 'perspectiveOrigin') return any(prop) || any('perspective') || !offered('perspective');
  if (prop === 'transitionDuration' || prop === 'transitionEasing')
    // A list times each of its own transitions: only a preset is timed by these.
    return any(prop) || valuesOf('transition').some((v) => typeof v === 'string' && v !== 'none') || !offered('transition');
  return undefined;
}

/**
 * A number typed into a style field, or null when it is not one: a percentage on a 0 to 1 value (50% is 0.5), or
 * the number written with the property's own unit ("250ms", "-2deg"). Transforms and timings take plain decimals;
 * older fields read anything JavaScript reads as a finite number, as they always have.
 */
export function readStyleNumber(def: { max?: number; unit?: string; group?: string }, text: string): number | null {
  const t = text.trim();
  const percent = def.max === 1 && t.endsWith('%');
  const bare = (percent ? t.slice(0, -1) : def.unit && t.toLowerCase().endsWith(def.unit) ? t.slice(0, -def.unit.length) : t).trim();
  if (!bare || (def.group === 'motion' && !/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(bare))) return null;
  const n = Number(bare);
  if (!Number.isFinite(n)) return null;
  return percent ? n / 100 : n;
}

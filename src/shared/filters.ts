/**
 * The `filter` style value (#4522): CSS filter functions as an ordered list of layers, each of which can be hidden
 * without being lost, which a CSS string could not hold. A hidden layer writes nothing; a list with nothing showing
 * writes `filter: none`, so a state or a size can turn off a filter showing through from elsewhere.
 */
import type { FilterLayer, FilterValue } from './types';

export const FILTER_KINDS = ['blur', 'brightness', 'contrast', 'grayscale', 'saturate', 'sepia', 'hue-rotate', 'drop-shadow'] as const;
export type FilterKind = (typeof FILTER_KINDS)[number];

export const FILTER_NAMES: Record<FilterKind, string> = {
  blur: 'Blur',
  brightness: 'Brightness',
  contrast: 'Contrast',
  grayscale: 'Grayscale',
  saturate: 'Saturation',
  sepia: 'Sepia',
  'hue-rotate': 'Hue rotation',
  'drop-shadow': 'Drop shadow'
};

export const MAX_FILTER_LAYERS = 12;

/** The filters whose amount is a factor, with the range each takes: 1 is the picture as it is (or fully gray, sepia). */
export const FILTER_FACTORS = {
  brightness: { min: 0, max: 10 },
  contrast: { min: 0, max: 10 },
  saturate: { min: 0, max: 10 },
  grayscale: { min: 0, max: 1 },
  sepia: { min: 0, max: 1 }
} as const;
export const MAX_HUE_ROTATION = 360;
/** How far a drop shadow can be offset or a blur can spread, by unit. */
export const BLUR_MAX = { px: 64, rem: 4, em: 4 } as const;
export const OFFSET_MAX = { px: 500, rem: 32, em: 32 } as const;

const LENGTH = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(px|rem|em)?$/;

/** A length in px, rem or em within `max`, or a bare zero; negative only when `signed`. */
export function isFilterLength(text: unknown, max: Record<'px' | 'rem' | 'em', number>, signed: boolean): boolean {
  if (typeof text !== 'string') return false;
  const m = LENGTH.exec(text.trim());
  if (!m) return false;
  const n = Number(m[1]);
  if (!m[2]) return n === 0;
  return (signed || n >= 0) && Math.abs(n) <= max[m[2] as keyof typeof max];
}

/**
 * Whether a stored style value is shaped as a filter list. Background layers are a list too (#4602): a layer with a
 * `type` is one of theirs, never a filter's, so a stack is never read as a filter with no colors in it.
 */
export function isFilterValue(v: unknown): v is FilterValue {
  if (!v || typeof v !== 'object' || Array.isArray(v) || 'token' in v) return false;
  const layers = (v as { layers?: unknown }).layers;
  return Array.isArray(layers) && !layers.some((l) => !!l && typeof l === 'object' && typeof (l as { type?: unknown }).type === 'string');
}

const keysOf = (kind: FilterKind) =>
  kind === 'drop-shadow' ? ['kind', 'x', 'y', 'blur', 'color', 'hidden'] : ['kind', 'amount', 'hidden'];

/** Why one layer is not a filter the builder writes, or null when it is. */
export function filterLayerError(v: unknown, colorOk: (s: string) => boolean): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'Each filter must be an object naming its "kind".';
  const layer = v as Record<string, unknown>;
  const kind = layer.kind as FilterKind;
  if (!(FILTER_KINDS as readonly unknown[]).includes(kind)) return `A filter's "kind" must be one of: ${FILTER_KINDS.join(', ')}.`;
  const name = FILTER_NAMES[kind];
  const extra = Object.keys(layer).find((k) => !keysOf(kind).includes(k));
  if (extra !== undefined) return `${name} holds ${keysOf(kind).join(', ')} only, not "${extra.slice(0, 40)}".`;
  if (layer.hidden !== undefined && typeof layer.hidden !== 'boolean') return `${name} "hidden" must be true or false.`;
  if (kind === 'drop-shadow') {
    if (!isFilterLength(layer.x, OFFSET_MAX, true) || !isFilterLength(layer.y, OFFSET_MAX, true))
      return `${name} offsets "x" and "y" must be lengths such as 4px or -0.25rem, at most ${OFFSET_MAX.px}px either way.`;
    if (!isFilterLength(layer.blur, BLUR_MAX, false)) return `${name} "blur" must be 0 or a length such as 8px, at most ${BLUR_MAX.px}px.`;
    if (typeof layer.color !== 'string' || !colorOk(layer.color.trim()))
      return `${name} "color" must be a color such as rgb(0 0 0 / 0.25), or a site color such as var(--so-color-text).`;
    return null;
  }
  if (kind === 'blur')
    return isFilterLength(layer.amount, BLUR_MAX, false)
      ? null
      : `${name} "amount" must be 0 or a length such as 4px or 0.25rem, at most ${BLUR_MAX.px}px.`;
  const range = kind === 'hue-rotate' ? { min: -MAX_HUE_ROTATION, max: MAX_HUE_ROTATION } : FILTER_FACTORS[kind];
  return typeof layer.amount === 'number' && layer.amount >= range.min && layer.amount <= range.max
    ? null
    : kind === 'hue-rotate'
      ? `${name} "amount" is degrees, a number from ${range.min} to ${range.max}.`
      : `${name} "amount" is a number from ${range.min} to ${range.max}, where 1 is 100%.`;
}

/** Why a value is not a filter list, or null when it is. Hidden layers are checked too: they can be shown again. */
export function filterError(v: unknown, colorOk: (s: string) => boolean): string | null {
  if (!isFilterValue(v) || Object.keys(v).some((k) => k !== 'layers'))
    return 'Filter must be { "layers": [...] }, such as { "layers": [{ "kind": "grayscale", "amount": 1 }] }.';
  if (v.layers.length > MAX_FILTER_LAYERS) return `Filter holds at most ${MAX_FILTER_LAYERS} layers.`;
  for (const layer of v.layers) {
    const error = filterLayerError(layer, colorOk);
    if (error) return error;
  }
  return null;
}

/** The colour texts a stored filter's layers hold, whatever else is in it: what may name a site colour's variable. */
export function filterColors(v: unknown): string[] {
  if (!isFilterValue(v)) return [];
  return v.layers.flatMap((l) => (l?.kind === 'drop-shadow' && typeof l.color === 'string' ? [l.color] : []));
}

/** A filter list as stored: keys in one order and `hidden` only when true. Assumes it passed `filterError`. */
export function canonicalFilter(v: FilterValue): FilterValue {
  return {
    layers: v.layers.map((l): FilterLayer => {
      const hidden = l.hidden ? { hidden: true } : {};
      if (l.kind === 'drop-shadow')
        return { kind: l.kind, x: l.x.trim(), y: l.y.trim(), blur: l.blur.trim(), color: l.color.trim(), ...hidden };
      if (l.kind === 'blur') return { kind: l.kind, amount: l.amount.trim(), ...hidden };
      return { kind: l.kind, amount: l.amount, ...hidden };
    })
  };
}

/** The CSS `filter` value of a list that passed `filterError`. */
export function filterCss(v: FilterValue): string {
  const shown = canonicalFilter(v).layers.filter((l) => !l.hidden);
  return (
    shown
      .map((l) =>
        l.kind === 'drop-shadow'
          ? `drop-shadow(${l.x} ${l.y} ${l.blur} ${l.color})`
          : `${l.kind}(${l.amount}${l.kind === 'hue-rotate' ? 'deg' : ''})`
      )
      .join(' ') || 'none'
  );
}

/** A layer's amount as the editor writes it: a percentage, degrees or a length. */
export function filterAmountText(l: FilterLayer): string {
  if (l.kind === 'drop-shadow') return `${l.x} ${l.y} ${l.blur}`;
  if (l.kind === 'blur') return l.amount;
  return l.kind === 'hue-rotate' ? `${l.amount}°` : `${Math.round(Number(l.amount) * 1000) / 10}%`;
}

/** A filter list in words, for the panel: "Blur 4px, Grayscale 100% (hidden)". */
export function describeFilter(v: unknown): string {
  if (!isFilterValue(v) || !v.layers.length) return 'No filter';
  return v.layers
    .map((l) =>
      filterLayerError(l, () => true) ? 'Unreadable filter' : `${FILTER_NAMES[l.kind]} ${filterAmountText(l)}${l.hidden ? ' (hidden)' : ''}`
    )
    .join(', ');
}

/** A new layer of a kind, starting somewhere it can be seen. */
export function startingFilterLayer(kind: FilterKind): FilterLayer {
  switch (kind) {
    case 'drop-shadow':
      return { kind, x: '0px', y: '4px', blur: '8px', color: 'rgb(0 0 0 / 0.25)' };
    case 'blur':
      return { kind, amount: '4px' };
    case 'hue-rotate':
      return { kind, amount: 90 };
    case 'grayscale':
    case 'sepia':
      return { kind, amount: 1 };
    default:
      return { kind, amount: 1.2 };
  }
}

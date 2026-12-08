/**
 * The `textShadow` style value (#4525): text shadows as an ordered list, each of which can be hidden without being
 * lost, which a CSS string could not hold. The first shows on top, as CSS paints them. A hidden shadow writes
 * nothing; a list with nothing showing writes `text-shadow: none`, so a state or a size can turn off shadows showing
 * through from elsewhere.
 */
import type { TextShadowLayer, TextShadowValue } from './types';
import { BLUR_MAX, OFFSET_MAX, isFilterLength } from './filters';

export const MAX_TEXT_SHADOWS = 8;

const KEYS = ['x', 'y', 'blur', 'color', 'hidden'];

/** Whether a stored style value is shaped as a list of text shadows. */
export function isTextShadowValue(v: unknown): v is TextShadowValue {
  return !!v && typeof v === 'object' && !Array.isArray(v) && Array.isArray((v as { shadows?: unknown }).shadows) && !('token' in v);
}

/** Why one entry is not a text shadow the builder writes, or null when it is. */
export function textShadowLayerError(v: unknown, colorOk: (s: string) => boolean): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'Each text shadow must be an object with "x", "y", "blur" and "color".';
  const layer = v as Record<string, unknown>;
  const extra = Object.keys(layer).find((k) => !KEYS.includes(k));
  if (extra !== undefined) return `A text shadow holds ${KEYS.join(', ')} only, not "${extra.slice(0, 40)}".`;
  if (layer.hidden !== undefined && typeof layer.hidden !== 'boolean') return 'A text shadow\'s "hidden" must be true or false.';
  if (!isFilterLength(layer.x, OFFSET_MAX, true) || !isFilterLength(layer.y, OFFSET_MAX, true))
    return `Text shadow offsets "x" and "y" must be lengths such as 2px or -0.1em, at most ${OFFSET_MAX.px}px either way.`;
  if (!isFilterLength(layer.blur, BLUR_MAX, false))
    return `Text shadow "blur" must be 0 or a length such as 4px, at most ${BLUR_MAX.px}px.`;
  if (typeof layer.color !== 'string' || !colorOk(layer.color.trim()))
    return 'Text shadow "color" must be a color such as rgb(0 0 0 / 0.35), or a site color such as var(--so-color-text).';
  return null;
}

/** Why a value is not a list of text shadows, or null when it is. Hidden ones are checked too: they can be shown again. */
export function textShadowError(v: unknown, colorOk: (s: string) => boolean): string | null {
  if (!isTextShadowValue(v) || Object.keys(v).some((k) => k !== 'shadows'))
    return 'Text shadow must be { "shadows": [...] }, such as { "shadows": [{ "x": "0px", "y": "2px", "blur": "4px", "color": "rgb(0 0 0 / 0.35)" }] }.';
  if (v.shadows.length > MAX_TEXT_SHADOWS) return `Text shadow holds at most ${MAX_TEXT_SHADOWS} shadows.`;
  for (const layer of v.shadows) {
    const error = textShadowLayerError(layer, colorOk);
    if (error) return error;
  }
  return null;
}

/** The colour texts a stored list holds, whatever else is in it: what may name a site colour's variable. */
export function textShadowColors(v: unknown): string[] {
  if (!isTextShadowValue(v)) return [];
  return v.shadows.flatMap((l) => (typeof l?.color === 'string' ? [l.color] : []));
}

/** A list as stored: keys in one order and `hidden` only when true. Assumes it passed `textShadowError`. */
export function canonicalTextShadow(v: TextShadowValue): TextShadowValue {
  return {
    shadows: v.shadows.map((l): TextShadowLayer => ({
      x: l.x.trim(),
      y: l.y.trim(),
      blur: l.blur.trim(),
      color: l.color.trim(),
      ...(l.hidden ? { hidden: true } : {})
    }))
  };
}

/** The CSS `text-shadow` value of a list that passed `textShadowError`. */
export function textShadowCss(v: TextShadowValue): string {
  return (
    canonicalTextShadow(v)
      .shadows.filter((l) => !l.hidden)
      .map((l) => `${l.x} ${l.y} ${l.blur} ${l.color}`)
      .join(', ') || 'none'
  );
}

/** A list in words, for the panel: "0px 2px 4px red, 0px 0px 12px blue (hidden)". */
export function describeTextShadow(v: unknown): string {
  if (!isTextShadowValue(v) || !v.shadows.length) return 'No text shadow';
  return v.shadows
    .map((l) =>
      textShadowLayerError(l, () => true) ? 'Unreadable shadow' : `${l.x} ${l.y} ${l.blur} ${l.color}${l.hidden ? ' (hidden)' : ''}`
    )
    .join(', ');
}

/** A new shadow, starting where it can be seen. */
export function startingTextShadow(): TextShadowLayer {
  return { x: '0px', y: '2px', blur: '4px', color: 'rgb(0 0 0 / 0.35)' };
}

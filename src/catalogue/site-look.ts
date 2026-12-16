import type { StyleVariation } from '@catalogue/content';
import { familyKey, fontFamilies } from '@catalogue/fonts';
import type { PackFont } from '@catalogue/pack';
import { parseColor, toHex6 } from '@shared/color';
import { contrastBetween } from '@shared/contrast';

type Tokens = readonly { id: string; value: unknown }[];

/** A token's value with the variation over the theme, following `{ token }` references a few steps. */
function resolve(tokens: Tokens, variation: { tokens: Record<string, unknown> } | undefined, id: string, depth = 0): string | undefined {
  const v = variation && Object.hasOwn(variation.tokens, id) ? variation.tokens[id] : tokens.find((t) => t.id === id)?.value;
  if (typeof v === 'string') return v;
  const ref = v && typeof v === 'object' ? (v as { token?: unknown }).token : undefined;
  return typeof ref === 'string' && depth < 16 ? resolve(tokens, variation, ref, depth + 1) : undefined;
}

/** The contrast an outline that marks out a place on the page keeps against the page (WCAG 1.4.11). */
const OUTLINE_CONTRAST = 3;

/**
 * An outline for a place on the site's page (the blank page's room for its first section): its text colour mixed
 * into its background no further than keeps 3:1 against the background, so it is as quiet as it can be and still
 * seen. Colours it can't read leave it to the stylesheet's own fallback.
 */
export function outlineColor(text: string | undefined, background: string | undefined): string | undefined {
  const t = text ? parseColor(text) : null;
  const b = background ? parseColor(background) : null;
  if (!t || !b) return undefined;
  for (let share = 0.4; share < 1; share += 0.05) {
    const mix = {
      r: Math.round(t.r * share + b.r * (1 - share)),
      g: Math.round(t.g * share + b.g * (1 - share)),
      b: Math.round(t.b * share + b.b * (1 - share)),
      a: 1
    };
    if (contrastBetween(mix, b) >= OUTLINE_CONTRAST) return toHex6(mix);
  }
  return toHex6({ ...t, a: 1 });
}

/**
 * The site's own colours and type as CSS variables for the New Project sketch: the theme's tokens, with a style
 * variation's values laid over them the way the project applies it.
 */
export function siteLookVars(tokens: Tokens, variation?: Pick<StyleVariation, 'tokens'>): Record<string, string> {
  const read = (id: string) => {
    return resolve(tokens, variation, id);
  };
  const vars: Record<string, string | undefined> = {
    '--site-display': read('font.display'),
    '--site-body': read('font.body'),
    '--site-bg': read('color.background'),
    '--site-text': read('color.text'),
    '--site-muted': read('color.muted'),
    '--site-border': read('color.border'),
    '--site-inverse': read('color.inverse'),
    '--site-on-inverse': read('color.on-inverse'),
    '--site-outline': outlineColor(read('color.text'), read('color.background'))
  };
  return Object.fromEntries(Object.entries(vars).filter(([, v]) => v)) as Record<string, string>;
}

/**
 * The swatches a style shows wherever it is picked, always in this order: background, text, brand and accent, each its
 * own chip. The brand is never left out for the accent: it is the colour of a site's buttons and links, so it is what
 * most often tells two styles on the same pale ground apart. A theme that sets no accent shows the other three.
 */
export function variationSwatches(tokens: Tokens, variation?: Pick<StyleVariation, 'tokens'>): string[] {
  const c = variationColors(tokens, variation);
  return [c.background, c.text, c.brand, c.accent].filter((v): v is string => !!v);
}

/** The colours a style paints with, each by its role, and absent when neither the theme nor the variation sets it. */
export interface StyleColors {
  background?: string;
  text?: string;
  brand?: string;
  accent?: string;
  onBrand?: string;
}

/** A style's colours by role, for a picture of it that must not put one role's colour in another's place. */
export function variationColors(tokens: Tokens, variation?: Pick<StyleVariation, 'tokens'>): StyleColors {
  const read = (id: string) => resolve(tokens, variation, id);
  return {
    background: read('color.background'),
    text: read('color.text'),
    brand: read('color.brand'),
    accent: read('color.accent'),
    onBrand: read('color.on-brand')
  };
}

/** The CSS stack a style sets its headings in: the theme's `font.display`, with the variation's laid over it. */
export function variationHeadingStack(tokens: Tokens, variation?: Pick<StyleVariation, 'tokens'>): string | undefined {
  return resolve(tokens, variation, 'font.display')?.trim() || undefined;
}

/** A font a style sets some of its text in: what for, the font's name as a person reads it, and its CSS stack. */
export interface StyleFont {
  role: 'display' | 'body' | 'both';
  name: string;
  stack: string;
}

/**
 * The fonts a style sets headings (`display`) and text (`body`) in: the theme's tokens with the variation's laid over
 * them, each named as the theme's fonts name it (matched by its stack, else its first family, case ignored), else by
 * that family. One font for both is one entry,
 * `both`.
 */
export function variationFonts(
  tokens: Tokens,
  fonts: readonly Pick<PackFont, 'family' | 'name' | 'stack'>[],
  variation?: Pick<StyleVariation, 'tokens'>
): StyleFont[] {
  const read = (role: 'display' | 'body'): StyleFont | null => {
    const stack = resolve(tokens, variation, `font.${role}`);
    if (!stack?.trim()) return null;
    const first = fontFamilies(stack)[0];
    if (!first) return null;
    const key = familyKey(first);
    const font = fonts.find((f) => f.stack === stack) ?? fonts.find((f) => familyKey(f.family) === key || familyKey(f.name) === key);
    return { role, name: font?.name ?? first, stack };
  };
  const display = read('display');
  const body = read('body');
  if (display && body && display.name === body.name) return [{ ...body, role: 'both' }];
  return [display, body].filter((f): f is StyleFont => !!f);
}

import type { StyleVariation } from '@catalogue/content';

type Tokens = readonly { id: string; value: unknown }[];

/** A token's value with the variation over the theme, following `{ token }` references a few steps. */
function resolve(tokens: Tokens, variation: { tokens: Record<string, unknown> } | undefined, id: string, depth = 0): string | undefined {
  const v = variation && Object.hasOwn(variation.tokens, id) ? variation.tokens[id] : tokens.find((t) => t.id === id)?.value;
  if (typeof v === 'string') return v;
  const ref = v && typeof v === 'object' ? (v as { token?: unknown }).token : undefined;
  return typeof ref === 'string' && depth < 16 ? resolve(tokens, variation, ref, depth + 1) : undefined;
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
    '--site-on-inverse': read('color.on-inverse')
  };
  return Object.fromEntries(Object.entries(vars).filter(([, v]) => v)) as Record<string, string>;
}

/** The three swatches a style shows in its picker: surface, ink and accent. */
export function variationSwatches(tokens: Tokens, variation?: Pick<StyleVariation, 'tokens'>): string[] {
  const read = (id: string) => {
    return resolve(tokens, variation, id);
  };
  return [read('color.background'), read('color.text'), read('color.accent') ?? read('color.brand')].filter((c): c is string => !!c);
}

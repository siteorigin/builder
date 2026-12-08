import type { TokensDoc } from './types';

/**
 * The style variation the site's styles start from (TokensDoc.variation), when the record is whole. A record written
 * by hand that is not one is no start at all: the site's styles are counted from the theme's, and it is said in
 * validation.
 */
export function recordedVariation(tokens: Pick<TokensDoc, 'variation'>): TokensDoc['variation'] {
  const v = tokens.variation as unknown;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const { id, name, tokens: values } = v as Record<string, unknown>;
  if (typeof id !== 'string' || typeof name !== 'string' || !values || typeof values !== 'object' || Array.isArray(values))
    return undefined;
  return Object.values(values).every(isValue) ? tokens.variation : undefined;
}

/** The keys a text style's value has (TextStyleValue). */
const TEXT_KEYS = new Set(['family', 'size', 'lineHeight', 'weight', 'tracking', 'transform', 'features', 'variations']);

/** A style value as the site's styles hold one: a literal, a `{ token }` link, or a text style's metrics. */
function isValue(v: unknown): boolean {
  if (typeof v === 'string') return true;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  if ('token' in v) return Object.keys(v).length === 1 && typeof (v as { token: unknown }).token === 'string';
  // A text style: its own keys only, each a literal, or (its family) a link.
  const entries = Object.entries(v);
  return (
    entries.length > 0 &&
    entries.every(
      ([k, m]) =>
        TEXT_KEYS.has(k) &&
        (typeof m === 'string' ||
          (typeof m === 'number' && Number.isFinite(m)) ||
          (k === 'family' && !!m && typeof m === 'object' && isValue(m) && 'token' in m))
    )
  );
}

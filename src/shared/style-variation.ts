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
  return tokens.variation;
}

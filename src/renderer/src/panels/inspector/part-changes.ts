import type { ResponsiveStyles } from '@shared/types';

/** Style changes per part of a placement: only the parts that carry any, so the Part menu can mark them. */
export function partChangeCounts(
  partIds: readonly string[],
  overrides: Record<string, ResponsiveStyles | undefined> | undefined
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const id of partIds) {
    const n = Object.values(overrides?.[id] ?? {}).reduce((a, sc) => a + Object.keys(sc ?? {}).length, 0);
    if (n) out[id] = n;
  }
  return out;
}

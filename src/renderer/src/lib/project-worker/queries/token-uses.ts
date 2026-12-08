import { cssVarTexts, darkBlocksKeep, literalTokenUses, tokenPropUsageCounts, tokenUsageCounts, type TokenUsePlaces } from '@engine/tokens';
import type { ProjectState } from '@shared/types';
import { projectQuery } from '../protocol';

/**
 * Where the project links to each site style (engine/tokens.ts tokenUsePlaces), for Site styles' "Set directly in this
 * project" (#4301): a walk of every page, shared part and component, worked out away from the editor's thread.
 */
export const tokenUsePlacesQuery = projectQuery<void, Map<string, TokenUsePlaces>>('token-use-places');

/** How the project uses each style, as Site styles' list of the project's own styles counts it. */
export interface TokenUsage {
  /** Links to each style (tokenUsageCounts). */
  counts: Record<string, number>;
  /** Of those, the ones token properties hold, which can only move to another style (tokenPropUsageCounts). */
  props: Record<string, number>;
  /** Places CSS text names each of the project's own styles' variables (literalTokenUses), by style. */
  written: Record<string, string[]>;
  /**
   * The project's own colours in use whose value cannot be kept where they are used, as Remove offers it: set directly
   * where the dark palette gives them another value (darkBlocksKeep).
   */
  darkBlocked: string[];
}

/** How much the project uses each style (#4301), worked out away from the editor's thread. */
export const tokenUsageQuery = projectQuery<void, TokenUsage>('token-usage');

/** The project's use of each style, as the worker answers `tokenUsageQuery`: also the editor's answer while it has none. */
export function tokenUsage(state: ProjectState): TokenUsage {
  // Only the project's own styles can be removed, so only theirs are looked for in CSS text.
  const texts = cssVarTexts(state);
  const counts = tokenUsageCounts(state);
  return {
    counts,
    props: tokenPropUsageCounts(state),
    written: Object.fromEntries(state.tokens.custom.map((c) => [c.id, literalTokenUses(state, c.id, texts)])),
    darkBlocked: state.tokens.custom.filter((c) => counts[c.id] && darkBlocksKeep(state, c)).map((c) => c.id)
  };
}

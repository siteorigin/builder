import {
  cssVarTexts,
  darkBlocksKeep,
  forEachElementDefaultRef,
  forEachTokenRef,
  literalTokenUses,
  tokenPropUsageCounts,
  tokenUsePlaces,
  type TokenUsePlaces
} from '@engine/tokens';
import type { ProjectState, TokenDef } from '@shared/types';
import { projectQuery } from '../protocol';
import { textStyleReachSteps, type TextStyleReach } from './text-style-reach';

/** How the project uses each site style, as Site styles names and counts it. */
export interface TokenUsage {
  /** Where the project links to each style (tokenUsePlaces), for "Set directly in this project" and Remove. */
  places: Map<string, TokenUsePlaces>;
  /** Links to each style (tokenUsageCounts). */
  counts: Record<string, number>;
  /**
   * Of those, the ones token properties and the site's element defaults (#5386) hold, which can only move to another
   * style (tokenPropUsageCounts, forEachElementDefaultRef).
   */
  props: Record<string, number>;
  /** Places CSS text names each of the project's own styles' variables (literalTokenUses), by style. */
  written: Record<string, string[]>;
  /**
   * The project's own colours in use whose value cannot be kept where they are used, as Remove offers it: set directly
   * where the dark palette gives them another value (darkBlocksKeep).
   */
  darkBlocked: string[];
  /** Which sections can read each text style, and where they show (#6934), by style. */
  textReach: Record<string, TextStyleReach>;
}

/**
 * How the project uses each style (#4301): walks of every page, shared part and component, worked out by the project
 * worker away from the editor's thread, as one answer so the counts and the places they name are always one state's.
 */
export const tokenUsageQuery = projectQuery<void, TokenUsage>('token-usage');

/** `tokenUsage`, a walk at a time: the worker lets a change or a cancel in between them. */
export function* tokenUsageSteps(state: ProjectState): Generator<void, TokenUsage, void> {
  const places = tokenUsePlaces(state);
  yield;
  // The links counted (tokenUsageCounts) and the styles set directly (darkBlocksKeep's), from one walk.
  const counts: Record<string, number> = {};
  const direct = new Set<string>();
  forEachTokenRef(state, (id, site) => {
    if (site.start) return;
    counts[id] = (counts[id] ?? 0) + 1;
    if (site.kind === 'style') direct.add(id);
  });
  yield;
  const props = tokenPropUsageCounts(state);
  forEachElementDefaultRef(state, (id) => (props[id] = (props[id] ?? 0) + 1));
  yield;
  // Only the project's own styles can be removed, so only theirs are looked for in CSS text.
  const texts = cssVarTexts(state);
  const written: Record<string, string[]> = {};
  for (const c of state.tokens.custom) {
    yield;
    written[c.id] = literalTokenUses(state, c.id, texts);
  }
  const textReach = yield* textStyleReachSteps(state);
  return {
    places,
    counts,
    props,
    written,
    darkBlocked: state.tokens.custom.filter((c) => counts[c.id] && darkBlocksKeep(state, c, direct)).map((c) => c.id),
    textReach
  };
}

/** The project's use of each style, as the worker answers `tokenUsageQuery`, worked out at once. */
export function tokenUsage(state: ProjectState): TokenUsage {
  const steps = tokenUsageSteps(state);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/**
 * The project's own styles nothing uses (#5307): no page, shared part, component, style or component property links to
 * it (forEachTokenRef, as `counts` has it), and no CSS text names its variable (`written`). Removing one changes nothing
 * the site shows; what an element only started with (an entrance's first frame) keeps the value it had, as Remove keeps
 * it. In the order Site styles lists them.
 */
export function unusedStyles(state: ProjectState, usage: Pick<TokenUsage, 'counts' | 'written'>): TokenDef[] {
  return state.tokens.custom.filter((t) => !usage.counts[t.id] && !usage.written[t.id]?.length);
}

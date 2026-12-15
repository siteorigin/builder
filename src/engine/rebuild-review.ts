/**
 * What a theme's code section declares about Make it my own (#6330, docs/themes.md "Make it my own"): that someone
 * read its implementation and found that a managed design can reproduce it, or why one can't (`rebuildReview`, in the
 * section's manifest). The declaration names the implementation that was read by its hash, so the decision travels with
 * each release that ships that implementation, under any version, and ends with the first one that changes it.
 *
 * Nothing here grants the feature: a declaration counts only on a definition that is exactly one a first-party release
 * ships (theme-rebuild.ts).
 */
import type { ComponentDefinition } from '@shared/types';
import { orderlessJson } from '@shared/orderless-json';
import { sha256Hex } from '@shared/sha256';
import { definitionKeepsOrder } from './shipped-copy';

/** The longest reason a declaration gives, in characters: one sentence, read after the section's name. */
export const REBUILD_REASON_MAX = 200;

/**
 * What a definition says that is not its implementation: whose it is, how it is listed, and the review itself. All the
 * rest counts, a field added later included, so a review never outlives a change no one looked at.
 */
const NOT_IMPLEMENTATION: ReadonlySet<string> = new Set<keyof ComponentDefinition>([
  'schemaVersion',
  'id',
  'name',
  'description',
  'tags',
  'icon',
  'license',
  'provenance',
  'examples',
  'fullListingOnly',
  'rebuildReview'
]);

/**
 * The SHA-256 of a section's implementation: its code and its contract (properties, parts, slots, variants and what it
 * declares about its code), the same whatever theme and version ship it and however its keys were written.
 */
export function rebuildImplementation(def: ComponentDefinition): string {
  const counted = Object.fromEntries(Object.entries(def).filter(([key]) => !NOT_IMPLEMENTATION.has(key)));
  return sha256Hex(orderlessJson(counted, definitionKeepsOrder));
}

/** What a section's own declaration says of the implementation beside it. */
export type RebuildVerdict =
  /** Read, and a managed design can reproduce it. */
  | { state: 'offered' }
  /** Read, and one can't: `reason` follows the section's name. */
  | { state: 'refused'; reason: string }
  /** The implementation is not the one that was read. */
  | { state: 'stale' }
  /** No one has said. */
  | { state: 'unreviewed' };

/** What `def` declares, held to the implementation `def` has now. A declaration the loader would refuse says nothing. */
export function declaredVerdict(def: ComponentDefinition): RebuildVerdict {
  const review = def.rebuildReview;
  if (!review || rebuildReviewProblems(def).length) return { state: 'unreviewed' };
  if (review.implementation !== rebuildImplementation(def)) return { state: 'stale' };
  return review.refused === undefined ? { state: 'offered' } : { state: 'refused', reason: review.refused };
}

/**
 * Every problem with a definition's `rebuildReview`, as written. One whose implementation changed since is no problem
 * here: the theme still loads, and the section is simply not offered until it is read again (scripts/check-rebuild.ts).
 */
export function rebuildReviewProblems(def: Pick<ComponentDefinition, 'kind' | 'dependencies'> & { rebuildReview?: unknown }): string[] {
  const review = def.rebuildReview;
  if (review === undefined) return [];
  if (def.kind !== 'code') return ['only a code component declares rebuildReview; a managed design is duplicated instead.'];
  // The hash reads this section alone, so a change to what it depends on would go unseen.
  if (def.dependencies?.length) return ['a section that depends on other components can’t declare rebuildReview.'];
  if (!review || typeof review !== 'object' || Array.isArray(review)) return ['rebuildReview must name the implementation it reviewed.'];
  const { implementation, refused, ...rest } = review as Record<string, unknown>;
  const out: string[] = [];
  if (typeof implementation !== 'string' || !/^[0-9a-f]{64}$/.test(implementation))
    out.push('rebuildReview.implementation must be the SHA-256 npm run check:rebuild prints for the section.');
  if (
    refused !== undefined &&
    (typeof refused !== 'string' || !refused.trim() || refused.length > REBUILD_REASON_MAX || /[\r\n]/.test(refused))
  )
    out.push(`rebuildReview.refused must be one line of at most ${REBUILD_REASON_MAX} characters, read after the section’s name.`);
  const extra = Object.keys(rest);
  if (extra.length) out.push(`rebuildReview has no “${extra[0].slice(0, 60)}”.`);
  return out;
}

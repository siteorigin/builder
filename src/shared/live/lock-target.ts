import type { ElementTarget } from './messages';
import type { LockHolder } from './element-locks';

/**
 * The element a lock is on, as one string: the node in its owner, or for anything inside a component placed there (one
 * of its parts, an item of one of its lists, a node of its design) the placement, since every change to any of those is
 * written to the placement, and its Inspector reaches each of its parts. A header or footer element is the same one on
 * every page it shows on. IDs may hold any character, so it is JSON, never joined with a separator.
 */
export function lockKey(ref: ElementTarget): string {
  return JSON.stringify([ref.owner.kind, ref.owner.id, ref.instancePath[0] ?? ref.nodeId]);
}

/** The name the editor shows for who edits an element. */
export const holderName = (who: LockHolder): string => (who.kind === 'host' ? 'The host' : who.displayName);

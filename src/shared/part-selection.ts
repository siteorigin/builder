import type { ComponentDefinition } from './types';

/**
 * Whether a selection inside a placement of `def` is the whole placement rather than one of its parts (#2739): a code
 * component's root part, or the first top-level node of a managed design. A selection inside a component placed in
 * this one is always a part. The agent limits a run to the part (agent/scope.ts), and the chat names it by the same test.
 */
export function selectsWholePlacement(
  def: ComponentDefinition,
  part: { regionNodeId: string; partId?: string; nested?: boolean }
): boolean {
  if (part.nested) return false;
  return def.tree ? def.tree.rootIds[0] === part.regionNodeId : part.partId === 'root';
}

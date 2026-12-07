import type { NodeTree, OwnerRef, ProjectState } from '@shared/types';
import { variantOptions } from '@shared/variants';
import { childLists, instancesOf, subtreeIds } from '@engine/tree';

/** What `nodeId` of `tree` holds directly, in order: a container's children, or what a placement's slots hold. */
export function heldItems(tree: NodeTree, nodeId: string): string[] {
  const node = Object.hasOwn(tree.nodes, nodeId) ? tree.nodes[nodeId] : undefined;
  return node ? childLists(node).flatMap((l) => l.ids) : [];
}

/**
 * What Ungroup keeps in a placement's place (node.removeKeepContent): what the slots its component declares hold, in
 * the order it declares them, none when they hold nothing. Null when `nodeId` is not a placement with slots of its own
 * (a container, which Ungroup takes apart by node.unwrap, or a component in the shared header or footer). What the
 * component's own design shows is not the placement's to keep: it goes with it, and stays in the library.
 */
export function keptByUngroup(state: ProjectState, tree: NodeTree, nodeId: string): string[] | null {
  const node = Object.hasOwn(tree.nodes, nodeId) ? tree.nodes[nodeId] : undefined;
  if (node?.kind !== 'instance') return null;
  const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  const declared = Object.keys(def?.slots ?? {});
  if (!def || def.category === 'shell' || !declared.length) return null;
  return declared.flatMap((slot) => {
    const ids = node.slots?.[slot];
    return Array.isArray(ids) ? ids : [];
  });
}

/**
 * Everything deleting `nodeId` of `owner` takes with it, as it stands now: its nodes and, in a component's design, the
 * parts naming them, their variant styles, and what each placement of the component sets for those parts. Two reads
 * compare equal only while none of it has changed, so a deletion planned again goes ahead only on what was chosen.
 */
export function removalKey(state: ProjectState, owner: OwnerRef, tree: NodeTree, nodeId: string): string {
  const ids = subtreeIds(tree, nodeId);
  const def = owner.kind === 'component' && Object.hasOwn(state.components, owner.id) ? state.components[owner.id] : undefined;
  if (!def) return JSON.stringify(ids.map((id) => tree.nodes[id]));
  const removed = new Set(ids);
  const parts = Object.entries(def.parts).filter(([pid, p]) => pid !== 'root' && removed.has(p.nodeId));
  // Only what is set on what goes: an option or a placement setting nothing there is not part of what it takes.
  const variants = variantOptions(def).flatMap(({ axis, id, option }) => {
    const styled = ids.filter((n) => option.styles?.[n] !== undefined).map((n) => [n, option.styles![n]]);
    return styled.length ? [[axis, id, styled]] : [];
  });
  const set = instancesOf(state, def.id).flatMap(({ owner: at, node }) => {
    const own = parts
      .filter(([pid]) => node.overrides?.[pid] !== undefined || node.itemOverrides?.[pid] !== undefined)
      .map(([pid]) => [pid, node.overrides?.[pid] ?? null, node.itemOverrides?.[pid] ?? null]);
    return own.length ? [[at.kind, at.id, node.id, own]] : [];
  });
  return JSON.stringify([ids.map((id) => tree.nodes[id]), parts, variants, set]);
}

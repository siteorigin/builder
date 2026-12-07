/**
 * A move dropped on the canvas, shown on the page in its new place before its save reaches the page (#4507): the lists
 * it leaves and lands in, by which the page's bridge (src/runtime/bridge/move-preview.js) places a copy of the element
 * where the page will render it once saved.
 */
import { findParent } from '@engine/tree';
import type { EditOperation } from '@shared/ops';
import { slotChildren, slotFallback, type NodeTree, type ProjectState } from '@shared/types';

export type NodeMove = Extract<EditOperation, { type: 'node.move' }>;

/** What holds a list: a node, and for a placement, the slot by name. */
export interface ListHolder {
  nodeId: string;
  slot?: string;
}

export interface MoveLists {
  /** The list the node lands in as it reads once the move is saved, the node at `at`. */
  to: string[];
  at: number;
  /** The list it leaves, without it, when that is another one. */
  from?: string[];
  /** What holds the list it lands in, and the one it leaves: null for the owner's top level. */
  into: ListHolder | null;
  out: ListHolder | null;
}

/** The list a move into `parentId` (a placement's `slot`) puts the node in, as node.move finds it; null where it refuses. */
function destination(
  state: ProjectState,
  tree: NodeTree,
  parentId: string | null,
  slot: string | undefined
): { list: string[]; slot?: string } | null {
  if (parentId === null) return { list: tree.rootIds };
  const parent = Object.hasOwn(tree.nodes, parentId) ? tree.nodes[parentId] : undefined;
  if (!parent) return null;
  if (parent.kind === 'element' || parent.kind === 'repeat') return slot === undefined ? { list: parent.children } : null;
  if (parent.kind === 'slot') return slot === undefined ? { list: slotFallback(parent) } : null;
  if (parent.kind !== 'instance') return null;
  const def = Object.hasOwn(state.components, parent.definitionId) ? state.components[parent.definitionId] : undefined;
  // Unnamed, a placement's first slot, as node.move takes it.
  const name = slot ?? Object.keys(def?.slots ?? {})[0];
  return name === undefined ? null : { list: slotChildren(parent, name), slot: name };
}

/**
 * The lists `op` moves its node between, read from the project before it is saved: null when it names no node of
 * `tree` or a place that holds no list.
 */
export function moveLists(
  state: ProjectState,
  tree: NodeTree,
  op: Pick<NodeMove, 'nodeId' | 'parentId' | 'slot' | 'index'>
): MoveLists | null {
  const info = findParent(tree, op.nodeId);
  const dest = destination(state, tree, op.parentId ?? null, op.slot);
  if (!info || !dest) return null;
  // Taken out of its list, then put in at the index, as node.move does.
  const to = dest.list.filter((id) => id !== op.nodeId);
  const at = Math.min(op.index, to.length);
  to.splice(at, 0, op.nodeId);
  const holder = (nodeId: string | null, slot: string | undefined): ListHolder | null =>
    nodeId === null ? null : { nodeId, ...(slot !== undefined ? { slot } : {}) };
  return {
    to,
    at,
    ...(dest.list === info.list ? {} : { from: info.list.filter((id) => id !== op.nodeId) }),
    into: holder(op.parentId ?? null, dest.slot),
    out: holder(info.parentId, info.slot)
  };
}

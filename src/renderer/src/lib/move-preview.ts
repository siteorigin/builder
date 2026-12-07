/**
 * A move dropped on the canvas, shown on the page in its new place before its save reaches the page (#4507): the lists
 * it leaves and lands in, by which the page's bridge (src/runtime/bridge/move-preview.js) places a copy of the element
 * where the page will render it once saved.
 */
import { findParent, subtreeIds } from '@engine/tree';
import type { ApplyResult, EditOperation } from '@shared/ops';
import type { BridgeDesc } from '@shared/model';
import { slotChildren, slotFallback, type NodeTree, type ProjectState } from '@shared/types';

export type NodeMove = Extract<EditOperation, { type: 'node.move' }>;

/** How long the page shows a move at most when its save is never handed to it (MOVE_SHOW_MS in the bridge's move-preview.js). */
export const MOVE_SHOW_MS = 15000;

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

/**
 * The list a move into `parentId` (a placement's `slot`) puts the node in, as node.move finds it (insertionList in
 * engine/apply-nodes.ts); null where it refuses.
 */
function destination(
  state: ProjectState,
  tree: NodeTree,
  parentId: string | null,
  slot: string | undefined
): { list: string[]; slot?: string } | null {
  if (!parentId) return { list: tree.rootIds };
  const parent = Object.hasOwn(tree.nodes, parentId) ? tree.nodes[parentId] : undefined;
  if (!parent) return null;
  if (parent.kind === 'element' || parent.kind === 'repeat') return slot ? null : { list: parent.children };
  if (parent.kind === 'slot') return slot ? null : { list: slotFallback(parent) };
  if (parent.kind !== 'instance') return null;
  const def = Object.hasOwn(state.components, parent.definitionId) ? state.components[parent.definitionId] : undefined;
  // Unnamed, a placement's first slot, as node.move takes it; a name it does not declare, none.
  const slots = Object.keys(def?.slots ?? {});
  const name = slot ?? slots[0];
  return name !== undefined && slots.includes(name) ? { list: slotChildren(parent, name), slot: name } : null;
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
  if (!Number.isSafeInteger(op.index) || op.index < 0 || !Object.hasOwn(tree.nodes, op.nodeId)) return null;
  const parentId = op.parentId || null;
  const info = findParent(tree, op.nodeId);
  const dest = destination(state, tree, parentId, op.slot);
  if (!info || !dest || (parentId !== null && subtreeIds(tree, op.nodeId).includes(parentId))) return null;
  // Taken out of its list at its own place, then put in at the index, as node.move does.
  const from = info.list.slice();
  from.splice(info.index, 1);
  const same = dest.list === info.list;
  const to = same ? from : dest.list.slice();
  const at = Math.min(op.index, to.length);
  to.splice(at, 0, op.nodeId);
  const holder = (nodeId: string | null, slot: string | undefined): ListHolder | null =>
    nodeId === null ? null : { nodeId, ...(slot !== undefined ? { slot } : {}) };
  return {
    to,
    at,
    ...(same ? {} : { from }),
    into: holder(parentId, dest.slot),
    out: holder(info.parentId, info.slot)
  };
}

/** What the page is asked to show for a move (the bridge's `movePreview` message), its id aside. */
export interface MoveShow {
  at: number;
  to: Array<BridgeDesc | null>;
  from?: Array<BridgeDesc | null>;
  into: BridgeDesc | null;
  out: BridgeDesc | null;
}

/**
 * The message that shows `lists` on the page, each node and list holder as `desc` finds it there (a placement's slot
 * by name): null when the page has no element for the moved node, so nothing would be shown.
 */
export function moveShow(lists: MoveLists, nodeId: string, desc: (nodeId: string, slot?: string) => BridgeDesc | null): MoveShow | null {
  if (!desc(nodeId)) return null;
  return {
    at: lists.at,
    to: lists.to.map((n) => desc(n)),
    ...(lists.from ? { from: lists.from.map((n) => desc(n)) } : {}),
    into: lists.into && desc(lists.into.nodeId, lists.into.slot),
    out: lists.out && desc(lists.out.nodeId, lists.out.slot)
  };
}

/**
 * Save a move with the page showing it meanwhile: `show` goes to the page before the save is sent, then the page is
 * told the revision the save made, which it shows the move in, or to put the element back when the save is refused or
 * fails. With no `show`, the move is only saved. Answers as `save` does.
 */
export async function saveShown<R extends Pick<ApplyResult, 'ok' | 'revision'> | null>(
  post: (type: 'movePreview', payload: unknown) => void,
  show: MoveShow | null,
  save: () => Promise<R>,
  id = Math.random().toString(36).slice(2)
): Promise<R> {
  if (show) post('movePreview', { id, ...show });
  let r: R | null = null;
  try {
    r = await save();
    return r;
  } finally {
    if (show) post('movePreview', r?.ok ? { id, handoff: r.revision } : { id, clear: true });
  }
}

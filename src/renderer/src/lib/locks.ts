import type { ElementRef, GraphNode, NodeTree, OwnerRef, ProjectState } from '@shared/types';
import { hasLocks, lockableOwner, lockedAt, lockedInside, parentMap } from '@engine/locks';
import { displayName } from '@engine/tree';
import { applyOps, getState, toast } from '../store';
import { editLabel } from './edit-label';
import { treeFor } from '@shared/model';
import { contentMode } from './content-mode';
import { isRemoteShell } from './remote-session';

/**
 * Locked sections and elements in the editor (#2404): what a selection's lock is, and the one change it takes. The
 * project refuses every other change to locked content (engine/locks.ts); the editor offers none to begin with.
 */

/** What locks a selection: its own lock, or the lock of what it sits in. `own`: the selection is the locked node itself. */
export interface SelectionLock {
  owner: OwnerRef;
  node: GraphNode;
  own: boolean;
}

/** The node a lock is set on for `ref`: a section or element of a page or the shared header or footer, or the placement a part belongs to. */
export function lockTarget(state: ProjectState, ref: ElementRef | null): { owner: OwnerRef; nodeId: string } | null {
  if (!ref || ref.slot !== undefined || !lockableOwner(ref.owner)) return null;
  const nodeId = ref.instancePath[0] ?? ref.nodeId;
  const tree = treeFor(state, ref.owner);
  return tree && Object.hasOwn(tree.nodes, nodeId) ? { owner: ref.owner, nodeId } : null;
}

/** The lock `ref` is under, or null when nothing it sits in is locked. */
export function selectionLock(state: ProjectState, ref: ElementRef | null): SelectionLock | null {
  const t = lockTarget(state, ref);
  const tree = t ? treeFor(state, t.owner) : undefined;
  const lock = t && tree ? lockedAt(tree, t.nodeId) : undefined;
  return t && lock ? { owner: t.owner, node: lock, own: lock.id === t.nodeId && !ref!.instancePath.length } : null;
}

/** Why `ref` can't be moved, duplicated or deleted because of a lock (in it, or around it), or null. */
export function structuralLockWhy(state: ProjectState, ref: ElementRef | null): string | null {
  const t = lockTarget(state, ref);
  const tree = t ? treeFor(state, t.owner) : undefined;
  if (!t || !tree) return null;
  const lock = lockedAt(tree, t.nodeId);
  const name = (n: GraphNode) => `“${displayName(state, n)}”`;
  if (lock)
    return lock.id === t.nodeId
      ? `${name(lock)} is locked. Unlock it to change it.`
      : `This is inside ${name(lock)}, which is locked. Unlock ${name(lock)} to change it.`;
  const inside = lockedInside(tree, t.nodeId);
  return inside ? `This holds ${name(inside)}, which is locked. Unlock ${name(inside)} first.` : null;
}

/** Say why the selection can't be changed when a lock is the reason; true when it said so. */
export function saidLocked(ref: ElementRef | null = getState().selection): boolean {
  const st = getState().snapshot?.state;
  const why = st ? structuralLockWhy(st, ref) : null;
  if (why) toast(why, 'error');
  return !!why;
}

/** Lock or unlock a section or element, as one change Undo takes back. */
export async function setLocked(owner: OwnerRef, nodeId: string, locked: boolean): Promise<boolean> {
  const snap = getState().snapshot;
  if (!snap) return false;
  const r = await applyOps(
    [{ type: 'node.setLocked', owner, nodeId, locked }],
    editLabel(snap.state, locked ? 'Lock' : 'Unlock', { owner, instancePath: [], nodeId }),
    undefined,
    snap.revision
  );
  return !!r;
}

/**
 * The Lock or Unlock command for `ref`, as menus offer it, or null where there is nothing to lock (a component's design,
 * a slot), the project can't be changed (read-only, a live session's guest) or Content mode protects the design. Inside
 * a locked section, it unlocks that section, by name.
 */
export function lockCommand(
  state: ProjectState,
  ref: ElementRef | null
): { label: string; locked: boolean; run: () => Promise<boolean> } | null {
  const snap = getState().snapshot;
  if (!snap || snap.readOnly || contentMode(snap) || isRemoteShell(getState())) return null;
  const lock = selectionLock(state, ref);
  if (lock)
    return {
      label: lock.own ? 'Unlock' : `Unlock “${displayName(state, lock.node)}”`,
      locked: true,
      run: () => setLocked(lock.owner, lock.node.id, false)
    };
  const t = lockTarget(state, ref);
  return t ? { label: 'Lock', locked: false, run: () => setLocked(t.owner, t.nodeId, true) } : null;
}

/** A tree's locks as its rows read them, worked out once per tree object: what is locked, by its own lock or one it sits in, and what holds a lock. */
export interface TreeLocks {
  /** Locked itself, or inside a locked node. */
  locked: ReadonlySet<string>;
  /** Holds a locked node (an ancestor of one). */
  holds: ReadonlySet<string>;
}
const NO_LOCKS: TreeLocks = { locked: new Set(), holds: new Set() };
const treeLockCache = new WeakMap<NodeTree, TreeLocks>();

export function treeLocks(tree: NodeTree | undefined): TreeLocks {
  if (!tree || !hasLocks(tree)) return NO_LOCKS;
  const known = treeLockCache.get(tree);
  if (known) return known;
  const up = parentMap(tree);
  const locked = new Set<string>();
  const holds = new Set<string>();
  for (const id of Object.keys(tree.nodes)) {
    if (lockedAt(tree, id, up)) locked.add(id);
    if (tree.nodes[id].locked !== true) continue;
    const seen = new Set<string>([id]);
    for (let p = up.get(id); p && !seen.has(p); p = up.get(p)) {
      seen.add(p);
      holds.add(p);
    }
  }
  const out = { locked, holds };
  treeLockCache.set(tree, out);
  return out;
}

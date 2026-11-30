import type { GraphNode, NodeTree, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { shellLanguage, shellLanguageMark } from '@shared/shell-languages';
import { childLists, displayName, fail, getTree } from './tree';

/**
 * Locked sections and elements (#2404): a node of a page or the shared header or footer its author protected. Nothing
 * may change, move or delete it, or anything inside it, until node.setLocked unlocks it. Changes the whole site takes
 * (site styles, a component's design, a library image replaced everywhere) still reach it: a lock protects what the node
 * itself holds and where it sits, not what it shares with the rest of the site.
 */

/** The owners whose nodes can be locked: the content of pages and of the shared header and footer. */
export const lockableOwner = (owner: OwnerRef): boolean => owner.kind === 'page' || owner.kind === 'shell';

/** Whether any node of the tree is locked: most trees have none, and need no walk. */
export function hasLocks(tree: NodeTree | undefined): boolean {
  if (!tree) return false;
  for (const n of Object.values(tree.nodes)) if (n.locked === true) return true;
  return false;
}

/** Each node's parent by ID (null for a top-level node), in one walk of the tree. */
export function parentMap(tree: NodeTree): Map<string, string | null> {
  const up = new Map<string, string | null>();
  for (const id of tree.rootIds) up.set(id, null);
  for (const n of Object.values(tree.nodes)) for (const cl of childLists(n)) for (const c of cl.ids) if (!up.has(c)) up.set(c, n.id);
  return up;
}

/** The locked node that protects `nodeId`: the node itself, or the nearest locked node it sits inside. */
export function lockedAt(tree: NodeTree, nodeId: string, up: Map<string, string | null> = parentMap(tree)): GraphNode | undefined {
  const seen = new Set<string>();
  for (let id: string | null | undefined = nodeId; id && !seen.has(id); id = up.get(id)) {
    seen.add(id);
    const n = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
    if (n?.locked === true) return n;
  }
  return undefined;
}

/** A locked node inside `nodeId`'s content (not the node itself), when there is one. */
export function lockedInside(tree: NodeTree, nodeId: string): GraphNode | undefined {
  const seen = new Set<string>([nodeId]);
  const stack = (Object.hasOwn(tree.nodes, nodeId) ? childLists(tree.nodes[nodeId]) : []).flatMap((cl) => cl.ids);
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id) || !Object.hasOwn(tree.nodes, id)) continue;
    seen.add(id);
    const n = tree.nodes[id];
    if (n.locked === true) return n;
    for (const cl of childLists(n)) stack.push(...cl.ids);
  }
  return undefined;
}

/** The message a change refused by a lock gives, naming the node it would have changed and the lock that protects it. */
function lockedMessage(state: ProjectState, target: GraphNode, lock: GraphNode, inside: 'in' | 'holds'): string {
  const lockName = `“${displayName(state, lock)}”`;
  if (lock.id === target.id) return `${lockName} is locked. Unlock it to change it.`;
  const name = `“${displayName(state, target)}”`;
  return inside === 'in' ? `${name} is inside ${lockName}, which is locked. Unlock ${lockName} to change it.` : `${name} holds ${lockName}, which is locked. Unlock ${lockName} first.`;
}

const refuse = (state: ProjectState, owner: OwnerRef, target: GraphNode, lock: GraphNode, inside: 'in' | 'holds'): never =>
  fail(lockedMessage(state, target, lock, inside), { owner, nodeId: lock.id, locked: true });

/** The tree of an owner the lock check reads, or none when it has no locks (or the owner is not there: the edit says so). */
function lockedTree(state: ProjectState, owner: OwnerRef | undefined): NodeTree | undefined {
  if (!owner || !lockableOwner(owner)) return undefined;
  let tree: NodeTree | undefined;
  try {
    tree = getTree(state, owner);
  } catch {
    return undefined;
  }
  return hasLocks(tree) ? tree : undefined;
}

/**
 * Refuse an operation that would change a locked node or anything inside it. Read against the state as the operation
 * finds it, so a batch that unlocks a node may then change it, and one that locks it may not.
 */
export function refuseLocked(state: ProjectState, op: EditOperation): void {
  /** The node itself is changed: it, or what it sits in, must not be locked. */
  const changes = (owner: OwnerRef, nodeId: string, tree = lockedTree(state, owner)) => {
    if (!tree || !Object.hasOwn(tree.nodes, nodeId)) return;
    const lock = lockedAt(tree, nodeId);
    if (lock) refuse(state, owner, tree.nodes[nodeId], lock, 'in');
  };
  /** The node and everything inside it is taken apart, replaced or moved: no lock in or around it. */
  const replaces = (owner: OwnerRef, nodeId: string) => {
    const tree = lockedTree(state, owner);
    if (!tree || !Object.hasOwn(tree.nodes, nodeId)) return;
    changes(owner, nodeId, tree);
    const lock = lockedInside(tree, nodeId);
    if (lock) refuse(state, owner, tree.nodes[nodeId], lock, 'holds');
  };
  /** Something is put into the node's content: the node, or what it sits in, must not be locked. The top level of a page always takes it. */
  const receives = (owner: OwnerRef, parentId: string | null | undefined) => {
    if (parentId) changes(owner, parentId);
  };
  switch (op.type) {
    case 'node.rename':
    case 'node.setStyle':
    case 'node.resetStyles':
    case 'node.setContent':
    case 'node.setBinding':
    case 'node.setStateAction':
    case 'node.setRepeatSource':
    case 'instance.setProp':
    case 'instance.setListSource':
    case 'instance.listInsert':
    case 'instance.listRemove':
    case 'instance.listMove':
    case 'instance.editTable':
    case 'instance.setVariant':
    case 'component.makeUnique':
      return changes(op.owner, op.nodeId);
    case 'node.remove':
    case 'node.removeKeepContent':
    case 'instance.swapComponent':
    case 'component.createFromNode':
    case 'component.detachInstance':
    case 'component.convertToCode':
      return replaces(op.owner, op.nodeId);
    case 'node.move':
      replaces(op.owner, op.nodeId);
      return receives(op.owner, op.parentId);
    case 'node.wrap':
    case 'node.unwrap':
      for (const id of op.nodeIds) replaces(op.owner, id);
      return;
    case 'node.insert':
      return receives(op.owner, op.parentId);
    case 'node.duplicate': {
      // The copy is the author's to change; it goes beside the original, into what holds it.
      const tree = lockedTree(state, op.owner);
      if (tree && Object.hasOwn(tree.nodes, op.nodeId)) receives(op.owner, parentMap(tree).get(op.nodeId));
      return;
    }
    case 'node.copy':
    case 'node.paste':
      return receives(op.toOwner, op.parentId);
    case 'page.remove': {
      const tree = lockedTree(state, { kind: 'page', id: op.pageId });
      const lock = tree && Object.values(tree.nodes).find((n) => n.locked === true);
      if (lock) fail(`“${displayName(state, lock)}” on this page is locked. Unlock it before deleting the page.`, { owner: { kind: 'page', id: op.pageId }, nodeId: lock.id, locked: true });
      return;
    }
    case 'shell.unlocalize': {
      const owner: OwnerRef = { kind: 'shell', id: op.part };
      const tree = lockedTree(state, owner);
      const language = shellLanguageMark(op.language);
      for (const id of tree ? tree.rootIds.filter((r) => shellLanguage(tree.nodes[r]) === language) : []) replaces(owner, id);
      return;
    }
    case 'asset.replace':
      // Every use of an image, site-wide, is a change of the library's; one chosen inside a locked node is not.
      for (const use of op.uses ?? []) if (use.kind === 'node') changes(use.owner, use.nodeId);
      return;
    case 'component.fork':
      for (const p of op.placements ?? []) changes(p.owner, p.nodeId);
      return;
  }
}

/** What a lock protects of a node: where it sits, and it with everything inside it, as stored. */
function protectedView(tree: NodeTree | undefined, nodeId: string): string | null {
  if (!tree || !Object.hasOwn(tree.nodes, nodeId)) return null;
  const up = parentMap(tree);
  const parent = up.get(nodeId);
  const list = parent === undefined ? undefined : parent === null ? tree.rootIds : childLists(tree.nodes[parent]).find((cl) => cl.ids.includes(nodeId));
  const ids: string[] = [];
  const walk = (id: string) => {
    if (ids.includes(id) || !Object.hasOwn(tree.nodes, id)) return;
    ids.push(id);
    for (const cl of childLists(tree.nodes[id])) cl.ids.forEach(walk);
  };
  walk(nodeId);
  const slot = list && !Array.isArray(list) ? list.slot : undefined;
  return JSON.stringify({ parent: parent ?? null, slot: slot ?? null, nodes: ids.map((id) => tree.nodes[id]) });
}

/**
 * The first locked node a change of the whole project (a History step) would change, lock, unlock, move or remove,
 * with its name, or null when every node locked before or after it is left as it was. For a step the assistant takes:
 * only the author changes locked content (#2404).
 */
export function lockedChange(before: ProjectState, after: ProjectState): { owner: OwnerRef; nodeId: string; name: string } | null {
  const owners: OwnerRef[] = [
    { kind: 'shell', id: 'header' },
    { kind: 'shell', id: 'footer' },
    ...[...new Set([...Object.keys(before.pages), ...Object.keys(after.pages)])].map((id): OwnerRef => ({ kind: 'page', id }))
  ];
  const treeIn = (state: ProjectState, owner: OwnerRef): NodeTree | undefined =>
    owner.kind === 'shell' ? state.site.shell[owner.id as 'header' | 'footer'] : Object.hasOwn(state.pages, owner.id) ? state.pages[owner.id] : undefined;
  for (const owner of owners) {
    const a = treeIn(before, owner);
    const b = treeIn(after, owner);
    if (a === b || (!hasLocks(a) && !hasLocks(b))) continue;
    const locked = new Set<string>();
    for (const t of [a, b]) for (const n of Object.values(t?.nodes ?? {})) if (n.locked === true) locked.add(n.id);
    for (const id of locked) {
      if (protectedView(a, id) === protectedView(b, id)) continue;
      const n = (a && Object.hasOwn(a.nodes, id) ? a.nodes[id] : undefined) ?? b!.nodes[id];
      return { owner, nodeId: id, name: displayName(before, n) };
    }
  }
  return null;
}

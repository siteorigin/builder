import type { GraphNode, NodeTree, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { shellLanguage, shellLanguageMark } from '@shared/shell-languages';
import { childLists, displayName, fail, getTree } from './tree';
import { peek, unread } from './draft';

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
  return inside === 'in'
    ? `${name} is inside ${lockName}, which is locked. Unlock ${lockName} to change it.`
    : `${name} holds ${lockName}, which is locked. Unlock ${lockName} first.`;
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
    case 'node.setHoverPreset':
    case 'node.setScrollMotion':
    case 'node.setContent':
    case 'node.setBinding':
    case 'node.setStateAction':
    case 'node.setRepeatSource':
    case 'instance.setProp':
    case 'instance.resetProp':
    case 'instance.setListSource':
    case 'instance.setChoiceSource':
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
    case 'pattern.insert':
      return receives(op.owner, op.parentId ?? null);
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
      if (lock)
        fail(`“${displayName(state, lock)}” on this page is locked. Unlock it before deleting the page.`, {
          owner: { kind: 'page', id: op.pageId },
          nodeId: lock.id,
          locked: true
        });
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

/** JSON with every object's keys in order, so the same content always reads the same. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

/**
 * What a lock protects of a node: where it sits (the chain of what holds it, and the slot of each, not its place among
 * its siblings, which may move around it) and it with everything inside it, as stored.
 */
function protectedView(
  tree: NodeTree | undefined,
  nodeId: string,
  up: Map<string, string | null> | undefined = tree && parentMap(tree)
): string | null {
  if (!tree || !up || !Object.hasOwn(tree.nodes, nodeId)) return null;
  const chain: Array<[string | null, string | null]> = [];
  const seen = new Set<string>([nodeId]);
  for (let id = nodeId, parent = up.get(id); parent !== undefined; id = parent!, parent = up.get(id)) {
    const slot = parent === null ? undefined : childLists(tree.nodes[parent]).find((cl) => cl.ids.includes(id))?.slot;
    chain.push([parent, slot ?? null]);
    if (parent === null || seen.has(parent)) break;
    seen.add(parent);
  }
  // By ID, so the order a walk meets them in (a placement's slots) never matters.
  const nodes: Record<string, unknown> = {};
  const walk = (id: string) => {
    if (Object.hasOwn(nodes, id) || !Object.hasOwn(tree.nodes, id)) return;
    nodes[id] = tree.nodes[id];
    for (const cl of childLists(tree.nodes[id])) cl.ids.forEach(walk);
  };
  walk(nodeId);
  return stable({ chain, nodes });
}

/** The locked nodes of a tree in the order the page shows them. */
function lockOrder(tree: NodeTree | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (id: string) => {
    if (!tree || seen.has(id) || !Object.hasOwn(tree.nodes, id)) return;
    seen.add(id);
    if (tree.nodes[id].locked === true) out.push(id);
    // A placement's slots by name: the order its document happens to list them in says nothing.
    for (const cl of childLists(tree.nodes[id]).sort((a, b) => (a.slot ?? '').localeCompare(b.slot ?? ''))) cl.ids.forEach(walk);
  };
  tree?.rootIds.forEach(walk);
  return out;
}

/**
 * The lockable trees of a project, the shared header and footer and each page, read without copying them out of a
 * batch's working copy (engine/draft.ts peek): a tree it never read is the state's own object.
 */
function lockableTrees(state: ProjectState): Array<{ owner: OwnerRef; tree: NodeTree; unread: boolean }> {
  const root = state as unknown as Record<string, unknown>;
  const site = peek(root, 'site') as ProjectState['site'];
  const pages = peek(root, 'pages') as ProjectState['pages'];
  const siteUnread = unread(root, 'site');
  const pagesUnread = unread(root, 'pages');
  return [
    { owner: { kind: 'shell', id: 'header' }, tree: site.shell.header, unread: siteUnread },
    { owner: { kind: 'shell', id: 'footer' }, tree: site.shell.footer, unread: siteUnread },
    ...Object.keys(pages).map((id) => ({
      owner: { kind: 'page', id } as OwnerRef,
      tree: peek(pages, id) as NodeTree,
      unread: pagesUnread || unread(pages, id)
    }))
  ];
}

/**
 * The changes the whole site takes, which reach locked nodes too: site styles, the theme, the library's images, fonts
 * and documents, components' designs and contracts, and the site's own details. A lock protects what the node holds and
 * where it sits, not what it shares with the rest of the site. Every other operation may change a locked node in no
 * way, not even as a consequence (a menu following the pages, a page list losing a deleted page's card).
 */
const SITE_WIDE = new Set<EditOperation['type']>([
  'node.setLocked',
  'token.set',
  'token.setColorScheme',
  'token.setMotion',
  'token.setFontDisplay',
  'token.resetAll',
  'token.create',
  'token.rename',
  'token.remove',
  'token.replace',
  'theme.apply',
  'theme.applyVariation',
  'theme.refresh',
  'asset.add',
  'asset.update',
  'asset.remove',
  'asset.replace',
  'asset.relink',
  'asset.edit',
  'asset.convert',
  'storefront.customize',
  'component.create',
  'component.createCode',
  'component.upsert',
  'component.updateSource',
  'component.rename',
  'component.setInsertAs',
  'component.duplicate',
  'component.fork',
  'component.remove',
  'component.setPropSchema',
  'component.removePropSchema',
  'component.orderProperties',
  'component.setPropDefault',
  'component.setState',
  'component.removeState',
  'component.setPart',
  'component.removePart',
  'component.setVariant',
  'component.removeVariant',
  'component.setSlot',
  'component.removeSlot',
  'component.containerToSlot',
  // A collection's settings and a term's name are the site's (a renamed term keeps every list choosing what it chose).
  'collection.update',
  'collection.renameTerm',
  'site.update',
  'brief.update',
  'task.add',
  'task.update',
  'task.setDone',
  'task.move',
  'task.remove',
  'task.clearCompleted'
]);

/** The locked nodes of a project as an operation finds them, to tell afterwards whether it changed any (refuseLockedDrift). */
export interface LockedViews {
  trees: Array<{ owner: OwnerRef; tree: NodeTree; unread: boolean; views: Array<{ node: GraphNode; view: string }> }>;
}

/**
 * What `op` must leave of the locked nodes, or null when it is a site-wide change or the project has no locks. An edit
 * of a component's own design is one: it reaches every placement, as its contract edits do.
 */
export function lockedViews(state: ProjectState, op: EditOperation): LockedViews | null {
  if (SITE_WIDE.has(op.type) || ('owner' in op && (op.owner as OwnerRef | undefined)?.kind === 'component' && !('toOwner' in op)))
    return null;
  const trees: LockedViews['trees'] = [];
  for (const { owner, tree, unread } of lockableTrees(state)) {
    if (!hasLocks(tree)) continue;
    const up = parentMap(tree);
    const views = Object.values(tree.nodes).flatMap((n) => (n.locked === true ? [{ node: n, view: protectedView(tree, n.id, up)! }] : []));
    trees.push({ owner, tree, unread, views });
  }
  return trees.length ? { trees } : null;
}

/** Refuse an operation that changed, moved or removed a locked node as a consequence of what it was asked to do. */
export function refuseLockedDrift(state: ProjectState, before: LockedViews): void {
  const now = new Map(lockableTrees(state).map((t) => [`${t.owner.kind}:${t.owner.id}`, t]));
  for (const { owner, tree, unread, views } of before.trees) {
    const at = now.get(`${owner.kind}:${owner.id}`);
    // A tree no one has read from the batch's working copy, before or since, is the state's own: nothing in it changed.
    if (unread && at?.unread && at.tree === tree) continue;
    const after = at?.tree;
    const up = after && parentMap(after);
    for (const { node, view } of views)
      if (protectedView(after, node.id, up) !== view)
        fail(`This would change “${displayName(state, node)}”, which is locked. Unlock it first.`, {
          owner,
          nodeId: node.id,
          locked: true
        });
  }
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
    owner.kind === 'shell'
      ? state.site.shell[owner.id as 'header' | 'footer']
      : Object.hasOwn(state.pages, owner.id)
        ? state.pages[owner.id]
        : undefined;
  for (const owner of owners) {
    const a = treeIn(before, owner);
    const b = treeIn(after, owner);
    if (a === b || (!hasLocks(a) && !hasLocks(b))) continue;
    const locked = new Set<string>();
    for (const t of [a, b]) for (const n of Object.values(t?.nodes ?? {})) if (n.locked === true) locked.add(n.id);
    const named = (id: string) => ({
      owner,
      nodeId: id,
      name: displayName(before, (a && Object.hasOwn(a.nodes, id) ? a.nodes[id] : undefined) ?? b!.nodes[id])
    });
    for (const id of locked) if (protectedView(a, id) !== protectedView(b, id)) return named(id);
    // Nor do locked nodes trade places with each other.
    const was = lockOrder(a);
    const is = lockOrder(b);
    const moved = was.find((id, i) => is[i] !== id);
    if (moved) return named(moved);
  }
  return null;
}

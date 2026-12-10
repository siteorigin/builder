/**
 * The conversation switcher's branch tree (#5173): every conversation of the project nested under the one it was
 * forked from (#5166), so a family of branches reads as one hierarchy. Plain functions over the list main gives, so the
 * switcher, its keyboard and its tests all ask the same questions.
 *
 * A fork whose parent was deleted hangs under its nearest ancestor still listed (`lineage.ancestorIds`, nearest first),
 * or starts a tree of its own when none is: it is never lost, and its lineage still says where it came from.
 */
import type { ConversationLineage, ConversationSummary } from '@shared/api';

/** What the tree needs of a conversation. */
export type TreeConversation = Pick<ConversationSummary, 'id' | 'title' | 'createdAt'> & {
  updatedAt?: string;
  lineage?: Pick<ConversationLineage, 'rootId' | 'parentId' | 'ancestorIds'> & { parentDeleted?: true };
};

export interface BranchNode<C extends TreeConversation = TreeConversation> {
  c: C;
  children: BranchNode<C>[];
  /** Every conversation under it, at any depth. */
  descendants: number;
  /** Its newest activity, or its branches' when newer: a tree continued today in any branch is near the top. */
  latest: string;
}

/** A row the switcher shows: a node at its depth, and whether its branches show under it. */
export interface BranchRow<C extends TreeConversation = TreeConversation> {
  node: BranchNode<C>;
  depth: number;
  expanded: boolean;
  /** The ID of the row it is nested under, for Left to step out to. */
  parent: string | null;
}

const activity = (c: TreeConversation) => c.updatedAt ?? c.createdAt;

/**
 * The listed conversation a fork hangs under: its parent when listed, else its nearest ancestor that is, else none.
 * Never itself, and never one of its own branches (a list whose lineage loops is read as having no parent).
 */
function hangsUnder(c: TreeConversation, byId: ReadonlyMap<string, TreeConversation>): string | null {
  const l = c.lineage;
  if (!l) return null;
  for (const id of [l.parentId, ...(Array.isArray(l.ancestorIds) ? l.ancestorIds : [])]) if (id !== c.id && byId.has(id)) return id;
  return null;
}

/**
 * Every conversation as a forest: each tree under the first conversation of its family still listed, trees by their
 * newest activity (newest first), and the branches under each by when they were forked (oldest first), so a family reads
 * in the order it grew. `open`, when the list doesn't have it yet (a new conversation not yet saved), is counted too.
 */
export function branchForest<C extends TreeConversation>(list: readonly C[], open?: C | null): BranchNode<C>[] {
  const all = open && !list.some((c) => c.id === open.id) ? [...list, open] : [...list];
  const byId = new Map(all.map((c) => [c.id, c] as const));
  const under = new Map<string | null, C[]>();
  for (const c of all) {
    const p = hangsUnder(c, byId);
    under.set(p, [...(under.get(p) ?? []), c]);
  }
  const seen = new Set<string>();
  const grow = (c: C): BranchNode<C> => {
    seen.add(c.id);
    const children = (under.get(c.id) ?? [])
      .filter((k) => !seen.has(k.id))
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
      .map(grow);
    const latest = children.reduce((m, k) => (k.latest > m ? k.latest : m), activity(c));
    return { c, children, descendants: children.reduce((n, k) => n + 1 + k.descendants, 0), latest };
  };
  const roots = (under.get(null) ?? []).map(grow);
  // A loop in the lineage leaves its members unreached from any root: each starts a tree of its own.
  for (const c of all) if (!seen.has(c.id)) roots.push(grow(c));
  return roots.sort((a, b) => (a.latest > b.latest ? -1 : a.latest < b.latest ? 1 : 0));
}

/**
 * A group's rows as the author organized them (#5430: `arrange`, each fork at the depth `byFamily` nested it under its
 * nearest relative in the group), as a forest the switcher's tree can fold: each row under the nearest row before it
 * one level up, in the order given. The order is the list's own, never re-sorted, so the tree reads as Ctrl+Tab steps.
 */
export function forestOfRows<C extends TreeConversation>(rows: readonly { c: C; depth?: number }[]): BranchNode<C>[] {
  const roots: BranchNode<C>[] = [];
  const trail: BranchNode<C>[] = [];
  for (const r of rows) {
    const node: BranchNode<C> = { c: r.c, children: [], descendants: 0, latest: activity(r.c) };
    trail.length = Math.min(trail.length, Math.max(0, r.depth ?? 0));
    const parent = trail.at(-1);
    (parent ? parent.children : roots).push(node);
    trail.push(node);
  }
  const settle = (n: BranchNode<C>): number => {
    for (const k of n.children) {
      n.descendants += 1 + settle(k);
      if (k.latest > n.latest) n.latest = k.latest;
    }
    return n.descendants;
  };
  roots.forEach(settle);
  return roots;
}

/** The IDs from the top of `id`'s tree down to `id`'s parent row: the rows to expand so `id` shows. */
export function pathTo<C extends TreeConversation>(forest: readonly BranchNode<C>[], id: string): string[] {
  const walk = (nodes: readonly BranchNode<C>[], trail: string[]): string[] | null => {
    for (const n of nodes) {
      if (n.c.id === id) return trail;
      const found = walk(n.children, [...trail, n.c.id]);
      if (found) return found;
    }
    return null;
  };
  return walk(forest, []) ?? [];
}

/** The node of `id`, wherever it is in the forest. */
export function findNode<C extends TreeConversation>(forest: readonly BranchNode<C>[], id: string): BranchNode<C> | null {
  for (const n of forest) {
    if (n.c.id === id) return n;
    const found = findNode(n.children, id);
    if (found) return found;
  }
  return null;
}

/** The rows the switcher shows, top to bottom: every root, and the branches of each expanded row under it. */
export function visibleRows<C extends TreeConversation>(forest: readonly BranchNode<C>[], expanded: ReadonlySet<string>): BranchRow<C>[] {
  const rows: BranchRow<C>[] = [];
  const add = (n: BranchNode<C>, depth: number, parent: string | null) => {
    const open = n.children.length > 0 && expanded.has(n.c.id);
    rows.push({ node: n, depth, expanded: open, parent });
    if (open) for (const k of n.children) add(k, depth + 1, n.c.id);
  };
  for (const n of forest) add(n, 0, null);
  return rows;
}

/** How many other conversations share `id`'s family tree: its branch count, 0 for one never forked or forked from. */
export function familyBranches<C extends TreeConversation>(forest: readonly BranchNode<C>[], id: string): number {
  const root = forest.find((n) => n.c.id === id || findNode(n.children, id));
  return root ? root.descendants : 0;
}

/**
 * Where an open fork came from, for the lineage bar over its transcript: its parent when listed (to jump to), else the
 * parent's name as it was when forked, said to be deleted. Null for a conversation that was never forked.
 */
export function lineageOf(
  open: { id: string; lineage?: Pick<ConversationLineage, 'parentId' | 'parentTitle' | 'turnNumber'> | null } | null,
  list: readonly Pick<ConversationSummary, 'id' | 'title'>[] | null
): { parentId: string; title: string; turnNumber: number; deleted: boolean } | null {
  const l = open?.lineage;
  if (!l || typeof l.parentId !== 'string') return null;
  const parent = list?.find((c) => c.id === l.parentId);
  // Until the list is read, the parent is taken to be there: the bar never says a parent is deleted that isn't.
  return { parentId: l.parentId, title: parent?.title ?? l.parentTitle, turnNumber: l.turnNumber, deleted: !!list && !parent };
}

/** The deepest level a row is indented to, as in the Conversations manager: deeper rows share it, so a narrow popover keeps room for the title. */
export const MAX_INDENT_DEPTH = 4;

/** How many levels a row at `depth` is indented. */
export const indentLevel = (depth: number): number => Math.min(depth, MAX_INDENT_DEPTH);

/** “reply 3”: which of its parent's settled replies a fork was taken from. */
export const replyPhrase = (turnNumber: number): string => (turnNumber > 0 ? `reply ${turnNumber}` : 'its latest reply');

/**
 * Every conversation forked from `id`, or from one of its forks, at any depth (by `parentId` and `ancestorIds`, so a
 * branch whose own parent was deleted still counts): what stays when `id` is deleted.
 */
export function branchesOf<C extends TreeConversation>(list: readonly C[], id: string): C[] {
  return list.filter((c) => c.id !== id && !!c.lineage && (c.lineage.parentId === id || (c.lineage.ancestorIds ?? []).includes(id)));
}

/**
 * How the conversation manager words a conversation's place in its family (#5173): which conversation it was forked
 * from and at which reply (that one's name now, or its name when forked, said to be deleted), and how many branches
 * were forked from it.
 */
export function lineageNote(
  c: TreeConversation & { lineage?: { parentTitle?: string; turnNumber?: number } },
  list: readonly TreeConversation[]
): { from: string | null; branches: number } {
  const branches = branchesOf(list, c.id).length;
  const l = c.lineage;
  if (!l) return { from: null, branches };
  const parent = list.find((p) => p.id === l.parentId);
  const at = replyPhrase(l.turnNumber ?? 0);
  return {
    from: parent ? `Forked from “${parent.title}” at ${at}` : `Forked from “${l.parentTitle ?? 'a conversation'}” at ${at}, since deleted`,
    branches
  };
}

/**
 * Where an Undo or Redo changed the page the canvas shows (#4060), so the canvas can bring the change into view when
 * none of it shows: on a long page a change taken back above or below the part on screen would otherwise look like
 * nothing happened, and the next press take back another unseen. A step's reply names only the documents it wrote, so
 * the elements are read off the page, and the shared header and footer it shows, as they stood before and after it.
 */
import type { ElementRef, GraphNode, NodeTree, OwnerRef, ProjectState } from '@shared/types';
import { childLists } from '@engine/tree';
import { partsShown } from '@shared/page-shell';
import { shownShellRoots } from '@shared/shell-languages';
import { pageLanguage, siteLanguage } from '@shared/languages';
import { changedPages } from './history-notice';

/** The most elements named for one step: an assistant's turn can rewrite a whole page, and the first that shows will do. */
const MOST = 20;
/** The site's document, which holds the shared header and footer. */
export const SITE_DOC = 'siteorigin/site.json';

/**
 * The elements step `before` → `after` changed on page `pageId`, as the page shows them, in the order it shows them:
 * the shared header's, the page's own, then the shared footer's. An element is named when its own content changed (its
 * text, styles, a placement's settings), when it is new, or when it moved to another place; one taken away is
 * stood for by the element it was in, or for a top-level one by the one after it (else before it) that is still there.
 * One inside another named is shown with it, and left out. Only the documents the step wrote (`changed`) are read:
 * the page's own, and the site's for the shared parts. Empty when the step changed nothing the page shows (its title or
 * SEO, another page, a site setting).
 */
export function historyChangeRefs(
  before: ProjectState | undefined,
  after: ProjectState | undefined,
  pageId: string,
  changed: readonly string[] | undefined
): ElementRef[] {
  const page = after?.pages[pageId];
  const was = before?.pages[pageId];
  if (!before || !after || !page || !was) return [];
  const own = changedPages(changed).includes(pageId);
  const shared = !!changed?.includes(SITE_DOC);
  const shell = (part: 'header' | 'footer') => {
    // Read only where the site holds the part: a stand-in for a project may have no site at all.
    const then = before.site?.shell?.[part];
    const now = after.site?.shell?.[part];
    if (!shared || !then || !now || !partsShown(page).includes(part)) return [];
    const roots = (tree: NodeTree, state: ProjectState, p: typeof page) =>
      shownShellRoots(tree, pageLanguage(state.site, p), siteLanguage(state.site));
    return changedIn(
      partsShown(was).includes(part) ? { tree: then, roots: roots(then, before, was) } : null,
      { tree: now, roots: roots(now, after, page) },
      { kind: 'shell', id: part }
    );
  };
  return [
    ...shell('header'),
    ...(own ? changedIn({ tree: was, roots: was.rootIds }, { tree: page, roots: page.rootIds }, { kind: 'page', id: pageId }) : []),
    ...shell('footer')
  ].slice(0, MOST);
}

interface Shown {
  tree: NodeTree;
  /** The top-level nodes the page shows, in order. */
  roots: string[];
}

/** Where a node sits: the list it is in (its parent and slot, or the top level) and its parent. */
interface Place {
  list: string;
  parent: string | null;
}

/** The nodes a tree shows from `roots`, in the order shown, where each sits, and each list's nodes. */
function walk(shown: Shown) {
  const order: string[] = [];
  const places = new Map<string, Place>();
  const lists = new Map<string, string[]>();
  const nodes = shown.tree.nodes;
  const visit = (ids: readonly string[], list: string, parent: string | null) => {
    const kept: string[] = [];
    for (const id of ids) {
      // A node listed twice, or in a loop of a tree damaged by hand, is shown once.
      if (places.has(id) || !Object.hasOwn(nodes, id)) continue;
      places.set(id, { list, parent });
      kept.push(id);
      order.push(id);
      for (const cl of childLists(nodes[id])) visit(cl.ids, `${id}\u0000${cl.slot ?? ''}`, id);
    }
    lists.set(list, kept);
  };
  visit(shown.roots, '', null);
  return { order, places, lists };
}

function changedIn(was: Shown | null, now: Shown, owner: OwnerRef): ElementRef[] {
  if (!was) return [];
  const after = walk(now);
  const before = walk(was);
  const hits = new Set<string>();
  for (const id of after.order) {
    const then = before.places.get(id);
    const at = after.places.get(id)!;
    // New, or moved to another place: the highest such, as one brought back with all it holds is shown whole.
    if (!then || then.list !== at.list) {
      const parentMoved =
        at.parent !== null && (!before.places.has(at.parent) || before.places.get(at.parent)!.list !== after.places.get(at.parent)!.list);
      if (!parentMoved) hits.add(id);
    } else if (!sameOwn(was.tree.nodes[id], now.tree.nodes[id])) hits.add(id);
  }
  // Moved within its list: those out of the order the rest kept (a section moved past others, not every one it passed).
  for (const [list, ids] of after.lists) {
    const old = before.lists.get(list);
    if (!old) continue;
    const kept = ids.filter((id) => old.includes(id));
    for (const id of outOfOrder(kept.map((id) => old.indexOf(id))).map((i) => kept[i])) hits.add(id);
  }
  // Taken away: the place it was.
  for (const id of before.order) {
    if (after.places.has(id)) continue;
    const { parent, list } = before.places.get(id)!;
    // Inside another taken away, which stands for it.
    if (parent !== null && !after.places.has(parent) && before.places.has(parent)) continue;
    if (parent !== null) {
      if (after.places.has(parent)) hits.add(parent);
      continue;
    }
    const old = before.lists.get(list) ?? [];
    const at = old.indexOf(id);
    const near = [...old.slice(at + 1), ...old.slice(0, at).reverse()].find((other) => after.places.get(other)?.list === '');
    if (near) hits.add(near);
  }
  // In the order shown, each once, without those inside another named.
  const named = after.order.filter((id) => hits.has(id) && !insideHit(id, after.places, hits));
  return named.map((nodeId) => ({ owner, instancePath: [], nodeId }));
}

function insideHit(id: string, places: Map<string, Place>, hits: Set<string>): boolean {
  for (let p = places.get(id)?.parent ?? null; p !== null; p = places.get(p)?.parent ?? null) if (hits.has(p)) return true;
  return false;
}

/**
 * The indexes of `seq` (old places, in the new order) outside one longest run that keeps its old order: the fewest moves
 * that make the old order the new one. Of runs as long, the one keeping the earliest is kept.
 */
function outOfOrder(seq: number[]): number[] {
  const n = seq.length;
  if (n < 2) return [];
  // The longest increasing run ending at each index, and the index before it in that run.
  const len = new Array<number>(n).fill(1);
  const prev = new Array<number>(n).fill(-1);
  for (let i = 0; i < n; i++)
    for (let j = 0; j < i; j++)
      if (seq[j] < seq[i] && len[j] + 1 > len[i]) {
        len[i] = len[j] + 1;
        prev[i] = j;
      }
  let end = 0;
  for (let i = 1; i < n; i++) if (len[i] > len[end]) end = i;
  const keep = new Set<number>();
  for (let i = end; i >= 0; i = prev[i]) keep.add(i);
  return seq.map((_, i) => i).filter((i) => !keep.has(i));
}

/** A node's own content, without the lists of what it holds (compared on their own), whatever order its keys are in. */
function sameOwn(a: GraphNode | undefined, b: GraphNode | undefined): boolean {
  if (!a || !b) return a === b;
  const own = (n: GraphNode) => {
    const { children: _children, slots: _slots, ...rest } = n as GraphNode & { children?: unknown; slots?: unknown };
    return rest;
  };
  return same(own(a), own(b));
}

function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((x, i) => same(x, (b as unknown[])[i]));
  const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  return (
    ka.length === kb.length &&
    ka.every((k) => Object.hasOwn(b, k) && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  );
}

/**
 * Where an Undo or Redo changed the page the canvas shows (#4060), so the canvas can bring the change into view when
 * it does not show: on a long page a change taken back above or below the part on screen would otherwise look like
 * nothing happened, and the next press take back another unseen. A step's reply names only the documents it wrote, so
 * the elements are read off the page, and the shared header and footer it shows, as they stood before and after it.
 */
import type { ElementRef, GraphNode, NodeTree, OwnerRef, PageDoc, ProjectState } from '@shared/types';
import { childLists } from '@engine/tree';
import { partsShown } from '@shared/page-shell';
import { shownShellRoots } from '@shared/shell-languages';
import { pageLanguage, siteLanguage } from '@shared/languages';
import { changedPages } from './history-notice';

/** The most elements named for one step: an assistant's turn can rewrite a whole page, and the first that shows decides. */
const MOST = 20;
/** The site's document, which holds the shared header and footer. */
export const SITE_DOC = 'siteorigin/site.json';

/**
 * The elements step `before` → `after` changed on page `pageId`, as the page shows them, first those it changed and
 * then those that stand for what it took away, each in the order the page shows them (the shared header, the page's
 * own, the shared footer). An element is named when its own content changed (its text, styles, a placement's
 * settings), when it is new (a shared part the page shows again too), or when it moved to another place, or past
 * others in its own; of two swapped, either may be the one moved, so both are. One taken away is stood for by the
 * element it was in, or for a top-level one by the one after it (else before it) that is still there, unless something
 * the step changed shows there. One inside another named is shown with it, and left out. Only the documents the step
 * wrote (`changed`) are read: the page's own, and the site's for the shared parts. Empty when the step changed nothing
 * the page shows (its title or SEO, another page, a site setting).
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
  const shell = (part: 'header' | 'footer'): Found => {
    // Read only where the site holds the part: a stand-in for a project may have no site at all.
    const then = before.site?.shell?.[part];
    const now = after.site?.shell?.[part];
    const shownThen = partsShown(was).includes(part);
    if (!now || !partsShown(page).includes(part)) return NONE;
    const roots = (tree: NodeTree, state: ProjectState, p: PageDoc) =>
      shownShellRoots(tree, pageLanguage(state.site, p), siteLanguage(state.site));
    const owner: OwnerRef = { kind: 'shell', id: part };
    // Shown again by the page's own setting: all of it is new here.
    if (!shownThen) return own ? changedIn({ tree: now, roots: [] }, { tree: now, roots: roots(now, after, page) }, owner) : NONE;
    if (!shared || !then) return NONE;
    return changedIn({ tree: then, roots: roots(then, before, was) }, { tree: now, roots: roots(now, after, page) }, owner);
  };
  const parts = [
    shell('header'),
    own ? changedIn({ tree: was, roots: was.rootIds }, { tree: page, roots: page.rootIds }, { kind: 'page', id: pageId }) : NONE,
    shell('footer')
  ];
  return [...parts.flatMap((f) => f.changed), ...parts.flatMap((f) => f.standIns)].slice(0, MOST);
}

/** What one tree shows of a step: the elements it changed, and those standing for what it took away. */
interface Found {
  changed: ElementRef[];
  standIns: ElementRef[];
}
const NONE: Found = { changed: [], standIns: [] };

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

function changedIn(was: Shown, now: Shown, owner: OwnerRef): Found {
  const after = walk(now);
  const before = walk(was);
  const hits = new Set<string>();
  const stands = new Set<string>();
  for (const id of after.order) {
    const then = before.places.get(id);
    // New, or moved to another place (what is inside one is shown with it).
    if (!then || then.list !== after.places.get(id)!.list) hits.add(id);
    else if (!sameOwn(was.tree.nodes[id], now.tree.nodes[id])) hits.add(id);
  }
  // Moved within its list: those out of the order the rest kept (a section moved past others, not every one it passed).
  for (const [list, ids] of after.lists) {
    const old = before.lists.get(list);
    if (!old) continue;
    const kept = ids.filter((id) => old.includes(id));
    for (const i of mayHaveMoved(kept.map((id) => old.indexOf(id)))) hits.add(kept[i]);
  }
  // Taken away: the place it was.
  for (const id of before.order) {
    if (after.places.has(id)) continue;
    const { parent, list } = before.places.get(id)!;
    // Inside another taken away, which stands for it.
    if (parent !== null && !after.places.has(parent)) continue;
    if (parent !== null) {
      stands.add(parent);
      continue;
    }
    const old = before.lists.get(list) ?? [];
    const at = old.indexOf(id);
    const near = [...old.slice(at + 1), ...old.slice(0, at).reverse()].find((other) => after.places.get(other)?.list === '');
    if (near) stands.add(near);
  }
  // In the order shown, each once, without those inside another named. A stand-in that holds a change, or is held by
  // one, is shown by that change.
  const changed = after.order.filter((id) => hits.has(id) && !inside(id, after.places, hits));
  const standIns = after.order.filter(
    (id) =>
      stands.has(id) && !hits.has(id) && !inside(id, after.places, hits) && !changed.some((c) => inside(c, after.places, new Set([id])))
  );
  const ref = (nodeId: string): ElementRef => ({ owner, instancePath: [], nodeId });
  return { changed: changed.map(ref), standIns: standIns.map(ref) };
}

/** Whether a node is inside one of `set`. */
function inside(id: string, places: Map<string, Place>, set: Set<string>): boolean {
  for (let p = places.get(id)?.parent ?? null; p !== null; p = places.get(p)?.parent ?? null) if (set.has(p)) return true;
  return false;
}

/**
 * The indexes of `seq` (old places, in the new order) that may have moved: those some longest run keeping the old
 * order leaves out. A section moved past several others is the only one; of two that changed places, either may be the
 * one moved, so both are. Sections only pushed along by one put in or taken out keep their order, and none is.
 */
function mayHaveMoved(seq: number[]): number[] {
  const n = seq.length;
  // The longest run keeping the old order that ends at each index, and that starts there.
  const ends = new Array<number>(n).fill(1);
  const starts = new Array<number>(n).fill(1);
  for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) if (seq[j] < seq[i]) ends[i] = Math.max(ends[i], ends[j] + 1);
  for (let i = n - 1; i >= 0; i--) for (let j = i + 1; j < n; j++) if (seq[j] > seq[i]) starts[i] = Math.max(starts[i], starts[j] + 1);
  const best = Math.max(0, ...ends);
  // In some longest run; in every one when it is the only index in some at its place in the run.
  const some = (i: number) => ends[i] + starts[i] - 1 === best;
  const at = new Map<number, number>();
  for (let i = 0; i < n; i++) if (some(i)) at.set(ends[i], (at.get(ends[i]) ?? 0) + 1);
  return seq.map((_, i) => i).filter((i) => !some(i) || at.get(ends[i])! > 1);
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

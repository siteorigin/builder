/**
 * An element deleted, taken off the canvas the moment it is asked for (#4506) rather than once its save has been
 * generated, written and taken by the page. The page's bridge (src/runtime/bridge/delete-preview.js) takes the page's
 * own elements for it out, in every row and layout the page shows them, so the elements beside them take their places
 * at once (the spacing trimmed off a list's last item, a divider between two), and frames a container left with nothing
 * in it as the page will. It puts them back where they were when the save is refused or never arrives. An editing aid
 * only: the change is saved exactly as before, and nothing of it reaches the website. Plain functions, tested without
 * a renderer.
 */
import { isCarouselTrack } from '@engine/card-links';
import { elementKind, findParent, isEmptyLayout } from '@engine/tree';
import { descOf, treeFor } from '@shared/model';
import { partsShown } from '@shared/page-shell';
import type { ApplyResult } from '@shared/ops';
import type { ElementRef, NodeTree, OwnerRef, ProjectState } from '@shared/types';

/** An element as the page finds it, in every row it is repeated in. */
export interface DeletionDesc {
  ctx: string;
  node: string;
}

/** What the page is asked to take off (the bridge's `deletePreview` message), its id aside. */
export interface DeletionShow {
  /** The elements deleted. */
  descs: DeletionDesc[];
  /** The containers left with nothing in them, framed as the page frames an empty one (`data-so-empty-layout`). */
  empty: Array<DeletionDesc & { label: string }>;
}

/** Where the page shows the element a reference names, as the page finds it: none for a part or a slot. */
export function deletionAddress(state: ProjectState, ref: ElementRef): DeletionDesc[] {
  const d = descOf(state, ref);
  return d.part === undefined && d.slot === undefined ? [{ ctx: d.ctx, node: d.node }] : [];
}

/**
 * Every placement of the design `definitionId` the page `pageId` shows: in the page's own tree and the shared header
 * and footer it shows, and inside the designs placed there (a card placed in a section's design), each with the path
 * of placements it is reached through, as the page names it.
 */
export function placementsShown(state: ProjectState, definitionId: string, pageId: string): ElementRef[] {
  const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  if (!page) return [];
  const out: ElementRef[] = [];
  const walk = (owner: OwnerRef, tree: NodeTree | undefined, path: string[], through: ReadonlySet<string>) => {
    for (const n of Object.values(tree?.nodes ?? {})) {
      if (n.kind !== 'instance' || out.length >= 200) continue;
      if (n.definitionId === definitionId) out.push({ owner, instancePath: path, nodeId: n.id });
      else if (!through.has(n.definitionId) && path.length < 10) {
        const def = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
        if (def?.kind === 'managed') walk(owner, def.tree, [...path, n.id], new Set([...through, n.definitionId]));
      }
    }
  };
  for (const owner of [{ kind: 'page', id: pageId }, ...partsShown(page).map((id) => ({ kind: 'shell', id }))] as OwnerRef[])
    walk(owner, treeFor(state, owner), [], new Set([definitionId]));
  return out;
}

/** The nodes the page shows elements for: a list's own elements for a list (a Repeat renders none of its own). */
function rendered(tree: NodeTree, id: string, depth = 0): string[] {
  const n = tree.nodes[id];
  if (n?.kind !== 'repeat') return [id];
  return depth > 20 ? [] : n.children.flatMap((c) => rendered(tree, c, depth + 1));
}

/**
 * What the page takes off for deleting `ids` of `owner`'s tree, read from the project before the save, each element
 * where `addresses` finds it (by default, where the page shows the tree itself; through each placement of a design
 * edited everywhere): null when it holds none of them, or the page shows none of them.
 */
export function deletionShow(
  state: ProjectState,
  owner: OwnerRef,
  ids: readonly string[],
  addresses: (ref: ElementRef) => DeletionDesc[] = (ref) => deletionAddress(state, ref)
): DeletionShow | null {
  const tree = treeFor(state, owner);
  if (!tree || !ids.length || ids.some((id) => !Object.hasOwn(tree.nodes, id))) return null;
  const at = (nodeId: string) => addresses({ owner, instancePath: [], nodeId });
  const descs = ids.flatMap((id) => rendered(tree, id)).flatMap(at);
  if (!descs.length) return null;
  // A container whose every element goes is left empty, which the page frames while editing (emptyFrameAttr in
  // generator/markup.ts): named as it names it.
  const gone = new Set(ids);
  const empty: DeletionShow['empty'] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    const info = findParent(tree, id);
    const pid = info?.parentId;
    if (!info || !pid || seen.has(pid) || gone.has(pid)) continue;
    seen.add(pid);
    const parent = tree.nodes[pid];
    if (parent?.kind !== 'element' || info.list.some((c) => !gone.has(c))) continue;
    const left = { ...parent, children: [] };
    // One an entry's page drops when it holds nothing (materializeTemplate) is no frame either; elsewhere the page keeps
    // it, framed.
    if (!isEmptyLayout(left) || isCarouselTrack(left) || (parent.collapseEmpty && owner.kind === 'template')) continue;
    const label = parent.name?.trim() || elementKind(parent);
    for (const d of at(pid)) empty.push({ ...d, label });
  }
  return { descs, empty };
}

/** The canvas's way to its page's bridge (Canvas.tsx sets it while it shows a page in Edit). */
export interface DeletionSink {
  /** Where the page shows the element a reference names: through each placement on it of a design edited everywhere. */
  addresses(state: ProjectState, ref: ElementRef): DeletionDesc[];
  /** Take the elements off the page; false when the canvas cannot (Preview, Component Studio, the AI working). */
  show(id: string, show: DeletionShow): boolean;
  handoff(id: string, revision: number): void;
  clear(id: string): void;
}
let sink: DeletionSink | null = null;
export function setDeletionSink(s: DeletionSink | null): void {
  sink = s;
}

/**
 * Take a deletion off the canvas before it is saved, for as long as its save takes, however many tries that is: call
 * the answer once with the save's result, which hands the deletion to the revision it made, or puts the elements back
 * when it was refused or failed (null, or a result that is not ok). Calls after the first do nothing.
 */
export function showDeletion(
  state: ProjectState | undefined,
  owner: OwnerRef,
  ids: readonly string[]
): (r: Pick<ApplyResult, 'ok' | 'revision'> | null | undefined) => void {
  const id = Math.random().toString(36).slice(2);
  const at = sink;
  const show = at && state ? deletionShow(state, owner, ids, (ref) => at.addresses(state, ref)) : null;
  const to = show && sink?.show(id, show) ? sink : null;
  let done = false;
  return (r) => {
    if (done || !to) return;
    done = true;
    if (r?.ok) to.handoff(id, r.revision);
    else to.clear(id);
  };
}

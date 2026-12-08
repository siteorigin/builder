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
import type { ApplyResult } from '@shared/ops';
import type { OwnerRef, ProjectState } from '@shared/types';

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

/**
 * What the page takes off for deleting `ids` of `owner`'s tree, read from the project before the save: null when it
 * holds none of them, or one is part of a placed section rather than an element of the tree.
 */
export function deletionShow(state: ProjectState, owner: OwnerRef, ids: readonly string[]): DeletionShow | null {
  const tree = treeFor(state, owner);
  if (!tree || !ids.length || ids.some((id) => !Object.hasOwn(tree.nodes, id))) return null;
  const at = (nodeId: string) => descOf(state, { owner, instancePath: [], nodeId });
  const descs: DeletionDesc[] = [];
  for (const id of ids) {
    const d = at(id);
    if (d.part !== undefined || d.slot !== undefined) return null;
    descs.push({ ctx: d.ctx, node: d.node });
  }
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
    if (!isEmptyLayout(left) || isCarouselTrack(left)) continue;
    const d = at(pid);
    empty.push({ ctx: d.ctx, node: d.node, label: parent.name?.trim() || elementKind(parent) });
  }
  return { descs, empty };
}

/** The canvas's way to its page's bridge (Canvas.tsx sets it while it shows a page in Edit). */
export interface DeletionSink {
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
  const show = sink && state ? deletionShow(state, owner, ids) : null;
  const to = show && sink?.show(id, show) ? sink : null;
  let done = false;
  return (r) => {
    if (done || !to) return;
    done = true;
    if (r?.ok) to.handoff(id, r.revision);
    else to.clear(id);
  };
}

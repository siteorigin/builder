/**
 * Move within…: every place in their own list a layer, or the layers selected together, can be put in one change, as a
 * drag there would: before each other layer of that list, or at its end. A layer far down a long page goes to the top
 * in one step and one Undo (#4170), where Move up and down take a step and an Undo per place. Layers and the canvas
 * offer it for one layer; Layers also for several selected together.
 */
import { CornerDownRight } from 'lucide-react';
import type { ReactNode } from 'react';
import type { EditOperation } from '@shared/ops';
import type { ElementRef, NodeTree, OwnerRef, ProjectState } from '@shared/types';
import { treeFor } from '@shared/model';
import { clip, layerLabel } from '@shared/layers';
import { findParent } from '@engine/tree';
import { layerRef, type Group } from '../lib/layer-set';
import { placeOps } from '../lib/layer-drop';
import { kindIcon } from './layer-glyphs';

/** About as many characters as a destination's label shows in a menu before the menu cuts it. */
export const MENU_FITS = 34;

/** The component whose design an owner's tree is, if it is one. */
export const designOf = (st: ProjectState, owner: OwnerRef) => (owner.kind === 'component' ? st.components[owner.id] : undefined);

/** The list a layer sits in, as a person would name it: "Project gallery wrapper", "Content of Spring 2026 …", "the page". */
export function listName(st: ProjectState, ref: ElementRef): string | null {
  const tree = treeFor(st, ref.owner);
  const here = tree && !ref.instancePath.length ? findParent(tree, ref.nodeId) : null;
  if (!tree || !here) return null;
  if (ref.owner.kind === 'shell') return ref.owner.id === 'footer' ? 'the shared footer' : 'the shared header';
  if (here.parentId === null)
    return ref.owner.kind === 'component'
      ? 'the top level of this component'
      : ref.owner.kind === 'template' || ref.owner.kind === 'archive'
        ? 'the top level of the layout'
        : 'the top level of the page';
  const holder = tree.nodes[here.parentId];
  if (!holder) return null;
  const name = layerLabel(st, tree, holder, designOf(st, ref.owner)).label;
  const slot = holder.kind === 'instance' && here.slot ? st.components[holder.definitionId]?.slots?.[here.slot]?.label : undefined;
  return slot ? `${slot} of ${name}` : name;
}

/** One place Move within… offers: the moves that put the layers there, how the menu names it, and what it says once done. */
export interface WithinPlace {
  ops: EditOperation[];
  label: string;
  /** The place's whole name, under a label cut short to fit. */
  description?: string;
  icon: ReactNode;
  /** Said once the layers are there: "before Image (2 of 2)", "to the end of the page". */
  said: string;
}

/**
 * Every place in their own list `g`'s layers can be put together, top to bottom, leaving out where they already are:
 * before each other layer, or at the end. `heading` names the menu as it shows ("Move Gallery within page"), `label` as
 * it is announced. Layers with the same name are told apart by their order ("Before Image (2 of 2)").
 */
export function withinPlaces(
  st: ProjectState,
  tree: NodeTree,
  g: Group,
  what: string
): { heading: string; label: string; places: WithinPlace[] } {
  const where = listName(st, layerRef(g.owner, g.ids[0])) ?? 'this list';
  const found = [...g.list.filter((id) => !g.ids.includes(id)), null]
    .map((before) => ({ before, ops: placeOps(tree, g.owner, g.ids, { parentId: g.parentId, slot: g.slot, before }) }))
    .filter((p): p is { before: string | null; ops: EditOperation[] } => !!p.ops);
  const fullNames = found.map((p) =>
    p.before && tree.nodes[p.before] ? layerLabel(st, tree, tree.nodes[p.before], designOf(st, g.owner)).label : ''
  );
  const shortNames = fullNames.map((n) => clip(n || 'layer', 28));
  const end =
    g.parentId !== null || g.owner.kind === 'shell'
      ? where
      : g.owner.kind === 'component'
        ? 'the component'
        : g.owner.kind === 'template' || g.owner.kind === 'archive'
          ? 'the layout'
          : 'the page';
  const places = found.map((p, i): WithinPlace => {
    const at = p.before ? tree.nodes[p.before] : undefined;
    const total = shortNames.filter((x) => x === shortNames[i]).length;
    const nth = shortNames.slice(0, i).filter((x) => x === shortNames[i]).length + 1;
    const order = total > 1 ? ` (${nth} of ${total})` : '';
    const named = `${shortNames[i]}${order}`;
    return {
      ops: p.ops,
      label: p.before ? `Before ${named}` : 'To the end',
      description: p.before && fullNames[i] && (fullNames[i] !== shortNames[i] || named.length > MENU_FITS - 7) ? fullNames[i] : undefined,
      icon: at ? kindIcon(at) : <CornerDownRight />,
      said: p.before ? `before ${fullNames[i]}${order}` : `to the end of ${end}`
    };
  });
  return {
    heading: `Move ${clip(what, 24)} within ${clip(where.replace(/^the top level of /, ''), 24)}`,
    label: `Move ${what} within ${where}`,
    places
  };
}

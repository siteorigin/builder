import { Eye, EyeOff, Monitor, Smartphone, Tablet } from 'lucide-react';
import type { ElementRef, GraphNode, OwnerRef, ProjectState } from '@shared/types';
import { codeTakesOverrides, displayName } from '@engine/tree';
import { everySizeEdits, hideHereEdits, layerLabel, rowVisibility, showHereEdits, type Size, type VisibilityEdit } from '@shared/layers';
import { resolveRef, treeFor } from '@shared/model';
import { scopeForWidth } from '@shared/styles';
import { applyOps, getState } from '../store';
import { WideMonitor } from '../components/WideMonitor';
import type { MenuItem } from '../components/ui';
import { placeWords } from './edit-label';
import { structuralLockWhy } from './locks';
import { contentMode } from './content-mode';
import { structureOffered } from './remote-session';

/** The icon for a screen size, as the toolbar's size buttons show it. */
export const sizeIcon = (size: Size) =>
  size === 'phone' ? <Smartphone /> : size === 'tablet' ? <Tablet /> : size === 'wide' ? <WideMonitor /> : <Monitor />;
/** A screen size in a command's words: "on phone", "on wide screens". */
const sizeWords = (size: Size) => (size === 'wide' ? 'wide screens' : size);

/** Whether hiding a layer can work: not a repeat or slot, and not a code component that ignores the classes it is given. */
export function hideable(state: ProjectState, n: GraphNode) {
  if (n.kind === 'repeat' || n.kind === 'slot') return false;
  if (n.kind !== 'instance') return true;
  const def = state.components[n.definitionId];
  return !!def && codeTakesOverrides(def);
}

/** Change where a layer shows (see lib/layers: every size, or the size being previewed). */
export function applyVisibility(owner: OwnerRef, nodeId: string, edits: VisibilityEdit[], label: string) {
  if (!edits.length) return;
  void applyOps(
    edits.map((e) => ({
      type: 'node.setStyle' as const,
      owner,
      nodeId,
      ...(e.partId ? { partId: e.partId } : {}),
      scope: e.scope,
      property: 'hidden',
      value: e.value
    })),
    label
  );
}

/**
 * The commands that change where a layer shows, in the size being previewed and at every size: the same in every menu
 * that offers them (Layers, the canvas, the Inspector), with the same History labels ("Hide Gallery on Home on phone").
 * `show` leads and `hide` follows; Layers puts what hides the layer from above between them. `hiddenBy` words the hide
 * commands "Also hide" when a layer above already hides this one here.
 */
export function visibilityCommands(
  state: ProjectState,
  owner: OwnerRef,
  node: GraphNode,
  name: string,
  size: Size,
  hiddenBy: boolean
): { show: MenuItem[]; hide: MenuItem[] } {
  const show: MenuItem[] = [];
  const hide: MenuItem[] = [];
  const edit = (into: MenuItem[], edits: VisibilityEdit[], label: string, menuLabel: string, icon: React.ReactNode) => {
    if (edits.length) into.push({ label: menuLabel, icon, onSelect: () => applyVisibility(owner, node.id, edits, label) });
  };
  const who = `${name} ${placeWords(state, owner)}`;
  const on = sizeWords(size);
  edit(show, showHereEdits(state, node, size), `Show ${who} on ${on}`, `Show on ${on}`, sizeIcon(size));
  edit(show, everySizeEdits(state, node, false), `Show ${who}`, 'Show at every size', <Eye />);
  // Already hidden here by a layer above: these add the layer's own setting, and say so.
  const also = hiddenBy ? 'Also hide' : 'Hide';
  edit(hide, hideHereEdits(state, node, size), `Hide ${who} on ${on}`, `${also} on ${on} only`, sizeIcon(size));
  edit(hide, everySizeEdits(state, node, true), `Hide ${who}`, `${also} at every size`, <EyeOff />);
  return { show, hide };
}

/**
 * Hide and Show for the selection, in the menus of the canvas and the Inspector, as Layers offers them on its row: for a
 * section or element of a page or a component's design that can be hidden. None for a part, a layer inside a placed
 * section, the shared header and footer, a component's own root, several layers selected together, a locked one, or
 * where the project can't be changed. Leads with a separator.
 */
export function selectionVisibilityMenu(state: ProjectState, ref: ElementRef | null, several = false): MenuItem[] {
  const snap = getState().snapshot;
  if (!ref || several || !snap || snap.readOnly || contentMode(snap) || !structureOffered(getState())) return [];
  if (ref.instancePath.length || ref.slot !== undefined || ref.owner.kind === 'shell') return [];
  const tree = treeFor(state, ref.owner);
  const node = tree?.nodes[ref.nodeId];
  if (!tree || !node || !hideable(state, node) || structuralLockWhy(state, ref)) return [];
  // The root of a component being edited is the component itself: it is not hidden from here.
  if (ref.owner.kind === 'component' && tree.rootIds[0] === ref.nodeId) return [];
  if (!resolveRef(state, ref).node) return [];
  const size = scopeForWidth(getState().viewport);
  const ownerDef = ref.owner.kind === 'component' ? state.components[ref.owner.id] : undefined;
  const name = layerLabel(state, tree, node, ownerDef).label || displayName(state, node);
  const vis = rowVisibility(state, tree, node, size);
  const { show, hide } = visibilityCommands(state, ref.owner, node, name, size, !!vis.hiddenBy);
  const items = [...show, ...hide];
  return items.length ? [{ separator: true }, ...items] : [];
}

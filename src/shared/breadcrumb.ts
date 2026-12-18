/** The editor’s path to a layer or slot, with the labels shown in Layers. */
import type { ElementRef, NodeTree, OwnerRef, ProjectState } from './types';
import { ancestorsIn, ownerLabel, partIdFor, placedSlot, resolveRef, selectable, treeFor, withoutSlot } from './model';
import { layerLabel } from './layers';

const own = <T>(map: Record<string, T>, key: string): T | undefined => (Object.hasOwn(map, key) ? map[key] : undefined);

export interface Crumb {
  /** The short name shown. */
  label: string;
  /** The name with its excerpt unshortened, for the breadcrumb to shorten to the width it has (LayerLabel's `long`). */
  long?: string;
  /** The whole description, for the tooltip and the accessible name. */
  full: string;
  /** What selecting the crumb selects; null for the page (or component) the path starts at. */
  ref: ElementRef | null;
  /** A placed component: one from the theme, or one made in this project. */
  component?: 'theme' | 'custom';
  /** A slot of a placement, on the way down to what it holds (#6066): choosing it picks the slot for Insert, as its row
   *  in Layers does, rather than selecting anything. */
  target?: { owner: OwnerRef; parentId: string; slot: string };
}

/**
 * The slot of a placement that the next layer down sits in, named as a crumb, when the placement lists more than one
 * (shown, or holding something): which side of a Split layout, say. A placement with one slot needs no words for it,
 * as its content's rows in Layers have none.
 */
function slotCrumb(state: ProjectState, tree: NodeTree, owner: OwnerRef, placementId: string, slot: string | undefined): Crumb | null {
  const n = own(tree.nodes, placementId);
  if (n?.kind !== 'instance' || slot === undefined) return null;
  const def = own(state.components, n.definitionId);
  const placed =
    def?.kind === 'managed' && def.tree ? new Set(Object.values(def.tree.nodes).flatMap((x) => (x.kind === 'slot' ? [x.slot] : []))) : null;
  const listed = Object.keys(def?.slots ?? {}).filter((k) => !placed || placed.has(k) || (n.slots?.[k]?.length ?? 0) > 0);
  if (listed.length < 2) return null;
  return slotTargetCrumb(state, owner, placementId, slot);
}

/** A slot as a crumb: its name, and what it is a place for content in. */
function slotTargetCrumb(state: ProjectState, owner: OwnerRef, placementId: string, slot: string): Crumb {
  const placement: ElementRef = { owner, instancePath: [], nodeId: placementId };
  const p = placedSlot(state, { ...placement, slot });
  const label = p?.label ?? slot;
  const tree = treeFor(state, owner);
  const node = tree ? own(tree.nodes, placementId) : undefined;
  const name = node && tree ? layerLabel(state, tree, node, undefined).label : 'Component';
  return {
    label,
    full: `${label}, a place for content in ${name}`,
    ref: { ...placement, slot },
    target: { owner, parentId: placementId, slot }
  };
}

/**
 * The path to a slot picked in Layers as where Insert puts the next thing (#6066): the page, the layers holding the
 * placement, the placement, then the slot itself, so the destination is named outside Layers too.
 */
export function slotTargetPath(state: ProjectState, t: { owner: OwnerRef; parentId: string; slot: string }): Crumb[] {
  const placement: ElementRef = { owner: t.owner, instancePath: [], nodeId: t.parentId };
  const out = breadcrumb(state, placement);
  out.push(slotTargetCrumb(state, t.owner, t.parentId, t.slot));
  return out;
}

/** The repeated items a layer above the selection is inside: the selection's own, less the repeats it is outside. */
function itemsFor(itemPath: string[] | undefined, outside: number): Pick<ElementRef, 'itemPath'> {
  const kept = itemPath?.slice(0, Math.max(0, itemPath.length - outside));
  return kept?.length ? { itemPath: kept } : {};
}

/**
 * Breadcrumb from the page (or the component being edited) to the selection: every selectable layer it sits
 * in, outermost first. That is each container and component above it in the page's own tree, then for a
 * selection inside a placed component, the component and the parts of it that hold the selection.
 */
export function breadcrumb(state: ProjectState, ref: ElementRef): Crumb[] {
  const out: Crumb[] = [];
  const ownerName = ownerLabel(state, ref.owner);
  out.push({ label: ownerName, full: ownerName, ref: null });
  const crumb = (r: ElementRef): Crumb => {
    const res = resolveRef(state, r);
    // A part is named by its component; anything else as Layers names it (in the component being edited
    // everywhere, within that component: the settings its text shows, say).
    const part = res.def && r.partId ? (res.def.parts[r.partId]?.label ?? 'Part') : undefined;
    const l: { label: string; full: string; long?: string } = part
      ? { label: part, full: `${part}, part of ${res.def!.name}` }
      : res.node
        ? layerLabel(state, res.tree!, res.node, res.def ?? (r.owner.kind === 'component' ? own(state.components, r.owner.id) : undefined))
        : { label: 'Element', full: 'Element' };
    // A placed component (also one that is a part of another) is marked as one.
    const def = res.node?.kind === 'instance' ? own(state.components, res.node.definitionId) : undefined;
    const long = l.long ? { long: l.long } : {};
    if (!def) return { label: l.label, ...long, full: l.full, ref: r };
    const custom = def.owner === 'project';
    return {
      label: l.label,
      ...long,
      full: `${l.full}, ${custom ? 'component made in this project' : 'component'}`,
      ref: r,
      component: custom ? 'custom' : 'theme'
    };
  };
  const ownerTree = treeFor(state, ref.owner);
  const anchor = ref.instancePath[0] ?? ref.nodeId;
  // While a component is edited everywhere, its first crumb is the component's overview and the next its root. A
  // placement with several slots is followed by the one the path goes down through (#6066).
  if (ownerTree) {
    const above = ancestorsIn(ownerTree, anchor);
    for (const a of above) {
      out.push(
        crumb({ owner: ref.owner, instancePath: [], nodeId: a.id, ...(ref.instancePath.length ? {} : itemsFor(ref.itemPath, a.outside)) })
      );
      const side = slotCrumb(state, ownerTree, ref.owner, a.id, a.slot);
      if (side) out.push(side);
    }
  }
  for (let i = 0; i < ref.instancePath.length; i++) {
    // A component placed inside another is reachable as that one's part, and only when it is one.
    const boundary: ElementRef = { owner: ref.owner, instancePath: ref.instancePath.slice(0, i), nodeId: ref.instancePath[i] };
    const outerPart = i > 0 ? partIdFor(resolveRef(state, boundary).def, boundary.nodeId) : undefined;
    if (outerPart) boundary.partId = outerPart;
    if (selectable(state, boundary)) out.push(crumb(boundary));
    // Inside the component: the parts that hold the next component or the selection (other nodes there are
    // not selectable on their own; the component's root is the placement itself).
    const res = resolveRef(state, { owner: ref.owner, instancePath: ref.instancePath.slice(0, i + 1), nodeId: ref.nodeId });
    const inner = res.def?.tree;
    if (!res.def || !inner) continue;
    const next = ref.instancePath[i + 1] ?? ref.nodeId;
    const last = i === ref.instancePath.length - 1;
    for (const a of ancestorsIn(inner, next)) {
      const partId = partIdFor(res.def, a.id);
      if (!partId || a.id === inner.rootIds[0]) continue;
      out.push(
        crumb({
          owner: ref.owner,
          instancePath: ref.instancePath.slice(0, i + 1),
          nodeId: a.id,
          partId,
          ...(last ? itemsFor(ref.itemPath, a.outside) : {})
        })
      );
    }
  }
  // A slot of a placement: the placement, then the slot in it.
  const slot = placedSlot(state, ref);
  if (slot) {
    out.push(crumb(withoutSlot(ref)));
    out.push({ label: slot.label, full: `${slot.label}, a place for content in ${out[out.length - 1].label}`, ref });
    return out;
  }
  out.push(crumb(ref));
  return out;
}

/**
 * What Escape steps out to from an element of a collection's layout: the layer around it on its path, the same repeated
 * item included, so the wrappers a click passes over (model.ts selectionFromChain) are a key away. A slot on the way is
 * passed for the placement it is in. Null at the top of the layout, and for an element of anything else.
 */
export function layoutStepOut(state: ProjectState, ref: ElementRef): ElementRef | null {
  if ((ref.owner.kind !== 'template' && ref.owner.kind !== 'archive') || ref.instancePath.length) return null;
  return (
    breadcrumb(state, ref)
      .slice(0, -1)
      .findLast((c) => !c.target)?.ref ?? null
  );
}

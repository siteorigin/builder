/**
 * What taking a placement's picture away leaves on the page: some designs leave the image out while it has none, and
 * others always show it, so visitors see an empty frame. Found as Project health finds it (unfilledImages).
 */
import type { ListItem, OwnerRef, ProjectState } from '@shared/types';
import { isBinding } from '@shared/types';
import { shownValue } from '@shared/required';
import { treeFor } from '@shared/model';
import { placedItemIndex } from '@engine/install';
import { hiddenLayers } from '@generator/search';
import { imageShownByCode, unfilledImages, type PlacementField } from '@generator/checks';

/** Said on Remove, before it is pressed, where the design keeps the picture's place. */
export const LEAVES_FRAME = 'Leaves an empty frame on the page. The picture stays in Assets';
/** Said in the card while such a picture is missing. */
export const EMPTY_FRAME_NOTE = 'Visitors see an empty frame here until you choose a picture. The frame is part of the component’s design.';

/** The placement's field an image editor's place (FieldHome's key) names, when it is one of `nodeId`'s own. */
export function placedImageField(key: string, owner: OwnerRef, nodeId: string): PlacementField | null {
  const root = `${owner.kind}:${owner.id}:${nodeId}|prop:`;
  if (!key.startsWith(root)) return null;
  // An item's ID is whatever its list holds, a "|" or ":" in it included: the field after it never has either.
  const at = /^([^|]+)(?:\|field:([^|:]+)|\|item:(.+):([^|:]+))?$/s.exec(key.slice(root.length));
  if (!at) return null;
  const [, prop, part, itemId, field] = at;
  return itemId !== undefined ? { prop, itemId, field } : part !== undefined ? { prop, field: part } : { prop };
}

/** Whether the page shows an empty frame for this image field of a placement while no picture is chosen in it. */
export function leavesEmptyFrame(state: ProjectState, owner: OwnerRef, nodeId: string, at: PlacementField): boolean {
  if (owner.kind === 'component') return false;
  const tree = treeFor(state, owner);
  const node = tree && Object.hasOwn(tree.nodes, nodeId) ? tree.nodes[nodeId] : undefined;
  if (!tree || node?.kind !== 'instance' || !Object.hasOwn(state.components, node.definitionId)) return false;
  // Hidden at every size, itself or by what it is in: visitors see nothing of it either way.
  if (hiddenLayers(tree).has(nodeId)) return false;
  const def = state.components[node.definitionId];
  // Never said of a picture the component's own code decides whether to show.
  if (def.kind === 'code' && imageShownByCode(def)) return false;
  const { properties } = def;
  const schema = Object.hasOwn(properties, at.prop) ? properties[at.prop] : undefined;
  if (!schema) return false;
  const held = Object.hasOwn(node.props, at.prop) ? node.props[at.prop] : schema.default;
  if (isBinding(held)) return false;
  // Never marked decorative, whatever the field holds: Project health passes over those, but the frame shows all the same.
  const empty = { assetId: null, alt: '' };
  let value: unknown = empty;
  let itemId: string | undefined;
  if (at.itemId !== undefined) {
    if (!Array.isArray(held)) return false;
    const items = held as ListItem[];
    const index = placedItemIndex(items, owner, nodeId, at.itemId);
    if (index < 0) return false;
    itemId = items[index].id;
    value = items.map((it, i) => (i === index ? { ...it, [at.field!]: empty } : it));
  } else if (at.field !== undefined) value = { ...(shownValue(schema, held) as object), [at.field]: empty };
  const cleared = { ...node, props: { ...node.props, [at.prop]: value } };
  const place =
    owner.kind === 'template'
      ? { entry: { collectionId: owner.id, entryId: '' } }
      : owner.kind === 'archive'
        ? { archive: { collectionId: owner.id } }
        : undefined;
  return unfilledImages(state, { ...tree, nodes: { ...tree.nodes, [nodeId]: cleared } }, place).some(
    ({ nodeId: id, field }) => id === nodeId && field?.prop === at.prop && field.itemId === itemId && field.field === at.field
  );
}

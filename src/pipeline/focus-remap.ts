/**
 * Keeping image focus on the same subject when a library image is cropped, turned or shown as it was again (#2171).
 * A focal point is stored as percentages across and down the picture shown, so once that picture changes, each point
 * set for it is moved to where the same part of the picture now is (clamped to its edges when the crop leaves it out).
 *
 * Only a point tied to that one picture moves: a background image's own position, and an `objectPosition` rule whose
 * image is known where the rule is stored (an image element showing it, a placement's part showing it through the
 * placement's own value, one item's part showing it through that item). A rule shared by uses that may show other
 * pictures (a design's own rule for a picture each placement picks, a layout's rule for each entry's picture) stays
 * as it is: moving it for one picture would move it for the others too.
 */

import type {
  BackgroundImageValue,
  Binding,
  ComponentDefinition,
  GraphNode,
  InstanceNode,
  ProjectState,
  ResponsiveStyles
} from '@shared/types';
import { isBinding } from '@shared/types';
import { formatFocus, parseFocus, type FocalPoint } from '@shared/focus';
import { liveItemStyles, placementItems, repeatedPartList } from '@shared/item-styles';
import { variantOptions } from '@shared/variants';
import { codePartImage } from '@generator/checks';
import { connectedListItems } from '@generator/collection-loops';
import { effectiveItem } from '@shared/page-teasers';
import { allTrees } from '@engine/tree';
import { imageUses } from '@engine/image-uses';
import { isBackgroundImageValue } from '@shared/background-image';

/** Moves a focal point stored for the picture as it was to the same place in the picture as it is now. */
export type FocusMove = (p: FocalPoint) => FocalPoint;

const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A stored focus moved, written as the editor writes it; the value as it was when it doesn't move (a keyword kept). */
function movedFocus(value: unknown, move: FocusMove): string | undefined {
  const p = parseFocus(value);
  if (!p) return undefined;
  const next = formatFocus(move(p));
  return next === formatFocus(p) ? undefined : next;
}

/** Move every `objectPosition` in a set of style rules, at every size and state. */
function moveObjectPositions(styles: ResponsiveStyles | undefined, move: FocusMove) {
  if (!obj(styles)) return;
  for (const props of Object.values(styles)) {
    if (!obj(props)) continue;
    const next = movedFocus(props.objectPosition, move);
    if (next !== undefined) props.objectPosition = next;
  }
}

/** The picture a placement's part shows, as the design gives it: a fixed image, a binding, or null when not one image. */
function partImage(def: ComponentDefinition, partId: string): unknown {
  if (def.kind === 'code') return codePartImage(def, partId);
  if (!def.tree || !Object.hasOwn(def.parts, partId)) return null;
  const nodeId = def.parts[partId]?.nodeId;
  const node: GraphNode | undefined =
    typeof nodeId === 'string' && Object.hasOwn(def.tree.nodes, nodeId) ? def.tree.nodes[nodeId] : undefined;
  return node?.kind === 'image' ? node.image : null;
}

/** The asset an image value shows, or undefined when it is not a library image the value names itself. */
const assetOf = (v: unknown): string | undefined => (obj(v) && !isBinding(v) && typeof v.assetId === 'string' ? v.assetId : undefined);

/** A placement's own value of a property, or the property's default, read as the design's binding reads it. */
function propValue(def: ComponentDefinition, n: InstanceNode, b: Extract<Binding, { $prop: string }>): unknown {
  const schema = Object.hasOwn(def.properties, b.$prop) ? def.properties[b.$prop] : undefined;
  if (!schema) return undefined;
  const value = Object.hasOwn(n.props, b.$prop) ? n.props[b.$prop] : schema.default;
  // Handed in by a design around the placement: which picture that is depends on where the design is placed.
  if (isBinding(value)) return undefined;
  if (b.field === undefined) return value;
  if (!obj(value) || isBinding(value[b.field])) return undefined;
  if (Object.hasOwn(value, b.field)) return value[b.field];
  const d = schema.type === 'object' && obj(schema.default) ? schema.default : {};
  if (Object.hasOwn(d, b.field)) return d[b.field];
  return schema.type === 'object' ? (schema.fields[b.field] as { default?: unknown } | undefined)?.default : undefined;
}

/** The picture a value shows: a library image's ID, null for no picture, undefined when it can't be told (a binding). */
function pictureOf(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null;
  if (!obj(v) || isBinding(v)) return undefined;
  if (typeof v.assetId === 'string') return v.assetId;
  return v.assetId === null || v.assetId === undefined ? null : undefined;
}

/**
 * The picture each item of a part's list shows through `$item` field `field`, by item ID: its own, its field's
 * default, or (a page list's card) its linked page's. Null for a list whose items show what they don't hold.
 */
function itemPictures(
  state: ProjectState,
  def: ComponentDefinition,
  n: InstanceNode,
  partId: string,
  field: string
): Map<string, string | null | undefined> | null {
  const list = repeatedPartList(def, partId);
  const schema = list && Object.hasOwn(def.properties, list) ? def.properties[list] : undefined;
  // A computed list's rows, a list handed in by the design around the placement, or a collection's entries.
  if (!list || schema?.type !== 'list' || schema.feed || isBinding(n.props[list]) || connectedListItems(state, def, n, list) !== undefined)
    return null;
  const fieldDefault = (schema.fields?.[field] as { default?: unknown } | undefined)?.default;
  return new Map(
    placementItems(def, n, list).map((item) => {
      const shown = effectiveItem(state, schema, item);
      return [item.id, pictureOf(Object.hasOwn(shown, field) ? shown[field] : fieldDefault)];
    })
  );
}

/** Move the focus a placement sets for its parts and items showing `assetId`. */
function movePlacement(state: ProjectState, n: InstanceNode, assetId: string, move: FocusMove) {
  const def = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
  if (!def) return;
  const parts = new Set([...Object.keys(n.overrides ?? {}), ...Object.keys(n.itemOverrides ?? {})]);
  for (const partId of parts) {
    const image = partImage(def, partId);
    if (!isBinding(image)) {
      if (assetOf(image) === assetId) {
        moveObjectPositions(n.overrides?.[partId], move);
        for (const rs of Object.values(liveItemStyles(def, n, partId)?.items ?? {})) moveObjectPositions(rs, move);
      }
      continue;
    }
    if ('$prop' in image) {
      if (assetOf(propValue(def, n, image)) === assetId) {
        moveObjectPositions(n.overrides?.[partId], move);
        for (const rs of Object.values(liveItemStyles(def, n, partId)?.items ?? {})) moveObjectPositions(rs, move);
      }
      continue;
    }
    if (!('$item' in image)) continue;
    const shown = itemPictures(state, def, n, partId, image.$item);
    if (!shown) continue;
    // The part's rule for every item moves only when every item with a picture shows this one; each item's own rule
    // with its item.
    const pictures = [...shown.values()];
    if (pictures.includes(assetId) && pictures.every((a) => a === assetId || a === null)) moveObjectPositions(n.overrides?.[partId], move);
    for (const [itemId, rs] of Object.entries(liveItemStyles(def, n, partId)?.items ?? {}))
      if (shown.get(itemId) === assetId) moveObjectPositions(rs, move);
  }
}

/**
 * Move every focal point set for library image `assetId` as `move` says: its backgrounds' positions, the focus of image
 * elements showing it (and of their design's options), and the focus placements set for parts and items showing it.
 */
export function moveImageFocus(state: ProjectState, assetId: string, move: FocusMove): void {
  for (const u of imageUses(state, assetId)) {
    if (!u.background || !u.holder) continue;
    // The rule's value as it is now, each layer showing the picture moved; a copy, so a rule sharing the object keeps its own.
    const value = u.holder.backgroundImage;
    if (!isBackgroundImageValue(value)) continue;
    let moved = false;
    const layers = value.layers.map((l) => {
      if (l.type !== 'image' || l.assetId !== assetId) return l;
      const next = movedFocus(l.position, move);
      if (next === undefined) return l;
      moved = true;
      // Kept even at the centre, so showing the picture as it was moves it back.
      return { ...l, position: next };
    });
    if (moved) u.holder.backgroundImage = { layers } satisfies BackgroundImageValue;
  }
  for (const t of allTrees(state)) {
    const def = t.owner.kind === 'component' && Object.hasOwn(state.components, t.owner.id) ? state.components[t.owner.id] : undefined;
    for (const n of Object.values(t.tree.nodes)) {
      if (n.kind === 'image' && assetOf(n.image) === assetId) {
        moveObjectPositions(n.styles, move);
        // A design's options style its fixed image too, whichever placements pick them.
        if (def) for (const { option } of variantOptions(def)) moveObjectPositions(option.styles?.[n.id], move);
      } else if (n.kind === 'instance') movePlacement(state, n, assetId, move);
    }
  }
}

import type { ComponentDefinition, GraphNode, NodeTree } from '@shared/types';
import { clipsOverflow, type PresetTarget } from '@shared/hover-presets';
import { partStyleControls, styleSetFor } from '@shared/styles';
import { findParent } from './tree';
import { bundledClippedPictures } from './shipped-copy';

/** Whether the element around `nodeId` in `tree` is a box that clips what spills out of it, at every size. */
export function framed(tree: NodeTree, nodeId: string): boolean {
  const at = findParent(tree, nodeId);
  const frame = at?.parentId ? tree.nodes[at.parentId] : undefined;
  return frame?.kind === 'element' && clipsOverflow(frame.styles);
}

/**
 * An image's own clipping box (#4096) lasts while some state of it scales the picture inside: a scale set by hand over
 * Zoom image's keeps it, and once no state scales it any more (the scale cleared or reset) it goes.
 */
export function settleZoomFrame(node: GraphNode) {
  if (node.kind !== 'image' || !node.zoomFrame) return;
  const scales = Object.entries(node.styles ?? {}).some(
    ([key, rules]) => key.includes(':') && !!rules && typeof rules === 'object' && Object.hasOwn(rules, 'scale')
  );
  if (!scales) delete node.zoomFrame;
}

/**
 * What a hover preset would be applied to: `node` in `tree` itself, or for a placement its part `partId` (root by
 * default) as its definition describes it. Null for a placement whose definition or part is missing.
 */
export function hoverPresetTarget(
  components: Record<string, ComponentDefinition>,
  tree: NodeTree,
  node: GraphNode,
  partId?: string
): PresetTarget | null {
  if (node.kind !== 'instance')
    return {
      kind: node.kind,
      controls: styleSetFor(node),
      appearance: node.kind === 'link' ? node.appearance : undefined,
      framed: (node.kind === 'image' && node.zoomFrame === true) || framed(tree, node.id),
      // An image element can be given its own clipping box (#4096); a design's picture part, styled per placement, can't.
      framesItself: node.kind === 'image'
    };
  const def = Object.hasOwn(components, node.definitionId) ? components[node.definitionId] : undefined;
  const id = partId ?? 'root';
  if (!def || !Object.hasOwn(def.parts, id)) return null;
  const nodeId = def.parts[id].nodeId;
  // A managed design says what the part is and what is around it; a part drawn by code is known by its controls alone,
  // and is framed only where the bundled theme that ships it exactly as it is declares it so.
  const design = def.tree && Object.hasOwn(def.tree.nodes, nodeId) ? def.tree.nodes[nodeId] : undefined;
  return {
    kind: design?.kind,
    controls: partStyleControls(def, id),
    appearance: design?.kind === 'link' ? design.appearance : undefined,
    framed:
      design && def.tree
        ? (design.kind === 'image' && design.zoomFrame === true) || framed(def.tree, nodeId)
        : def.kind === 'code' && bundledClippedPictures(def).includes(id)
  };
}

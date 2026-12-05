import type { ComponentDefinition, GraphNode, NodeTree } from '@shared/types';
import { CODE_CLIPPED_PICTURES, clipsOverflow, type PresetTarget } from '@shared/hover-presets';
import { partStyleControls, styleSetFor } from '@shared/styles';
import { findParent } from './tree';

/** Whether the element around `nodeId` in `tree` is a box that clips what spills out of it, at every size. */
function framed(tree: NodeTree, nodeId: string): boolean {
  const at = findParent(tree, nodeId);
  const frame = at?.parentId ? tree.nodes[at.parentId] : undefined;
  return frame?.kind === 'element' && clipsOverflow(frame.styles);
}

/**
 * What a hover preset would be applied to: `node` in `tree` itself, or for a placement its part `partId` (root by
 * default) as its definition describes it. Null for a placement whose definition or part is missing.
 */
export function hoverPresetTarget(components: Record<string, ComponentDefinition>, tree: NodeTree, node: GraphNode, partId?: string): PresetTarget | null {
  if (node.kind !== 'instance') return { kind: node.kind, controls: styleSetFor(node), appearance: node.kind === 'link' ? node.appearance : undefined, framed: framed(tree, node.id) };
  const def = Object.hasOwn(components, node.definitionId) ? components[node.definitionId] : undefined;
  const id = partId ?? 'root';
  if (!def || !Object.hasOwn(def.parts, id)) return null;
  const nodeId = def.parts[id].nodeId;
  // A managed design says what the part is and what is around it; a part drawn by code is known by its controls alone.
  const design = def.tree && Object.hasOwn(def.tree.nodes, nodeId) ? def.tree.nodes[nodeId] : undefined;
  return {
    kind: design?.kind,
    controls: partStyleControls(def, id),
    appearance: design?.kind === 'link' ? design.appearance : undefined,
    framed: design && def.tree ? framed(def.tree, nodeId) : def.kind === 'code' && def.owner === 'theme' && def.provenance?.pack === 'foundation' && Object.hasOwn(CODE_CLIPPED_PICTURES, def.componentId ?? '') && CODE_CLIPPED_PICTURES[def.componentId!].includes(id)
  };
}

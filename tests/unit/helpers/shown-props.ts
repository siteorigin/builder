import { applyOperations } from '@pipeline/apply';
import type { EditOperation } from '@shared/ops';
import { bindingSites } from '@engine/schema';
import type { ProjectState } from '@shared/types';

/**
 * The design with a divider shown while each property it does not show yet is set, so each of them is in use: one
 * nothing shows is left out of Content and asked for no value (#6508, engine/unused-props.ts).
 */
export function showProps(state: ProjectState, definitionId: string): ProjectState {
  const def = state.components[definitionId];
  const owner = { kind: 'component' as const, id: definitionId };
  const bound = new Set(bindingSites(def).map((s) => ('$prop' in s.binding ? s.binding.$prop : undefined)));
  const ops = Object.keys(def.properties)
    .filter((p) => !bound.has(p))
    .flatMap((prop): EditOperation[] => {
      const nodeId = `n_show${prop.toLowerCase()}`;
      return [
        { type: 'node.insert', owner, parentId: def.tree!.rootIds[0], primitive: 'divider', newNodeId: nodeId },
        { type: 'node.setBinding', owner, nodeId, field: 'when', binding: { $prop: prop } }
      ];
    });
  return ops.length ? applyOperations(state, ops).state : state;
}

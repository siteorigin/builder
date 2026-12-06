/**
 * Styles stored on a list or a slot, which render no element of their own (#3091): nothing sets them, but a hand edit
 * or an import can leave some, and the Inspector clears them in one change.
 */
import type { ComponentDefinition, OwnerRef } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { variantOptions } from '@shared/variants';

/** The looks of a design with a rule on one of its nodes: those the engine can name, as validation reports them. */
export function structuralLooks(def: ComponentDefinition, nodeId: string): Array<{ axis: string; option: string }> {
  return variantOptions(def).flatMap(({ axis, id, option }) =>
    option.styles && Object.hasOwn(option.styles, nodeId) && option.styles[nodeId] != null ? [{ axis, option: id }] : []
  );
}

/** Clears every style a list or a slot of a design holds: its own and each look's rule on it. */
export function structuralResets(def: ComponentDefinition, owner: OwnerRef, nodeId: string): EditOperation[] {
  return [
    { type: 'node.resetStyles', owner, nodeId },
    ...structuralLooks(def, nodeId).map(({ axis, option }): EditOperation => ({
      type: 'node.resetStyles',
      owner,
      nodeId,
      variant: option,
      axis
    }))
  ];
}

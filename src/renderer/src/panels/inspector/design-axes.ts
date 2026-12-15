import type { ComponentDefinition, InstanceNode, VariantAxis } from '@shared/types';
import { axesOf } from '@shared/variants';
import { sectionHiddenAxes } from '@shared/section-position';

/**
 * The choices a placement's Design section offers. An axis with one option is not a choice. Every kind of component
 * offers its axes, code components included, but not one that changes nothing as the placement stands (a Section's
 * Content position while it is as tall as its content, #4067), which keeps its value for when it does.
 */
export function offeredDesignAxes(def: ComponentDefinition, node: InstanceNode): Array<[string, VariantAxis]> {
  const hidden = sectionHiddenAxes(def, node);
  return axesOf(def).filter(([id, a]) => Object.keys(a.options).length > 1 && !hidden.includes(id));
}

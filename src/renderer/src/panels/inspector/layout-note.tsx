/**
 * On a fixed part of a section that has a Layout choice: the section's Layout sets its arrangement, not dragging, with
 * the way to that choice (#6363). It speaks of the section only, since a Layout need not move the part picked, and
 * quotes no option: most say how wide screens are arranged, and phones stack either way.
 */
import type { ComponentDefinition, ElementRef, InstanceNode } from '@shared/types';
import { repeatedPartList } from '@shared/item-styles';
import { selectedVariants } from '@shared/variants';
import { showPlacementLayout } from '../../lib/open-destination';
import { useStore } from '../../store';
import { sectionHidden } from './chrome';
import { offeredDesignAxes } from './design-axes';

/** The names a `layout` choice that arranges the section goes by: Product search's, named "Shows", changes behaviour. */
const ARRANGES = new Set(['Layout', 'Columns']);

export function SectionLayoutNote({
  parent,
  def,
  node,
  partId
}: {
  parent: ElementRef;
  def: ComponentDefinition;
  node: InstanceNode;
  partId: string;
}) {
  const unchangeable = useStore((s) => !!s.definitionMode || !!s.snapshot?.readOnly || sectionHidden('design', s.snapshot));
  // A part shown once per item of a list is arranged with its list, and a component's own parts in its design.
  if (unchangeable || parent.owner.kind === 'component' || repeatedPartList(def, partId)) return null;
  const axis = offeredDesignAxes(def, node).find(([id]) => id === 'layout')?.[1];
  const chosen = selectedVariants(def, node.variants).layout;
  // One a property of an outer component chooses has nothing to choose here.
  if (!axis || !ARRANGES.has(axis.label) || typeof chosen !== 'string') return null;
  return (
    <div className="insp-arrange">
      <p className="muted insp-note">
        {node.name ?? def.name}’s {axis.label} setting decides how it is arranged. Small screens may arrange it differently.
      </p>
      <button type="button" className="link-btn" onClick={() => showPlacementLayout(parent)}>
        Show layout choices
      </button>
    </div>
  );
}

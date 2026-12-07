/**
 * Foundation's Section (`layout.section`, or a copy made from one: Make unique keeps the pack's component ID in its
 * provenance), whose Content position places its content in a band taller than it (#4067). Only a named Height
 * (Medium, Tall, Fills the screen) or a Min height in the placement's own styles makes the band taller than its content;
 * with neither (Height at Fits its content) it is exactly as tall as its content and Content position has nothing to
 * move, so the placement's Design leaves it out, as its Content leaves out the settings that change nothing (#2176).
 * The choice keeps its value for when the room comes back, and a Height bound to data, only known where the page
 * renders, leaves it in.
 */
import type { ComponentDefinition, InstanceNode, StyleValue } from './types';

export const SECTION_COMPONENT_ID = 'layout.section';

/** The Height option that leaves the band as tall as its content. */
const FITS_CONTENT = 'default';

/** Whether a Min height leaves the band no taller than its content: unset, `auto`, `none` or a zero length. */
const makesNoRoom = (v: StyleValue | undefined): boolean =>
  v === undefined || v === null || v === 0 || (typeof v === 'string' && /^\s*(auto|none|0+(\.0*)?[a-z%]*)?\s*$/i.test(v));

/** The axes of a placed Section its Design leaves out because, as it stands, they change nothing: Content position. */
export function sectionHiddenAxes(
  def: Pick<ComponentDefinition, 'componentId' | 'provenance' | 'variantAxes'> | undefined,
  node: Pick<InstanceNode, 'variants' | 'overrides'>
): string[] {
  if (!def || (def.componentId !== SECTION_COMPONENT_ID && def.provenance?.componentId !== SECTION_COMPONENT_ID)) return [];
  const axes = def.variantAxes ?? {};
  const height = Object.hasOwn(axes, 'height') ? axes.height : undefined;
  if (!Object.hasOwn(axes, 'position') || !height || !Object.hasOwn(height.options, FITS_CONTENT)) return [];
  const own = node.variants && Object.hasOwn(node.variants, 'height') ? node.variants.height : undefined;
  if (own !== undefined && typeof own !== 'string') return [];
  // A choice the axis no longer offers shows the axis default, as the generated site does.
  const chosen = own !== undefined && Object.hasOwn(height.options, own) ? own : height.default;
  if (chosen !== FITS_CONTENT) return [];
  // A Min height at any size makes room there. Only resting rules count: a state's rules are not where it stands.
  const root = node.overrides && Object.hasOwn(node.overrides, 'root') ? node.overrides.root : undefined;
  const room = Object.entries(root ?? {}).some(([scope, props]) => !scope.includes(':') && !makesNoRoom(props?.minHeight));
  return room ? [] : ['position'];
}

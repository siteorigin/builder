/**
 * Which rows of a section's list are hidden by styles of their own, and at which sizes, so a row whose picture is
 * missing from the page says why and leads to the setting that hides it (#6434).
 */
import type { ComponentDefinition, InstanceNode, ProjectState, ResponsiveScope, ResponsiveStyles } from '@shared/types';
import { keepWeakerHides } from '@engine/design-styles';
import { itemStylesOf, repeatedPartList } from '@shared/item-styles';
import { present, SIZES, type Size } from '@shared/layer-visibility';
import { partHiddenAt, renderedVisibility, sizesText } from '@shared/layers';

/** One part of a list item that the item's own Visibility hides. */
export interface HiddenItemPart {
  partId: string;
  /** The sizes it hides the part at, in size order. */
  sizes: Size[];
  /** What the row says: "Picture hidden on phone". */
  text: string;
}

/** An item's styles with its own Visibility taken away, as resetting it at every size leaves them: none when nothing else is set. */
function withoutVisibility(own: ResponsiveStyles): ResponsiveStyles | undefined {
  const out = structuredClone(own);
  for (const scope of ['base', ...SIZES] as const) {
    delete out[scope]?.hidden;
    if (out[scope] && !Object.keys(out[scope]).length) delete out[scope];
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * The parts of one item of `list` that its own Visibility hides, and where: the sizes the page hides the part at that
 * would show it without that setting. A part hidden for every item, or by custom CSS, is not this item's to show again.
 */
export function hiddenItemParts(
  state: ProjectState,
  def: ComponentDefinition,
  inst: InstanceNode,
  list: string,
  itemId: string
): HiddenItemPart[] {
  const out: HiddenItemPart[] = [];
  // In the order the component declares its parts, so the words stay put whichever was hidden first.
  for (const partId of Object.keys(def.parts)) {
    if (!Object.hasOwn(inst.itemOverrides ?? {}, partId) || repeatedPartList(def, partId) !== list) continue;
    const own = itemStylesOf(def, inst, partId, itemId);
    if (!own) continue;
    const node = def.tree?.nodes[def.parts[partId].nodeId];
    // As the stylesheet has it: a managed part's design and options, what every item shares, then the item's own.
    const hiddenWith = (styles: ResponsiveStyles | undefined) => {
      const item = styles && keepWeakerHides(def, inst, partId, styles);
      return node ? renderedVisibility(state, node, { def, inst, item }).hiddenAt : partHiddenAt(present([inst.overrides?.[partId], item]));
    };
    const otherwise = hiddenWith(withoutVisibility(own));
    const sizes = hiddenWith(own).filter((size) => !otherwise.includes(size));
    if (sizes.length) out.push({ partId, sizes, text: `${def.parts[partId].label} hidden ${sizesText(sizes)}` });
  }
  return out;
}

/**
 * The size to open Style at for the setting that hides a part of an item: where the hide seen in the preview is set, or
 * the first size's when the preview shows the part.
 */
export function hiddenItemScope(own: ResponsiveStyles | undefined, sizes: Size[], preview: Size): ResponsiveScope {
  const size = sizes.includes(preview) ? preview : sizes[0];
  if (own?.[size]?.hidden === true) return size;
  // A Wide screen takes Desktop's setting while it has none of its own.
  return size === 'wide' && own?.desktop?.hidden === true ? 'desktop' : 'base';
}

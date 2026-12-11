import type { ComponentDefinition, GraphNode, InstanceNode, ResponsiveStyles } from '@shared/types';
import { CONTAINER_SCOPES, isImageAppearPreset, parseStyleScopeKey } from '@shared/types';
import { customDisplay, resolveVisibility } from '@shared/styles';
import { SCREEN_SIZES, responsiveScopesAt, type ScreenSize } from '@shared/responsive-scopes';
import { backgroundAssetIds } from '@shared/background-image';
import { axesOf, selectedVariantStyles } from '@shared/variants';

/**
 * The display that shows a design's node again where nothing else sets one: what the theme gives this kind of
 * element (a bound appearance counts as a button); `revert` would fall back to the browser's default instead.
 */
export function naturalDisplay(node: GraphNode | undefined): string {
  // A picture entering is its frame, which lays the picture out as a flex box (see SoImage).
  if (node?.kind === 'image' && isImageAppearPreset(node.appear)) return 'flex';
  return node?.kind === 'image' || node?.kind === 'icon'
    ? 'block'
    : node?.kind === 'link'
      ? node.appearance === 'link' || node.appearance === 'plain'
        ? // One cut off with an ellipsis is a box of its own: inline, it would have nothing to clip in (#4525).
          node.styles?.base?.truncate === 'ellipsis'
          ? 'flow-root'
          : 'inline'
        : 'inline-flex'
      : 'revert';
}
/**
 * Whether a design, or a placement in it, shows a library picture in its background layers anywhere. Colors and
 * gradients alone are CSS like any other style: they ask nothing of the library.
 */
export function designHasMedia(def: ComponentDefinition): boolean {
  const tree = def.tree;
  if (!tree) return false;
  const pictures = (rs: ResponsiveStyles | undefined) =>
    !!rs && Object.values(rs).some((props) => !!props && backgroundAssetIds(props.backgroundImage).length > 0);
  return (
    Object.values(tree.nodes).some(
      (n) => pictures(n.styles) || (n.kind === 'instance' && Object.values(n.overrides ?? {}).some((o) => pictures(o)))
    ) || axesOf(def).some(([, a]) => Object.values(a.options).some((o) => Object.values(o.styles ?? {}).some((st) => pictures(st))))
  );
}
/**
 * An item's own rule is stronger than the part's design and shared rules, so a display it sets (its layout) would
 * also show it where those hide every item. In each size range where a weaker layer hides the part and the item says
 * nothing about its own visibility, the item stays hidden too.
 */
export function keepWeakerHides(def: ComponentDefinition, inst: InstanceNode, partId: string, own: ResponsiveStyles): ResponsiveStyles {
  const nodeId = def.parts[partId].nodeId;
  const layers = [def.tree?.nodes[nodeId]?.styles, ...selectedVariantStyles(def, inst.variants, nodeId), inst.overrides?.[partId]].filter(
    Boolean
  ) as ResponsiveStyles[];
  // What the weaker rules end on in a range, in cascade order: a hide, or a display that shows the part. Hides are
  // read folded, as the stylesheet writes them (see resolveVisibility); an explicit show writes a display of its own
  // (see unhider), and so does a layout. Within one rule visibility has the last word.
  const hiddenAt = (range: ScreenSize) => {
    let hidden = false;
    for (const raw of layers) {
      const folded = resolveVisibility(raw);
      for (const s of responsiveScopesAt(range)) {
        if (folded[s]?.hidden === true) hidden = true;
        else if (raw[s]?.hidden === false || raw[s]?.layout !== undefined) hidden = false;
      }
    }
    return hidden;
  };
  // An item that sets no display of its own shows wherever the weaker rules show the part. Where they lay it out by the
  // container's width, a hide for a whole screen size would hide it where the rest are shown: it is left to them.
  const writesDisplay = (rs: ResponsiveStyles | undefined) =>
    Object.entries(rs ?? {}).some(
      ([k, r]) =>
        !parseStyleScopeKey(k)?.state &&
        !!r &&
        typeof r === 'object' &&
        (r.layout !== undefined || r.hidden === false || customDisplay(r.customCss) !== undefined)
    );
  if (
    !writesDisplay(own) &&
    layers.some((l) => CONTAINER_SCOPES.some((c) => l[c]?.layout !== undefined || customDisplay(l[c]?.customCss) !== undefined))
  )
    return own;
  let out = own;
  const wrote = new Set<string>();
  for (const range of SCREEN_SIZES) {
    // The item's own visibility reaching this size (All sizes', or Desktop's on a Wide screen) decides it instead.
    if (responsiveScopesAt(range).some((s) => own[s]?.hidden !== undefined)) continue;
    // A hide written for a narrower size reaches this one (Desktop's, a Wide screen): it is kept there, or stopped
    // where the weaker rules show the part.
    const reached = responsiveScopesAt(range).some((s) => wrote.has(s));
    if (hiddenAt(range) === reached) continue;
    if (out === own) out = structuredClone(own);
    out[range] = { ...(out[range] ?? {}), hidden: !reached };
    if (!reached) wrote.add(range);
  }
  return out;
}

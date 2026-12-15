/**
 * Which screen sizes a layer's own styles hide it at, as the generated CSS decides: what Layers and the inspector
 * say (./layers), and what an entry feed asks of the sections above it (./entry-feed). It imports nothing that
 * leads back to either.
 */
import type { ComponentDefinition, GraphNode, InstanceNode, ProjectState, ResponsiveStyles } from './types';
import { CONTAINER_SCOPES } from './types';
import { SCREEN_SIZES, responsiveScopesAt, type ScreenSize } from './responsive-scopes';
import { hideKeptToBand, rangeDisplay, resolveVisibility } from './styles';
import { selectedVariantStyles } from './variants';

export type Size = ScreenSize;
export const SIZES: Size[] = [...SCREEN_SIZES];

/**
 * One record of styles that can hide a layer, as the generated CSS applies it. `tier` is how strongly its rules
 * apply: a component's design or a primitive's own styles (0), the options a placement chose (1), the
 * placement's overrides (2). `weaker` is what the generator checks before it writes a display that shows the
 * layer again for `hidden: false` (only options and overrides do that). `partId` is the placement override a
 * change writes; null for a record a placement does not edit.
 */
export type Layer = { styles?: ResponsiveStyles; tier: number; weaker?: ResponsiveStyles[]; partId?: string | null };

export const partOf = (def: ComponentDefinition | undefined, nodeId: string) =>
  def ? Object.entries(def.parts ?? {}).find(([, p]) => p?.nodeId === nodeId)?.[0] : undefined;
export const defOf = (state: ProjectState, n: InstanceNode) =>
  Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
export const present = (list: Array<ResponsiveStyles | undefined>) => list.filter((x): x is ResponsiveStyles => !!x);

/**
 * A node of a placed component's design as that placement shows it, in stylesheet order: the design's styles,
 * the options the placement chose (axis by axis), then the placement's overrides that style the node (for the
 * root, every part that is the root element, in the order the generator writes them).
 */
export function placedStyles(def: ComponentDefinition, n: InstanceNode, nodeId: string): Layer[] {
  const design = def.tree?.nodes[nodeId]?.styles;
  const axes = Object.entries(def.variantAxes ?? {});
  const chosen = selectedVariantStyles(def, n.variants, nodeId);
  const options: Layer[] = chosen.map((styles) => {
    // An option's "show" undoes a hide from the design or from any option of an earlier axis.
    const at = axes.findIndex(([, a]) => Object.values(a?.options ?? {}).some((o) => o?.styles?.[nodeId] === styles));
    const earlier = axes.slice(0, Math.max(0, at)).flatMap(([, a]) => Object.values(a?.options ?? {}).map((o) => o?.styles?.[nodeId]));
    return { styles, tier: 1, weaker: present([design, ...earlier]), partId: null };
  });
  const isRoot = nodeId === def.tree?.rootIds[0];
  const overrides = Object.keys(n.overrides ?? {})
    .sort()
    .filter((pid) => (pid === 'root' ? isRoot : def.parts?.[pid]?.nodeId === nodeId));
  // The part a change writes is the one Layers and the inspector name, even before it holds anything.
  const own = isRoot ? 'root' : partOf(def, nodeId);
  if (own && !overrides.includes(own)) overrides.push(own);
  return [
    { styles: design, tier: 0, partId: null },
    ...options,
    ...overrides.map((pid) => ({ styles: n.overrides?.[pid], tier: 2, weaker: present([design, ...chosen]), partId: pid }))
  ];
}

/**
 * The styles that decide whether a layer shows: a primitive's own; for a placed component, its design's root
 * as the placement shows it ("root" being what Layers' eye and the inspector write); for a part of a placement
 * (`partId`), the same for that part.
 */
export function visibilityStyles(state: ProjectState, n: GraphNode, partId?: string): Layer[] {
  // A repeat or a slot renders no element of its own, so nothing on it hides anything.
  if (n.kind === 'repeat' || n.kind === 'slot') return [];
  if (n.kind !== 'instance') return partId ? [] : [{ styles: n.styles, tier: 0 }];
  const def = defOf(state, n);
  const pid = partId ?? 'root';
  // A hand-edited definition may declare no parts at all.
  const declared = !!def?.parts && Object.hasOwn(def.parts, pid);
  const nodeId = declared ? def!.parts[pid]?.nodeId : pid === 'root' ? def?.tree?.rootIds[0] : undefined;
  if (def && nodeId) return placedStyles(def, n, nodeId);
  return def && (pid === 'root' || declared) ? [{ styles: n.overrides?.[pid], tier: 2, partId: pid }] : [];
}

/** A display the generated CSS gives the layer at one size: `none`, or one that shows it. */
/** `media`: the block a rule is written in, 0 for all sizes and then each size's, narrowest first: a Wide rule comes
 *  after every Desktop one, whatever layer either is from. */
type Decl = { tier: number; media: number; order: number; shown: boolean; by: 'base' | 'size' };

/**
 * The displays a rule's other values write, in the order the rule writes them (an arrangement, then custom
 * CSS; its own `hidden` comes after both): true for one that shows the layer, false for `display: none`.
 */
function otherDisplays(props: ResponsiveStyles['base']): boolean[] {
  const out: boolean[] = [];
  if (props?.layout !== undefined) out.push(true);
  if (typeof props?.customCss === 'string')
    for (const m of props.customCss.matchAll(/(?:^|[;\s{])display\s*:\s*([^;!}]+)/gi)) out.push(m[1].trim().toLowerCase() !== 'none');
  return out;
}

/**
 * The display rules the generator writes for these records at one size (see addRules, resolveVisibility and
 * unhider in the generator): a rule's own `hidden` comes after its other values; an every-size hide moves into
 * each size's block when some size shows the layer; a `hidden: false` from an option or override writes a
 * display only where something weaker hides the layer.
 */
function displaysAt(layers: Layer[], size: Size): Decl[] {
  const out: Decl[] = [];
  let order = 0;
  const add = (l: Layer, at: Size | null, shown: boolean, by: Decl['by']) =>
    out.push({ tier: l.tier, media: at === null ? 0 : 1 + SIZES.indexOf(at), order: order++, shown, by });
  for (const l of layers) {
    const input = l.styles;
    if (!input) continue;
    // The sizes whose rules reach this one, narrowest first: Desktop's reach a Wide screen, before Wide's own.
    const reaching = responsiveScopesAt(size).filter((s): s is Size => s !== 'base');
    const weakerHides = !!l.weaker?.some((w) => responsiveScopesAt(size).some((s) => w[s]?.hidden === true));
    const split = SIZES.some((z) => input[z]?.hidden === false);
    const folded = resolveVisibility(input);
    for (const shown of otherDisplays(input.base)) add(l, null, shown, 'base');
    if (input.base?.hidden === true && !split) add(l, null, false, 'base');
    if (input.base?.hidden === false && reaching.every((s) => input[s]?.hidden === undefined) && weakerHides) add(l, size, true, 'base');
    for (const s of reaching) {
      if (input[s]?.hidden === false && weakerHides) add(l, s, true, 'size');
      for (const shown of otherDisplays(input[s])) add(l, s, shown, 'size');
      // The hide the stylesheet writes here, folded: a narrower size's own stops short of a wider size shown again.
      if (folded[s]?.hidden === true && (s === size || !hideKeptToBand(folded, s)))
        add(l, s, false, input[s]?.hidden === true ? 'size' : 'base');
    }
  }
  return out;
}

/** Whether the layer is hidden at one size: the winning display rule is the stronger tier, then the one in the
 *  size's media block, then the later one. */
function decide(layers: Layer[], size: Size): Decl | null {
  let best: Decl | null = null;
  for (const d of displaysAt(layers, size)) {
    if (!best || d.tier > best.tier || (d.tier === best.tier && (d.media > best.media || (d.media === best.media && d.order > best.order))))
      best = d;
  }
  return best;
}

export interface OwnVisibility {
  /** The sizes the layer hides itself at, in size order. */
  hiddenAt: Size[];
  /** Where each hidden size's hide comes from: the every-size setting, or that size's own. */
  by: Partial<Record<Size, 'base' | 'size'>>;
}

export function visibilityOf(layers: Layer[]): OwnVisibility {
  const out: OwnVisibility = { hiddenAt: [], by: {} };
  for (const size of SIZES) {
    const d = decide(layers, size);
    if (d && !d.shown) (out.hiddenAt.push(size), (out.by[size] = d.by));
  }
  return out;
}

/**
 * Whether a layer shows at no width at all: hidden at every screen size, with no stronger rule for a container's width
 * that shows it where the page is that wide. A rule that hides the layer itself keeps it hidden whatever it arranges.
 */
export function neverShows(state: ProjectState, n: GraphNode): boolean {
  const layers = visibilityStyles(state, n);
  if (visibilityOf(layers).hiddenAt.length < SIZES.length) return false;
  return !layers.some(
    (l) =>
      CONTAINER_SCOPES.some((c) => rangeDisplay(l.styles?.[c]) === 'shown') &&
      // Only its own hide or a stronger one's beats it: container rules come after the screen sizes'.
      SIZES.some((size) => layers.every((by) => (by !== l && by.tier <= l.tier) || decide([by], size)?.shown !== false))
  );
}

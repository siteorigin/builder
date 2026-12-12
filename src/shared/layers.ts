/**
 * How Layers and the breadcrumb name a layer and describe its visibility. Pure functions over the project
 * state, so what a row says (to the eye and to a screen reader) can be tested without rendering it.
 */
import type {
  ComponentDefinition,
  ElementRef,
  GraphNode,
  InstanceNode,
  NodeTree,
  OwnerRef,
  ProjectState,
  ResponsiveStyles
} from '@shared/types';
import { propBindingSchema, propBindingValue } from '@shared/bindings';
import { codePartTextProps } from '@shared/code-text';
import { placementValue } from '@shared/prop-rules';
import { isBinding, refKey } from '@shared/types';
import { SCREEN_SIZES, responsiveScopesAt, type ScreenSize } from '@shared/responsive-scopes';
import { hideKeptToBand, resolveVisibility } from '@shared/styles';
import { richTextToPlain, toRichText } from '@shared/richtext';
import { sectionHeading } from '@shared/section-heading';
import { selectedVariantStyles } from '@shared/variants';
import { childLists, displayName, type ParentInfo } from '@engine/tree';

// ---------------------------------------------------------------------------
// What holds a layer
// ---------------------------------------------------------------------------

/**
 * Per tree, the nodes whose child lists name each node (by their key in `nodes`, as a walk down the tree reaches them):
 * by the name exactly as listed, and by the key a walk looks that name up under (a hand-edited list can hold the
 * number 7 for the node kept under "7"). Kept by the tree object, which the editor never changes in place (an edit
 * brings new trees), so what is found here is always that tree's own.
 */
const holderLists = new WeakMap<NodeTree, { exact: Map<unknown, string[]>; byKey: Map<string, string[]> }>();
/** Per tree, where findParent finds each node (parentOf), kept the same way. */
const parentLists = new WeakMap<NodeTree, Map<unknown, ParentInfo>>();
/** Per tree, the nodes holding a node (nodesHolding), for the few nodes last asked about. */
const holding = new WeakMap<NodeTree, Map<string, ReadonlySet<string>>>();

/** A node's child lists that are lists: one a hand edit left as something else holds nothing a walk can follow. */
const listsOf = (n: GraphNode) => childLists(n).filter((cl) => Array.isArray(cl.ids));

function holdersIn(tree: NodeTree) {
  let out = holderLists.get(tree);
  if (!out) {
    out = { exact: new Map(), byKey: new Map() };
    const add = <K>(map: Map<K, string[]>, id: K, key: string) => {
      const list = map.get(id);
      if (!list) map.set(id, [key]);
      else if (!list.includes(key)) list.push(key);
    };
    for (const [key, n] of Object.entries(tree.nodes))
      for (const cl of listsOf(n))
        for (const id of cl.ids as unknown[]) {
          add(out.exact, id, key);
          add(out.byKey, String(id), key);
        }
    holderLists.set(tree, out);
  }
  return out;
}

/**
 * What `findParent(tree, nodeId)` finds (the top level first, then the first child list naming the node, in the order
 * of the tree's nodes and their lists, at the node's first place in it), from one pass over the tree rather than a scan
 * of it for each call. A list a hand edit left as something else is passed over (findParent stopped there with an
 * error, as everything walking the tree did).
 */
export function parentOf(tree: NodeTree, nodeId: string): ParentInfo | null {
  let places = parentLists.get(tree);
  if (!places) {
    places = new Map();
    if (Array.isArray(tree.rootIds))
      for (const [index, id] of tree.rootIds.entries()) if (!places.has(id)) places.set(id, { parentId: null, list: tree.rootIds, index });
    for (const n of Object.values(tree.nodes))
      for (const cl of listsOf(n))
        for (const [index, id] of cl.ids.entries())
          if (!places.has(id)) places.set(id, { parentId: n.id, slot: cl.slot, list: cl.ids, index });
    parentLists.set(tree, places);
  }
  return places.get(nodeId) ?? null;
}

/**
 * Every node of the tree whose layers hold `nodeId`, however deep: each node `x` other than `nodeId` for which
 * `subtreeIds(tree, x)` includes it (that list always starts with `x`; here `nodeId` itself is in the set only when a
 * tree damaged by hand loops back to it), found once for the tree and node rather than by a walk from each `x`. As the
 * walk does, it looks a listed name up as a key on the way down, and compares it as listed with `nodeId` at the end.
 */
export function nodesHolding(tree: NodeTree, nodeId: string): ReadonlySet<string> {
  let seen = holding.get(tree);
  const known = seen?.get(nodeId);
  if (known) return known;
  const out = new Set<string>();
  // The node must be there, as subtreeIds asks it.
  if (tree.nodes[nodeId]) {
    const { exact, byKey } = holdersIn(tree);
    const queue: string[] = [];
    const reach = (h: string) => !out.has(h) && (out.add(h), queue.push(h));
    for (const h of exact.get(nodeId) ?? []) reach(h);
    for (let i = 0; i < queue.length; i++) for (const h of byKey.get(queue[i]) ?? []) reach(h);
  }
  if (!seen || seen.size >= 8) holding.set(tree, (seen = new Map()));
  seen.set(nodeId, out);
  return out;
}

// ---------------------------------------------------------------------------
// A row and the selection
// ---------------------------------------------------------------------------

/** The selection's key, and its key without a repeated item's path, for the selection last asked about: every row
 *  compares its own with them whenever the store changes. */
let lastKeys: { sel: ElementRef; key: string; bare: string } | null = null;
export function selectionKeysOf(sel: ElementRef): { key: string; bare: string } {
  if (lastKeys?.sel !== sel) lastKeys = { sel, key: refKey(sel), bare: refKey({ ...sel, itemPath: undefined }) };
  return lastKeys;
}

/** Whether a Layers row (`key` its reference's refKey) is the selection itself. */
export function isSelectedRow(
  sel: ElementRef | null,
  definitionMode: unknown,
  key: string,
  owner: OwnerRef,
  id: string,
  isDefRoot: boolean
): boolean {
  if (!sel) return false;
  const keys = selectionKeysOf(sel);
  // In component editing the canvas selects the definition's root through the placement; match it here. A part
  // of a component placed in the design is never that root, whatever its node is called inside that component.
  const defRoot = isDefRoot && !!definitionMode && sel.owner.kind !== 'component' && sel.instancePath.length === 1 && sel.nodeId === id;
  // A node of a component being edited, picked on the canvas in one repeated item, is still this row.
  return keys.key === key || defRoot || (owner.kind === 'component' && !!sel.itemPath?.length && keys.bare === key);
}

/**
 * Whether a Layers row holds the selection: a part of this component (at any depth), or anything nested inside this
 * container, judged by where the selection's outermost component sits in this tree; or a slot picked for Insert, of
 * this component or of one nested inside it.
 */
export function holdsSelection(
  tree: NodeTree,
  owner: OwnerRef,
  id: string,
  sel: ElementRef | null,
  slotTarget: { owner: OwnerRef; parentId: string } | null
): boolean {
  const anchor = sel && sel.owner.id === owner.id ? (sel.instancePath[0] ?? sel.nodeId) : null;
  const slotAt = slotTarget && slotTarget.owner.kind === owner.kind && slotTarget.owner.id === owner.id ? slotTarget.parentId : null;
  return (
    (!!anchor && (anchor === id ? !!sel!.instancePath.length : nodesHolding(tree, anchor).has(id))) ||
    (!!slotAt && (slotAt === id || nodesHolding(tree, slotAt).has(id)))
  );
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

export interface LayerLabel {
  /** What the row shows: the layer's own name, or its type and a short excerpt of its content. */
  label: string;
  /** The type ("Text", "Heading 2", "Button"), or the layer's own name when it has one. */
  kind: string;
  /** A short excerpt of the content, for an unnamed text, button or placed section ("empty" for blank text). */
  excerpt?: string;
  /** The layer has no content at all (an empty paragraph). */
  empty?: boolean;
  /** The whole description, for the accessible name and the tooltip. */
  full: string;
  /** What `label` says with the excerpt unshortened (up to what the accessible name reads), for a place with room to
   *  spare (the breadcrumb, a menu's heading), which shortens it to the width it has; a dense tree row keeps `label`.
   *  Left out where it would say the same as `label`. */
  long?: string;
}

/** The longest excerpt a row shows before the rest is left to its tooltip and accessible name. */
const EXCERPT_MAX = 40;
/** The most of the content the accessible name reads out. */
const FULL_MAX = 200;

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Cut text at a word boundary near `max` characters, with an ellipsis when anything was left out. */
export function clip(text: string, max: number): string {
  const chars = [...text];
  if (chars.length <= max) return text;
  const cut = chars.slice(0, max).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space > cut.length * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:!?–—-]+$/, '')}…`;
}

/** A node's own words: its text or a button's label, as one line; null when it has no words of its own. */
export function contentText(n: GraphNode): string | null {
  if (n.kind === 'text') {
    if (isBinding(n.text)) return null;
    return squash(typeof n.text === 'string' ? n.text : Array.isArray(n.text) ? richTextToPlain(toRichText(n.text)) : '');
  }
  if (n.kind === 'link') return isBinding(n.label) ? null : squash(String(n.label ?? ''));
  return null;
}

/**
 * Per code component, the text properties each of its parts shows (codePartTextProps reads the whole source), kept
 * with the source they were read from, so a source changed in place is read again.
 */
const codePartText = new WeakMap<ComponentDefinition, { source: string; byPart: Map<string, string[]> }>();

/** A value as words: plain text, rich text flattened, nothing for anything else (a binding the placement keeps). */
function wordsOf(v: unknown): string {
  if (typeof v === 'string' || typeof v === 'number') return squash(String(v));
  return Array.isArray(v) ? squash(richTextToPlain(toRichText(v))) : '';
}

/**
 * The words a part of a placement shows on it (#5235): in a managed design, the part's own text or button label with
 * the placement's settings filled in; in a code component, the text settings its source marks on the part. Empty when
 * the part has no words of its own (a wrapper, an image, an item of a list).
 */
export function partWords(state: ProjectState, n: InstanceNode, pid: string): string {
  const def = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
  const part = def && Object.hasOwn(def.parts, pid) ? def.parts[pid] : undefined;
  if (!def || !part) return '';
  const setting = (name: string) => (Object.hasOwn(def.properties, name) ? placementValue(def, n, name) : undefined);
  if (def.tree) {
    const node = Object.hasOwn(def.tree.nodes, part.nodeId) ? def.tree.nodes[part.nodeId] : undefined;
    const v = node?.kind === 'text' ? node.text : node?.kind === 'link' ? node.label : undefined;
    if (!isBinding(v)) return wordsOf(v);
    return '$prop' in v ? wordsOf(propBindingValue(setting(v.$prop), v)) : '';
  }
  if (!def.source) return '';
  let cached = codePartText.get(def);
  if (cached?.source !== def.source) codePartText.set(def, (cached = { source: def.source, byPart: new Map() }));
  const byPart = cached.byPart;
  let props = byPart.get(pid);
  if (!props) byPart.set(pid, (props = codePartTextProps(def.source, pid)));
  return props
    .filter((name) => {
      const type = Object.hasOwn(def.properties, name) ? def.properties[name].type : undefined;
      return type === 'string' || type === 'richtext';
    })
    .map((name) => wordsOf(setting(name)))
    .filter(Boolean)
    .join(' ');
}

/** For text or a button in a component's design that shows one of its settings: that setting's name. */
function boundTo(n: GraphNode, def: ComponentDefinition | undefined): string | null {
  const v = n.kind === 'text' ? n.text : n.kind === 'link' ? n.label : undefined;
  if (!def || !isBinding(v) || !('$prop' in v)) return null;
  return propBindingSchema(def.properties, v)?.label ?? null;
}

/**
 * The name Layers and the breadcrumb give a layer. A name the author gave always wins, whatever the content
 * says later. Otherwise text and buttons are told apart by their words, quoted ("Text “Meet the makers…”"), and
 * placed sections by their heading ("Testimonials “What clients say…”"); empty text says so ("Text (empty)"), words
 * that only repeat the kind are not said twice, and one in a component's design names the setting it shows
 * ("Text (Heading)"). `tree` is what holds the node, and `def` the component whose design that is, if any.
 */
export function layerLabel(state: ProjectState, tree: NodeTree, n: GraphNode, def?: ComponentDefinition): LayerLabel {
  const kind = displayName(state, n, def);
  const plain = { label: kind, kind, full: kind };
  if (n.name) return plain;
  const heading = n.kind === 'instance' ? sectionHeading(state, tree, n, def) : null;
  const words = heading && 'words' in heading ? heading.words : contentText(n);
  if (words === null) {
    const prop = heading && 'setting' in heading ? heading.setting : boundTo(n, def);
    return prop ? { label: `${kind} (${prop})`, kind, excerpt: prop, full: `${kind} (${prop})` } : plain;
  }
  if (!words) return { label: `${kind} (empty)`, kind, excerpt: 'empty', empty: true, full: `${kind}, empty` };
  // Words that only repeat the kind (a button still reading "Button") add nothing: "Button", not "Button “Button”".
  if (words.trim().toLocaleLowerCase() === kind.toLocaleLowerCase()) return plain;
  const excerpt = clip(words, EXCERPT_MAX);
  const whole = clip(words, FULL_MAX);
  return {
    label: `${kind} “${excerpt}”`,
    kind,
    excerpt,
    full: `${kind}: ${whole}`,
    ...(whole !== excerpt && { long: `${kind} “${whole}”` })
  };
}

// ---------------------------------------------------------------------------
// Visibility at each screen size
// ---------------------------------------------------------------------------

export type Size = ScreenSize;
export const SIZES: Size[] = [...SCREEN_SIZES];

/**
 * One record of styles that can hide a layer, as the generated CSS applies it. `tier` is how strongly its rules
 * apply: a component's design or a primitive's own styles (0), the options a placement chose (1), the
 * placement's overrides (2). `weaker` is what the generator checks before it writes a display that shows the
 * layer again for `hidden: false` (only options and overrides do that). `partId` is the placement override a
 * change writes; null for a record a placement does not edit.
 */
type Layer = { styles?: ResponsiveStyles; tier: number; weaker?: ResponsiveStyles[]; partId?: string | null };

const partOf = (def: ComponentDefinition | undefined, nodeId: string) =>
  def ? Object.entries(def.parts).find(([, p]) => p.nodeId === nodeId)?.[0] : undefined;
const defOf = (state: ProjectState, n: InstanceNode) =>
  Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
const present = (list: Array<ResponsiveStyles | undefined>) => list.filter((x): x is ResponsiveStyles => !!x);

/**
 * A node of a placed component's design as that placement shows it, in stylesheet order: the design's styles,
 * the options the placement chose (axis by axis), then the placement's overrides that style the node (for the
 * root, every part that is the root element, in the order the generator writes them).
 */
function placedStyles(def: ComponentDefinition, n: InstanceNode, nodeId: string): Layer[] {
  const design = def.tree?.nodes[nodeId]?.styles;
  const axes = Object.entries(def.variantAxes ?? {});
  const chosen = selectedVariantStyles(def, n.variants, nodeId);
  const options: Layer[] = chosen.map((styles) => {
    // An option's "show" undoes a hide from the design or from any option of an earlier axis.
    const at = axes.findIndex(([, a]) => Object.values(a.options).some((o) => o.styles?.[nodeId] === styles));
    const earlier = axes.slice(0, Math.max(0, at)).flatMap(([, a]) => Object.values(a.options).map((o) => o.styles?.[nodeId]));
    return { styles, tier: 1, weaker: present([design, ...earlier]), partId: null };
  });
  const isRoot = nodeId === def.tree?.rootIds[0];
  const overrides = Object.keys(n.overrides ?? {})
    .sort()
    .filter((pid) => (pid === 'root' ? isRoot : def.parts[pid]?.nodeId === nodeId));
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
function visibilityStyles(state: ProjectState, n: GraphNode, partId?: string): Layer[] {
  // A repeat or a slot renders no element of its own, so nothing on it hides anything.
  if (n.kind === 'repeat' || n.kind === 'slot') return [];
  if (n.kind !== 'instance') return partId ? [] : [{ styles: n.styles, tier: 0 }];
  const def = defOf(state, n);
  const pid = partId ?? 'root';
  const declared = !!def && Object.hasOwn(def.parts, pid);
  const nodeId = declared ? def!.parts[pid].nodeId : pid === 'root' ? def?.tree?.rootIds[0] : undefined;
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

function visibilityOf(layers: Layer[]): OwnVisibility {
  const out: OwnVisibility = { hiddenAt: [], by: {} };
  for (const size of SIZES) {
    const d = decide(layers, size);
    if (d && !d.shown) (out.hiddenAt.push(size), (out.by[size] = d.by));
  }
  return out;
}

/** A layer's own visibility at each size (a part of a placed component with `partId`). */
export function ownVisibility(state: ProjectState, n: GraphNode, partId?: string): OwnVisibility {
  return visibilityOf(visibilityStyles(state, n, partId));
}

/** A change to the `hidden` style of a layer (`partId` for a placement's override). */
export interface VisibilityEdit {
  partId?: string;
  scope: 'base' | Size;
  value: boolean | null;
}

/** A copy of the node with the edits made, to see what they leave. */
function withEdits(n: GraphNode, edits: VisibilityEdit[]): GraphNode {
  const out = structuredClone(n);
  for (const e of edits) {
    let styles: ResponsiveStyles;
    if (e.partId && out.kind === 'instance') styles = (out.overrides ??= {})[e.partId] ??= {};
    else styles = out.styles ??= {};
    const props = (styles[e.scope] ??= {});
    if (e.value === null) delete props.hidden;
    else props.hidden = e.value;
  }
  return out;
}

/**
 * Edits that make the layer hidden or shown at the given sizes, leaving any other size as it was. The smallest
 * change is tried first: settings that work against the goal are taken away (on every record a change can
 * write), then the every-size setting, then a setting of its own for each size that still disagrees, on the
 * record the inspector names first and then on the others. Empty when it is already that way, or when nothing
 * a change can write gets it there.
 */
function plan(
  state: ProjectState,
  n: GraphNode,
  partId: string | undefined,
  sizes: Size[],
  hide: boolean,
  everySize: boolean
): VisibilityEdit[] {
  const writable = visibilityStyles(state, n, partId).filter((l) => l.partId !== null);
  // The record a new setting goes in first: the one Layers and the inspector name ("root" for a placement).
  const main = writable.find((l) => l.partId === (partId ?? (n.kind === 'instance' ? 'root' : undefined))) ?? writable[0];
  if (!main) return [];
  const before = ownVisibility(state, n, partId).hiddenAt;
  const after = (edits: VisibilityEdit[]) => ownVisibility(state, withEdits(n, edits), partId).hiddenAt;
  const reaches = (edits: VisibilityEdit[]) => {
    const v = after(edits);
    return SIZES.every((z) => v.includes(z) === (sizes.includes(z) ? hide : before.includes(z)));
  };
  if (reaches([])) return [];
  type Set = (l: Layer, scope: 'base' | Size, value: boolean | null) => void;
  const build = (...steps: Array<(set: Set, edits: VisibilityEdit[]) => void>) => {
    const edits: VisibilityEdit[] = [];
    const set: Set = (l, scope, value) => {
      const at = edits.findIndex((e) => e.scope === scope && e.partId === l.partId);
      if (at >= 0) edits.splice(at, 1);
      if ((l.styles?.[scope]?.hidden ?? null) !== value) edits.push({ ...(l.partId ? { partId: l.partId } : {}), scope, value });
    };
    for (const step of steps) step(set, edits);
    return edits;
  };
  const clearContrary = (set: Set) => {
    for (const l of writable) {
      for (const z of sizes) if (l.styles?.[z]?.hidden === !hide) set(l, z, null);
      if (everySize && l.styles?.base?.hidden === !hide) set(l, 'base', null);
    }
    if (everySize && hide) set(main, 'base', true);
  };
  // Something no change can write hides it everywhere (the component's design): the placement shows it.
  const showAll = (set: Set) => everySize && !hide && set(main, 'base', false);
  const ownSizes = (l: Layer) => (set: Set, edits: VisibilityEdit[]) => {
    const now = after(edits);
    for (const z of sizes) if (now.includes(z) !== hide) set(l, z, hide);
    // A size's own setting reaches the wider sizes after it (Desktop's, Wide): each of those that moved is kept as it was.
    const moved = after(edits);
    for (const z of SIZES) if (!sizes.includes(z) && moved.includes(z) !== before.includes(z)) set(l, z, before.includes(z));
  };
  const order = [main, ...writable.filter((l) => l !== main).reverse()];
  const candidates = [
    () => build(clearContrary),
    () => build(clearContrary, showAll),
    ...order.map((l) => () => build(clearContrary, showAll, ownSizes(l))),
    // For one size, a setting of its own may be all it takes, where taking others away would move other sizes.
    ...(everySize ? [] : order.map((l) => () => build(ownSizes(l))))
  ];
  for (const candidate of candidates) {
    const edits = candidate();
    if (edits.length && reaches(edits)) return edits;
  }
  return [];
}

/** Show a layer again at one size only, leaving every other size as it is. */
export function showHereEdits(state: ProjectState, n: GraphNode, size: Size, partId?: string): VisibilityEdit[] {
  return plan(state, n, partId, [size], false, false);
}

/** Hide a layer at one size only. */
export function hideHereEdits(state: ProjectState, n: GraphNode, size: Size, partId?: string): VisibilityEdit[] {
  return plan(state, n, partId, [size], true, false);
}

/** Hide a layer at every size, or show it at every size: what each size said of its own goes too. */
export function everySizeEdits(state: ProjectState, n: GraphNode, hide: boolean): VisibilityEdit[] {
  return plan(state, n, undefined, SIZES, hide, true);
}

/** What hides a layer from above: a container, or a part of the component placement that holds it. */
export interface HiddenBy {
  /** The node of the layer's own tree that holds it (a container, or the placement whose part hides it). */
  id: string;
  /** For a part of that placement: the part, and the node of the component's design it is. */
  part?: { id: string; nodeId: string };
  /** What hides it ("Grid", "Section › Container", "Services grid › Icon badge"). */
  name: string;
  /** What selecting it picks: the same layer, or for a wrapper of the design that is not a part (which only the
   *  component's own editing reaches), the placement. */
  target: string;
  sizes: Size[];
}

/**
 * The nearest layer of a placement's design above `nodeId` (a node of that design) that hides at this size:
 * the design's own wrappers, with the placement's choices and overrides. The design's root is the placement
 * itself, which the caller checks.
 */
function hiddenInPlacement(state: ProjectState, tree: NodeTree, n: InstanceNode, nodeId: string, size: Size): HiddenBy | null {
  const def = defOf(state, n);
  const design = def?.tree;
  if (!def || !design) return null;
  const seen = new Set<string>([nodeId]);
  for (let q = parentOf(design, nodeId); q?.parentId && !seen.has(q.parentId); q = parentOf(design, q.parentId)) {
    seen.add(q.parentId);
    if (q.parentId === design.rootIds[0]) break;
    const node = design.nodes[q.parentId];
    if (!node || node.kind === 'repeat' || node.kind === 'slot') continue;
    const pid = partOf(def, q.parentId);
    const v = visibilityOf(placedStyles(def, n, q.parentId));
    if (v.hiddenAt.includes(size)) {
      const placement = layerLabel(state, tree, n).label;
      const name = `${placement} › ${pid ? def.parts[pid].label : layerLabel(state, design, node, def).label}`;
      return {
        id: n.id,
        ...(pid ? { part: { id: pid, nodeId: q.parentId } } : {}),
        name,
        target: pid ? name : placement,
        sizes: v.hiddenAt
      };
    }
  }
  return null;
}

/**
 * The nearest layer above a node in its own tree that hides at this size, and so hides the node too. Content
 * placed in a component's slot also sits inside the wrappers of that slot in the component's design, so a
 * placement that hides one of those (its Container part, say) hides the content as well.
 */
export function hiddenAncestor(state: ProjectState, tree: NodeTree, nodeId: string, size: Size): HiddenBy | null {
  const seen = new Set<string>([nodeId]);
  for (let p = parentOf(tree, nodeId); p?.parentId && !seen.has(p.parentId); p = parentOf(tree, p.parentId)) {
    seen.add(p.parentId);
    const up = tree.nodes[p.parentId];
    if (!up) break;
    if (up.kind === 'instance' && p.slot) {
      const slotNode = Object.values(defOf(state, up)?.tree?.nodes ?? {}).find((x) => x.kind === 'slot' && x.slot === p!.slot);
      const inside = slotNode && hiddenInPlacement(state, tree, up, slotNode.id, size);
      if (inside) return inside;
    }
    const v = ownVisibility(state, up);
    if (v.hiddenAt.includes(size)) {
      const name = layerLabel(state, tree, up).label;
      return { id: up.id, name, target: name, sizes: v.hiddenAt };
    }
  }
  return null;
}

/** The wrapper in a placement's design that hides the outlet of its slot `slot` at this size, if any. */
export function slotHiddenBy(state: ProjectState, tree: NodeTree, n: InstanceNode, slot: string, size: Size): HiddenBy | null {
  const slotNode = Object.values(defOf(state, n)?.tree?.nodes ?? {}).find((x) => x.kind === 'slot' && x.slot === slot);
  return slotNode ? hiddenInPlacement(state, tree, n, slotNode.id, size) : null;
}

const listJoin = (items: string[]) =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

/** A screen size in a command's or a note's words: "phone", "wide screens". */
export const sizeWords = (size: Size) => (size === 'wide' ? 'wide screens' : size);

/** "on phone", "on phone and tablet", or "at every size". */
export function sizesText(sizes: Size[]): string {
  return sizes.length === SIZES.length ? 'at every size' : `on ${listJoin(sizes.map(sizeWords))}`;
}

export interface RowVisibility {
  own: OwnVisibility;
  /** The layer hides itself in the preview being shown. */
  hiddenHere: boolean;
  /** A layer above hides it in the preview being shown (when it does not hide itself there). */
  hiddenBy: HiddenBy | null;
  /** What a screen reader hears after the name, and what the tooltip says (empty when it shows everywhere). */
  note: string;
}

/** A Layers row's visibility while the preview shows `size` (a part of the placement `n` with `partId`). */
export function rowVisibility(state: ProjectState, tree: NodeTree, n: GraphNode, size: Size, partId?: string): RowVisibility {
  const own = ownVisibility(state, n, partId);
  const hiddenHere = own.hiddenAt.includes(size);
  let hiddenBy: HiddenBy | null = null;
  if (!hiddenHere) {
    if (partId && n.kind === 'instance') {
      // A part sits inside its placement: first the design's wrappers around it, then the placement itself.
      const nodeId = defOf(state, n)?.parts[partId]?.nodeId;
      const placement = ownVisibility(state, n);
      hiddenBy =
        (nodeId ? hiddenInPlacement(state, tree, n, nodeId, size) : null) ??
        (placement.hiddenAt.includes(size)
          ? { id: n.id, name: layerLabel(state, tree, n).label, target: layerLabel(state, tree, n).label, sizes: placement.hiddenAt }
          : hiddenAncestor(state, tree, n.id, size));
    } else hiddenBy = hiddenAncestor(state, tree, n.id, size);
  }
  const notes: string[] = [];
  if (own.hiddenAt.length) notes.push(`hidden ${sizesText(own.hiddenAt)}`);
  if (hiddenBy) notes.push(`hidden ${sizesText([size])} because ${hiddenBy.name} is hidden ${sizesText(hiddenBy.sizes)}`);
  return { own, hiddenHere, hiddenBy, note: notes.join('; ') };
}

export interface EyeAction {
  /** The layer hides itself in the preview being shown. */
  pressed: boolean;
  /** What a click says it does ("Show on phone", "Hide at every size"). */
  action: string;
  edits: VisibilityEdit[];
}

/**
 * What a row's eye does in the preview being shown. It is pressed when the layer hides itself there. A click
 * on a pressed eye shows it again: on this size alone when this size's own setting hides it, otherwise at every
 * size. A click on an open eye hides it at every size, as the eye always has.
 */
export function eyeAction(state: ProjectState, n: GraphNode, size: Size): EyeAction {
  const own = ownVisibility(state, n);
  const face = eyeFace(own, size);
  const edits = !face.pressed
    ? everySizeEdits(state, n, true)
    : own.by[size] === 'size'
      ? showHereEdits(state, n, size)
      : everySizeEdits(state, n, false);
  return { ...face, edits };
}

/**
 * What the eye shows and says it does, from the layer's own visibility alone (eyeAction's, without planning the edits
 * a click makes): a row shows its eye on every render, and plans what it does only when it is clicked.
 */
export function eyeFace(own: OwnVisibility, size: Size): Omit<EyeAction, 'edits'> {
  if (own.hiddenAt.includes(size))
    return { pressed: true, action: own.by[size] === 'size' ? `Show on ${sizeWords(size)}` : 'Show at every size' };
  return { pressed: false, action: 'Hide at every size' };
}

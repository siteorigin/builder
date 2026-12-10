/**
 * Detaching a placement: one managed component instance on a page replaced by the ordinary page elements it renders,
 * as it renders them now. Properties become the values they show, each list item its own copy, conditions the
 * branches they pick, and the design's styles, the chosen variant options and the placement's own style changes one
 * set of styles per element that cascades the same. Slot content moves into place. Components placed inside the
 * design stay placements, given the values and styles they were shown with.
 */
import type {
  ComponentDefinition,
  DetachedFrom,
  ElementNode,
  GraphNode,
  InstanceNode,
  NodeTree,
  OwnerRef,
  ProjectState,
  PropSchema,
  ResponsiveStyles,
  StyleValue,
  TextNode,
  TokenProp
} from '@shared/types';
import {
  repeatProp,
  ELEMENT_ACTIONS,
  ELEMENT_TAGS,
  ICON_POSITIONS,
  TEXT_TAGS,
  isAppearDelay,
  isAppearFrom,
  isAppearPreset,
  isBinding,
  isBindingRef,
  slotChildren,
  slotFallback,
  stateInitial
} from '@shared/types';
import { propBindingSchema } from '@shared/bindings';
import type { Op } from '@shared/ops';
import { newId } from '@shared/ids';
import { richTextToPlain, toRichText } from '@shared/richtext';
import { isDateFieldValue } from '@shared/dates';
import { COPYRIGHT_PROP, shownCopyright } from '@shared/site-name';
import {
  containerVisibilityKept,
  flattenContainers,
  flattenStates,
  flattenStyles,
  hasStylePropRef,
  isStylePropRef,
  linkOf,
  styleBindingProblem,
  type StyleLayer
} from '@shared/styles';
import { groupLookup, partInInteractionGroup, withoutGroupStates } from '@shared/interaction-groups';
import { designLayers, selectedVariants } from '@shared/variants';
import { liveItemStyles } from '@shared/item-styles';
import { keepWeakerHides, naturalDisplay } from '@engine/design-styles';
import { nodeAxes } from '@shared/component-names';
import { defKey } from '@shared/component-paths';
import { effectiveProps, evaluate, filterShowsAt, rendersIn, type Scope } from '@generator/checks';
import {
  anchorsInUse,
  entranceCapable,
  entranceModifiers,
  fail,
  findParent,
  getNode,
  getTree,
  settledRoot,
  subtreeIds
} from '@engine/tree';
import { slotLandingProblem } from '@engine/slots';
import { loopMembers, readsItem, showsCollection } from '@engine/collection-sources';
import { repeatFilterProblem, wordsCapable } from '@engine/schema';
import { clone } from '@engine/install';

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined => (rec && Object.hasOwn(rec, key) ? rec[key] : undefined);
const TEXT_TAG_SET = new Set<string>(TEXT_TAGS);
const ELEMENT_TAG_SET = new Set<string>(ELEMENT_TAGS);

/**
 * A design's property values with each object's fields filled as the generator fills them: the stored field, else
 * the object's default for it, else the field's own default.
 */
function withObjectFields(def: ComponentDefinition, props: Record<string, unknown>): Record<string, unknown> {
  const out = { ...props };
  for (const [name, schema] of Object.entries(def.properties)) {
    const v = out[name];
    if (schema.type !== 'object') continue;
    // A value that is not an object (none stored, or a hand edit) shows the object's defaults.
    const stored = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
    const fallback = schema.default && typeof schema.default === 'object' ? schema.default : {};
    out[name] = {
      ...stored,
      ...Object.fromEntries(
        Object.entries(schema.fields).map(([k, f]) => [
          k,
          Object.hasOwn(stored, k) ? stored[k] : Object.hasOwn(fallback, k) ? fallback[k] : f.default
        ])
      )
    };
  }
  return out;
}

/** Where the walk is inside the design: the values in scope, the item of each list it is inside, and those lists. */
export interface At {
  scope: Scope;
  items: Record<string, string>;
  repeats: Array<{ id: string; item: string }>;
}

/**
 * Replace a page's placement of a managed component with the elements it renders. `copy` copies a subtree of the page
 * under fresh IDs (for slot content the design shows more than once).
 */
export function detachInstance(
  state: ProjectState,
  op: Op<'component.detachInstance'>,
  copy: (tree: NodeTree, nodeId: string) => string
): { nodeId: string; label: string } {
  if (op.owner.kind === 'shell')
    fail(
      'The header and footer are shared by every page, so their components cannot be detached. Use Make unique to change one on its own.'
    );
  if (op.owner.kind !== 'page')
    fail(
      'A component inside another component’s design cannot be detached. Detach the component that contains it where it is placed on a page.'
    );
  const tree = getTree(state, op.owner);
  const inst = getNode(tree, op.nodeId);
  if (inst.kind !== 'instance') fail(`Node "${op.nodeId}" is not a component placement.`);
  const def = own(state.components, inst.definitionId) ?? fail(`Missing definition "${inst.definitionId}".`);
  const label = inst.name ?? def.name;
  if (def.kind !== 'managed' || !def.tree)
    fail(`“${label}” is a code component: its markup is in its source, so it cannot be detached into elements.`);
  // Elements on a page have no UI state: they would only ever show where it starts, and its buttons would change nothing.
  // Its cards would become fixed links to posts, which only a post's own text can hold for now.
  if (Object.values(def.properties).some((p) => p.type === 'list' && p.feed === 'entries'))
    fail(
      `“${label}” lists posts that come and go with their collection, so it cannot be detached into elements. Use Make unique to change its design on this page alone.`
    );
  // Nor a list showing a collection's entries, which come and go with it: detached, it would freeze to its own items.
  const connected = Object.keys(inst.listSources ?? {}).find((p) => def.properties[p]?.type === 'list');
  if (connected !== undefined)
    fail(
      `“${label}” shows a collection’s entries in its ${def.properties[connected].label.toLowerCase()}, which come and go with the collection, so it cannot be detached into elements. Show its own items first, or use Make unique to change its design on this page alone.`
    );
  // A collection loop in its design (or in a design placed inside it) repeats entries the same way.
  if (showsCollection(state, def))
    fail(
      `“${label}” shows a collection’s entries in its design, which come and go with the collection, so it cannot be detached into elements. Use Make unique to change its design on this page alone.`
    );
  // A placement repeated by a page's collection loop shows each entry's fields: detached, every row would show one.
  if (loopMembers(tree).has(inst.id) && readsItem(inst))
    fail(
      `“${label}” shows each entry’s fields in the list it is repeated in, which elements detached from it would not keep. Unbind them first, or use Make unique to change its design on this page alone.`
    );
  if (Object.keys(def.state ?? {}).length)
    fail(`“${label}” has UI state its buttons change, which elements on a page would not keep. Remove its UI state first.`);
  // Nor can they filter themselves: a list whose category buttons show here would lose them.
  const placedScope: Scope = { props: withObjectFields(def, effectiveProps(state, def, inst, { props: {} })) };
  const filtering = Object.values(def.tree.nodes).find(
    (n) => n?.kind === 'repeat' && n.filter !== undefined && !repeatFilterProblem(def, n) && filterShowsAt(state, def, n, placedScope)
  );
  if (filtering?.kind === 'repeat')
    fail(
      `“${label}” filters its items by category here, which elements on a page would not keep. ${filtering.filter!.when ? 'Turn its filter off' : 'Give its items one category between them, or none,'} first.`
    );
  const design = def.tree;
  if (!settledRoot(design))
    fail(`“${label}” has no single element at the top of its design, so it cannot be detached. Fix its design first.`);
  const parent = findParent(tree, op.nodeId) ?? fail('This placement is not on the page.');
  const rootId = design.rootIds[0];
  const anchors = anchorsInUse(state, op.owner, op.nodeId);
  // The placement's anchor goes to what replaces it, as the design's root anchor did where it had none.
  const designAnchor = design.nodes[rootId].anchor;
  const rootAnchor = inst.anchor ?? (designAnchor && !anchors.has(designAnchor) ? designAnchor : undefined);
  if (rootAnchor) anchors.add(rootAnchor);
  const render = placementRenderer(state, { owner: op.owner, tree, inst, def: def as RenderedDesign, label, anchors }, copy);
  const { emit, added, slotUses } = render;
  {
    const before = groupLookup(tree);
    for (const slot of Object.keys(inst.slots ?? {}))
      for (const c of slotChildren(inst, slot))
        for (const id of subtreeIds(tree, c)) {
          const n = own(tree.nodes, id);
          if (n) render.keepShownGroups(n, before(id) !== null);
        }
  }

  // An object shows its defaults for fields the placement stores none for, in what it renders and what it decides.
  const props = withObjectFields(def, effectiveProps(state, def, inst, { props: {} }));
  const roots = emit(rootId, { scope: { props }, items: {}, repeats: [] });
  if (!roots.length)
    fail(
      `“${label}” shows nothing with its current settings, so there is nothing to detach. Delete it instead, or change its settings first.`
    );
  for (const slot of Object.keys(inst.slots ?? {})) {
    if (slotChildren(inst, slot).length && !slotUses.has(slot))
      fail(
        `“${label}” has content in its ${def.slots?.[slot]?.label ?? slot} that its current settings do not show. Move or remove that content first, so detaching keeps everything on the page.`
      );
  }
  const top = added.find((n) => n.id === roots[0])!;
  if (rootAnchor) top.anchor = rootAnchor;
  // The placement's entrance lands on what replaces it, as it did on the design's root: `none` turned the root's own
  // off, and keeps the site's motion style off what replaces it too.
  const appear = inst.appear === 'none' || isAppearPreset(inst.appear) ? inst.appear : undefined;
  if (appear && top.kind === 'element') top.appear = appear;
  else if (appear && top.kind === 'instance' && entranceCapable(state, own(state.components, top.definitionId))) top.appear = appear;
  // A heading's own reveal gave way to the placement's choice (none, or a box entrance a heading cannot keep).
  else if (appear && top.kind === 'text') delete top.appear;
  // So do its lift direction and wait, each where what replaces it takes one.
  const from = isAppearFrom(inst.appearFrom) ? inst.appearFrom : undefined;
  const delay = isAppearDelay(inst.appearDelay) ? inst.appearDelay : undefined;
  const takes =
    top.kind === 'element'
      ? { from: true, delay: true }
      : top.kind === 'instance'
        ? entranceModifiers(state, own(state.components, top.definitionId))
        : { from: false, delay: top.kind === 'text' };
  if (from && takes.from) (top as ElementNode | InstanceNode).appearFrom = from;
  if (delay !== undefined && takes.delay) (top as ElementNode | InstanceNode | TextNode).appearDelay = delay;
  // A choice of tags resolved to body text (a placement's paragraph) leaves no reveal behind on it.
  for (const n of added)
    if (n.kind === 'text' && (n.appear !== undefined || n.appearDelay !== undefined) && !wordsCapable(undefined, n)) {
      delete n.appear;
      delete n.appearDelay;
    }
  // Named as the placement was in Layers: its own name, or the component's.
  top.name = inst.name ?? def.name;
  for (const n of added) tree.nodes[n.id] = n;
  delete tree.nodes[op.nodeId];
  parent.list.splice(parent.index, 1, ...roots);
  // In another placement's slot, the elements must be what that slot takes.
  const holder = parent.slot !== undefined && parent.parentId ? tree.nodes[parent.parentId] : undefined;
  if (holder?.kind === 'instance') {
    const problem = slotLandingProblem(
      state,
      tree,
      holder,
      parent.slot!,
      roots,
      slotChildren(holder, parent.slot!).length - roots.length + 1
    );
    if (problem) fail(`${problem} Detaching “${label}” there would leave elements of its own. Move it out of that slot first.`);
  }
  return { nodeId: top.id, label };
}

/**
 * A design node's rules as one placement renders them: each that follows a site style property becomes a link to the
 * token the placement chose (or the property's default), so the copy keeps following later edits to that token. One
 * the generator writes nothing for (a property gone or of another group) is left out here too.
 */
function withChosenTokens(
  def: ComponentDefinition,
  node: GraphNode | undefined,
  rs: ResponsiveStyles | undefined,
  props: Record<string, unknown>
): ResponsiveStyles | undefined {
  if (!rs || !hasStylePropRef(rs)) return rs;
  const out: Record<string, unknown> = {};
  for (const [key, rules] of Object.entries(rs)) {
    if (!rules || typeof rules !== 'object') {
      out[key] = rules;
      continue;
    }
    const next: Record<string, StyleValue> = {};
    for (const [prop, v] of Object.entries(rules as Record<string, StyleValue>)) {
      if (!isStylePropRef(v)) next[prop] = v;
      else if (!styleBindingProblem(def, node, prop, v)) {
        const schema = def.properties[v.$prop] as TokenProp;
        next[prop] = { token: linkOf(Object.hasOwn(props, v.$prop) ? props[v.$prop] : undefined) ?? schema.default.token };
      }
    }
    if (Object.keys(next).length) out[key] = next;
  }
  return out as ResponsiveStyles;
}

/**
 * Where rendering a placement's design starts: its values, an object's fields filled as the generator fills them,
 * outside every list.
 */
export function placementStart(state: ProjectState, def: ComponentDefinition, inst: InstanceNode): At {
  return { scope: { props: withObjectFields(def, effectiveProps(state, def, inst, { props: {} })) }, items: {}, repeats: [] };
}

/** A managed design with its tree, as a placement renders it. */
export type RenderedDesign = ComponentDefinition & { tree: NodeTree };

/** One placement of a managed design, as `placementRenderer` renders it into the tree the placement is in. */
export interface RenderedPlacement {
  owner: OwnerRef;
  /** The tree the placement is in, which the rendered nodes are for. */
  tree: NodeTree;
  inst: InstanceNode;
  def: RenderedDesign;
  /** What refusals call the placement. */
  label: string;
  /** The anchors the tree (and those shown with it) already uses; each anchor a rendered node keeps is added. */
  anchors: Set<string>;
  /**
   * A design node's anchor that `anchors` already holds: without it, the rendered node goes without the anchor (an
   * earlier node on the page keeps it); it can refuse instead.
   */
  anchorTaken?: (anchor: string, src: GraphNode) => void;
}

/**
 * What renders one placement's managed design as plain nodes of the tree the placement is in, as it renders now:
 * `emit` turns one of the design's nodes into none, one, or one per list item, and collects every node it makes in
 * `added`, for the caller to put in the tree. `copy` copies a subtree of that tree under fresh IDs (for slot content the
 * design shows more than once).
 */
export function placementRenderer(state: ProjectState, place: RenderedPlacement, copy: (tree: NodeTree, nodeId: string) => string) {
  const { tree, inst, def, label, anchors } = place;
  const design = def.tree;
  const rootId = design.rootIds[0];
  const key = defKey(def.id);
  const chosen = selectedVariants(def, inst.variants);
  const option = (axis: string) => {
    const v = chosen[axis];
    return typeof v === 'string' ? v : def.variantAxes![axis].default;
  };
  const partNode = (pid: string) => own(def.parts, pid)?.nodeId ?? (pid === 'root' ? rootId : undefined);
  const overrideParts = Object.keys(inst.overrides ?? {}).sort();
  const itemParts = Object.keys(inst.itemOverrides ?? {}).sort();
  const slotUses = new Map<string, number>();
  const tooMuch = (): never =>
    fail(
      `“${label}” has more custom CSS on one element, across its design, options and placement, than one element can hold. Shorten some of it first.`
    );
  // State rules one element's own cannot reproduce: refused rather than detached into something that looks different.
  const states = (layers: StyleLayer[], link: boolean, beneath = 0): ResponsiveStyles =>
    flattenStates(layers, { beneath, link }) ??
    fail(
      `“${label}” has hover, selected, focus or pressed styles that its design, options and placement combine in a way one element’s styles cannot show exactly. Set each in one place (its design or this placement), as a whole property, first.`
    );
  /** The container ranges' rules the layers fold into, beside `rest` (what the other folds made): only where one element shows them as the layers did. */
  const containers = (layers: StyleLayer[], rest: ResponsiveStyles, beneath = 0): ResponsiveStyles => {
    const folded = flattenContainers(layers, { beneath });
    if (folded && containerVisibilityKept(layers, { ...rest, ...folded }, beneath)) return folded;
    fail(
      `“${label}” has styles for the width of the container around it that its design, options and placement combine with other styles in a way one element’s styles cannot show exactly. Set each property in one place (its design or this placement) first.`
    );
  };
  const added: GraphNode[] = [];
  // Names the galleries this detach makes, so each stays its own viewer group, apart from any other on the page.
  const groups = newId('g');
  // Rules of one class count from different components' designs: the one whose block comes later in the stylesheet
  // wins at every size (the generator writes each design's rules, media blocks included, in turn, in ID order).
  const defOrder = new Map(
    Object.values(state.components)
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((d, i) => [d.id, i])
  );
  const tie = (defId: string) => (defOrder.get(defId) ?? 0) / (defOrder.size + 1) / 10;

  // Group states no interaction group could show here stay unshown: on the page, a group around the placement would
  // reach them as the design's own rules never did.
  const designGroup = groupLookup(design);
  const placedInGroup = groupLookup(tree)(inst.id) !== null;
  const groupLookups = new Map<string, (nodeId: string) => string | null>();
  const shownHere = (styles: ResponsiveStyles | undefined, live: boolean) => (live ? styles : withoutGroupStates(styles));
  const partLive = (pid: string) => partInInteractionGroup(def, pid, placedInGroup, groupLookups);
  /** The nearest group around each node of a design, by its own groups (one lookup per design). */
  const lookupIn = (d: ComponentDefinition) => {
    let find = groupLookups.get(d.id);
    if (!find) groupLookups.set(d.id, (find = groupLookup(d.tree)));
    return find;
  };
  /**
   * A node of this page's that moves in among the design's nodes (what the placement put in a slot) keeps only the
   * group states a group showed where it was: the design's groups around the slot never reached it, and would now.
   */
  const keepShownGroups = (n: GraphNode, placed: boolean) => {
    if (!placed && n.styles) {
      const kept = withoutGroupStates(n.styles)!;
      if (Object.keys(kept).length) n.styles = kept;
      else delete n.styles;
    }
    if (n.kind !== 'instance') return;
    const d = own(state.components, n.definitionId);
    for (const pid of Object.keys(n.overrides ?? {}))
      if (!partInInteractionGroup(d, pid, placed, groupLookups)) n.overrides![pid] = withoutGroupStates(n.overrides![pid])!;
    for (const [pid, entry] of Object.entries(n.itemOverrides ?? {}))
      if (
        entry &&
        typeof entry === 'object' &&
        entry.items &&
        typeof entry.items === 'object' &&
        !partInInteractionGroup(d, pid, placed, groupLookups)
      )
        for (const item of Object.keys(entry.items)) entry.items[item] = withoutGroupStates(entry.items[item])!;
  };

  /** The layers of rules on one of the design's nodes for this placement, weakest first, as the stylesheets cascade them. */
  const layersFor = (nodeId: string, at: At, boost: number): StyleLayer[] => {
    const design = designLayers(def, nodeId, inst.variants);
    const designed = design.map((l) => l.styles);
    const live = designGroup(nodeId) !== null;
    const node = own(def.tree.nodes, nodeId);
    const layers: StyleLayer[] = design.map((l) => ({
      ...l,
      styles: shownHere(withChosenTokens(def, node, l.styles, at.scope.props), live),
      strength: l.strength + (boost ? tie(def.id) : 0)
    }));
    // Each shared change is two override classes, in the site stylesheet after every component's: it beats any
    // option's rule at every size. One item's own styles carry one class more. A part that is a placed component
    // takes two classes more than either.
    for (const pid of overrideParts)
      if (partNode(pid) === nodeId)
        layers.push({ styles: shownHere(inst.overrides![pid], partLive(pid)), strength: 3 + boost, wideColumns: true, unhides: designed });
    for (const pid of itemParts) {
      if (partNode(pid) !== nodeId) continue;
      const entry = liveItemStyles(def, inst, pid);
      const item = entry ? at.items[entry.list] : undefined;
      const mine = entry && item !== undefined ? own(entry.items, item) : undefined;
      if (!mine || typeof mine !== 'object') continue;
      layers.push({
        styles: shownHere(keepWeakerHides(def, inst, pid, mine), partLive(pid)),
        strength: 4 + boost,
        wideColumns: true,
        unhides: [...designed, own(inst.overrides, pid)]
      });
    }
    return layers;
  };

  /**
   * A bound value as it renders here; literals stay as they are. A field of an object property the placement stores
   * without that field shows the object's default for it.
   */
  const value = (v: unknown, at: At) => {
    const got = evaluate(v, at.scope);
    if (got === undefined && isBinding(v) && '$prop' in v && v.field !== undefined)
      return clone(propBindingSchema(def.properties, v)?.default);
    return clone(got);
  };

  /** The tags a node can render (as the generator's `tagChoices`), and the one it renders here. */
  const tagsOf = (n: GraphNode & { kind: 'text' | 'element' }, at: At): { tags: string[]; tag: string } => {
    const allowed = n.kind === 'text' ? TEXT_TAG_SET : ELEMENT_TAG_SET;
    const plain = n.kind === 'text' ? 'p' : 'div';
    if (!isBinding(n.tag)) {
      const tag = allowed.has(n.tag) ? n.tag : plain;
      return { tags: [tag], tag };
    }
    const schema: PropSchema | undefined =
      '$prop' in n.tag
        ? propBindingSchema(def.properties, n.tag)
        : '$item' in n.tag
          ? (own(at.scope.fields, n.tag.$item) as PropSchema | undefined)
          : undefined;
    const options = schema?.type === 'enum' ? schema.options.map((o) => o.value).filter((o) => allowed.has(o)) : [];
    const fallback = schema?.type === 'enum' && options.includes(schema.default) ? schema.default : (options[0] ?? plain);
    const v = value(n.tag, at);
    return { tags: [...options.filter((o) => o !== fallback), fallback], tag: typeof v === 'string' && options.includes(v) ? v : fallback };
  };
  const tagOf = (n: GraphNode & { kind: 'text' | 'element' }, at: At): string => tagsOf(n, at).tag;

  /** Words as a plain text node shows them: stored blocks as their plain text. */
  const text = (v: unknown) =>
    typeof v === 'string'
      ? v
      : typeof v === 'number' || typeof v === 'boolean'
        ? String(v)
        : Array.isArray(v)
          ? richTextToPlain(toRichText(v))
          : '';

  /**
   * The name a design's navigation landmark takes from its first child, a heading (the generator's
   * `labellingHeading`): the heading's words, or while a heading shown only with its own text is hidden, that
   * property's default. A page element has no such link, so it keeps the name as its own.
   */
  const landmarkName = (src: GraphNode & { kind: 'element' }, at: At): string => {
    const first = own(design.nodes, src.children[0]);
    if (at.repeats.length || first?.kind !== 'text' || first.rich || first.unless) return '';
    if (!tagsOf(first, at).tags.every((t) => /^h[2-6]$/.test(t))) return '';
    const guarded = !!first.when && isBinding(first.text) && JSON.stringify(first.when) === JSON.stringify(first.text);
    if (first.when && !guarded) return '';
    if (rendersIn(state, design, at.scope, first)) return text(value(first.text, at)).trim();
    const fallback = isBinding(first.text) && '$prop' in first.text ? propBindingSchema(def.properties, first.text)?.default : undefined;
    return typeof fallback === 'string' ? fallback.trim() : '';
  };
  const setOptional = (n: Record<string, unknown>, k: string, v: string) => {
    if (v) n[k] = v;
    else delete n[k];
  };

  /** One of the design's elements as a page element for this rendering, with its descendants. */
  const element = (src: Exclude<GraphNode, { kind: 'repeat' | 'slot' | 'instance' }>, at: At): string => {
    const n = clone(src) as typeof src & Record<string, unknown>;
    n.id = newId('n');
    delete n.when;
    delete n.unless;
    delete n.styles;
    // Its styles here are the design's flattened, not what the design's element started with (#4172).
    delete n.startStyles;
    delete n.anchor;
    // Its conditions go, and with them the UI state that would bring it into view.
    delete n.stateEnter;
    switch (n.kind) {
      case 'element': {
        const tagBound = isBinding(n.tag);
        n.tag = tagOf(n, at) as typeof n.tag;
        delete n.collapseEmpty;
        // An action on a bound tag never made the element a link: it stays a plain container.
        if (tagBound && n.action !== undefined) {
          delete n.action;
          delete n.link;
        } else {
          if (n.link !== undefined) {
            const link = value(n.link, at);
            if (link && typeof link === 'object') n.link = link as typeof n.link;
            else delete n.link;
          }
          if (n.action !== undefined) {
            const action = value(n.action, at);
            if (ELEMENT_ACTIONS.includes(action as never)) n.action = action as typeof n.action;
            else delete n.action;
          }
        }
        if (n.ariaLabel !== undefined) setOptional(n, 'ariaLabel', text(value(n.ariaLabel, at)).trim());
        if (n.tag === 'nav' && !n.ariaLabel && src.kind === 'element') setOptional(n, 'ariaLabel', landmarkName(src, at));
        n.children = [];
        break;
      }
      case 'text': {
        n.tag = tagOf(n, at) as typeof n.tag;
        const v = value(n.text, at);
        // A copyright line's `{year}` is read only from the property: as ordinary text it says the year it is now.
        const copyright =
          isBinding(n.text) &&
          '$prop' in n.text &&
          n.text.$prop === COPYRIGHT_PROP &&
          n.text.field === undefined &&
          def.properties[COPYRIGHT_PROP]?.type === 'string';
        n.text = n.rich ? toRichText(v) : copyright ? shownCopyright(text(v)) : text(v);
        if (n.datetime !== undefined) {
          const date = text(value(n.datetime, at)).trim();
          // A value that is not a date renders as ordinary text.
          if (date && isDateFieldValue(date, true)) n.datetime = date;
          else delete n.datetime;
        }
        if (n.link !== undefined) {
          const link = value(n.link, at);
          // Words that went nowhere stay plain words.
          if (!n.rich && link && typeof link === 'object' && (link as { type?: unknown }).type !== 'none') n.link = link as typeof n.link;
          else delete n.link;
        }
        break;
      }
      case 'image': {
        const img = value(n.image, at);
        n.image = img && typeof img === 'object' ? (img as typeof n.image) : { assetId: null, alt: '' };
        if (n.fallbackAlt !== undefined) setOptional(n, 'fallbackAlt', text(value(n.fallbackAlt, at)));
        break;
      }
      case 'link': {
        const link = value(n.link, at);
        n.link = link && typeof link === 'object' ? (link as typeof n.link) : { type: 'none', target: '' };
        n.label = text(value(n.label, at));
        // An empty look shows the label as plain words, as it did.
        n.appearance = text(value(n.appearance, at));
        if (n.icon !== undefined) setOptional(n, 'icon', text(value(n.icon, at)));
        if (n.iconPosition !== undefined) {
          const pos = value(n.iconPosition, at);
          if (ICON_POSITIONS.includes(pos as never)) n.iconPosition = pos as typeof n.iconPosition;
          else delete n.iconPosition;
        }
        if (n.ariaLabel !== undefined) setOptional(n, 'ariaLabel', text(value(n.ariaLabel, at)));
        // Only a design's buttons change UI state; on a page there is none to change.
        delete n.stateAction;
        break;
      }
      case 'icon':
        n.icon = text(value(n.icon, at));
        if (n.ariaLabel !== undefined) setOptional(n, 'ariaLabel', text(value(n.ariaLabel, at)));
        break;
      case 'divider':
        // Its shape and icon are literals, never bound: nothing to resolve.
        break;
    }
    const layers = layersFor(src.id, at, 0);
    const flat = {
      ...flattenStyles(layers, { link: src.kind === 'link', shownDisplay: () => naturalDisplay(src), tooMuch }),
      ...states(layers, src.kind === 'link')
    };
    const styles = { ...flat, ...containers(layers, flat) };
    // Values of their own, never the layers' objects: a later change to one (a picture replaced here) leaves the design alone.
    if (Object.keys(styles).length) n.styles = structuredClone(styles);
    const from = provenance(src);
    // An action repeated in a list moved through the viewer with the list's other items (in each outer item apart).
    const list = at.repeats.at(-1);
    if (n.kind === 'element' && n.action !== undefined && list)
      from.group = [groups, list.id, ...at.repeats.slice(0, -1).map((r) => r.item)].join('|');
    else delete from.group;
    n.detachedFrom = from;
    keepAnchor(n, src);
    added.push(n);
    if (n.kind === 'element' && src.kind === 'element') n.children = src.children.flatMap((c) => emit(c, at));
    return n.id;
  };

  /**
   * The classes a node had in the design, inert, for the theme's hooks: its node and each axis whose option class it
   * carried. A node detached before (and made into this component since) keeps the hooks it already had.
   */
  const provenance = (src: GraphNode): DetachedFrom => {
    if (src.detachedFrom && typeof src.detachedFrom === 'object') return clone(src.detachedFrom);
    const axes = src.id === rootId ? Object.keys(def.variantAxes ?? {}) : nodeAxes(def, src.id);
    const from: DetachedFrom = { component: key, node: src.id };
    if (axes.length) from.options = Object.fromEntries(axes.map((a) => [a, option(a)]));
    return from;
  };

  /**
   * What styles the element a component placed in the design renders as its root, beneath what this design gives it:
   * that component's own design, and through a root that is itself a placed component, the next design down, with
   * the change each design makes to the component at its root (three classes). Ties between designs go by their order
   * in the stylesheet. Undefined when a code component renders it: its own styles are not known here.
   */
  const rootChain = (first: InstanceNode): { layers: StyleLayer[]; code: boolean } => {
    const levels: StyleLayer[][] = [];
    let node: GraphNode | undefined = first;
    // The values in scope where each component is placed: options bound to them are chosen by them.
    let scope: Scope = { props: {} };
    let code = false;
    const seen = new Set<string>();
    while (node?.kind === 'instance') {
      const placed: InstanceNode = node;
      const d: ComponentDefinition | undefined = own(state.components, placed.definitionId);
      if (!d || seen.has(d.id)) break;
      seen.add(d.id);
      if (d.kind !== 'managed' || !d.tree) {
        code = true;
        break;
      }
      const chosen = Object.fromEntries(
        Object.entries(placed.variants ?? {}).map(([axis, v]) => [axis, isBindingRef(v) ? String(evaluate(v, scope) ?? '') : v])
      );
      const r: string = d.tree.rootIds[0];
      const next: GraphNode | undefined = own(d.tree.nodes, r);
      // Group states no group shows stay out: the generator writes none for them, so they win nothing here either.
      const rootGrouped = lookupIn(d)(r) !== null;
      // The values this placement gives the design: its rules that follow a property show the token chosen here.
      const given = withObjectFields(d, effectiveProps(state, d, placed, scope));
      const level: StyleLayer[] = designLayers(d, r, chosen).map((l) => ({
        ...l,
        styles: shownHere(withChosenTokens(d, next, l.styles, given), rootGrouped),
        strength: l.strength + tie(d.id)
      }));
      levels.push(level);
      if (next?.kind === 'instance' && next.overrides?.root)
        level.push({
          styles: shownHere(
            next.overrides.root,
            partInInteractionGroup(own(state.components, next.definitionId), 'root', rootGrouped, groupLookups)
          ),
          strength: 3 + tie(d.id),
          wideColumns: true,
          unhides: []
        });
      // An option bound to the design's UI state shows the one it starts at, as the generated site does.
      scope = { props: given, ...(d.state ? { ui: Object.fromEntries(Object.keys(d.state).map((k) => [k, stateInitial(d, k)])) } : {}) };
      node = next;
    }
    // The deepest design first: its layers are what each design above it shows again.
    const layers = levels.reverse().flat();
    for (const l of layers) if (l.strength >= 3) l.unhides = layers.filter((x) => x.strength < 3).map((x) => x.styles);
    return { layers, code };
  };

  /** A component placed in the design: still a placement, given the values, options and styles it renders with. */
  const placement = (src: InstanceNode, at: At): string => {
    const n = clone(src) as InstanceNode;
    n.id = newId('n');
    delete n.when;
    delete n.unless;
    delete n.styles;
    delete n.anchor;
    const inner = own(state.components, src.definitionId);
    n.props = {};
    for (const [k, v] of Object.entries(src.props)) {
      const resolved = isBinding(v) ? value(v, at) : clone(v);
      if (resolved !== undefined) n.props[k] = resolved;
    }
    if (src.variants) {
      const variants: Record<string, string> = {};
      for (const [axis, v] of Object.entries(src.variants)) {
        const picked = isBinding(v) ? evaluate(v, at.scope) : v;
        if (typeof picked === 'string' && inner?.variantAxes?.[axis] && Object.hasOwn(inner.variantAxes[axis].options, picked))
          variants[axis] = picked;
      }
      if (Object.keys(variants).length) n.variants = variants;
      else delete n.variants;
    }
    if (src.slots)
      n.slots = Object.fromEntries(
        Object.keys(src.slots).map((slot) => {
          const given = slotChildren(src, slot);
          const shown = given.flatMap((c) => emit(c, at));
          // Content the design gives that slot, hidden here, still keeps what the placed component shows of its own in an
          // empty slot out of it (only this placement's own slot handed on, as it is, gives it nothing). Left empty on the
          // page, that would show.
          if (given.length && !shown.length && !(given.length === 1 && handsOn(given[0])) && showsOwn(inner, slot))
            fail(
              `“${label}” would show what “${inner!.name}” shows in its empty “${inner!.slots?.[slot]?.label ?? slot}” slot once detached, where the content its design puts there is hidden now. Change its settings first.`
            );
          return [slot, shown];
        })
      );
    // What the design and the placement give its root lands on its own placement now, where it beats its design: only
    // what beat that design before goes there, so an option of its own that won still wins.
    const chain = rootChain(n);
    const beneath = chain.layers;
    // The design's own change to it is three classes: it beats every option, loses to the placement's four, and shows
    // again what the placed component's design hides.
    // Its overrides in the design followed a group of the design around it, or none: one with none stays unshown on
    // the page, where a group around the placement would reach it.
    const placedHere = designGroup(src.id) !== null;
    const shownPart = (pid: string, styles: ResponsiveStyles | undefined) =>
      shownHere(styles, partInInteractionGroup(inner, pid, placedHere, groupLookups));
    const nested: StyleLayer[] = src.overrides?.root
      ? [
          {
            styles: shownPart('root', src.overrides.root),
            strength: 3 + tie(def.id),
            wideColumns: true,
            unhides: beneath.map((l) => l.styles),
            marks: chain.code
          }
        ]
      : [];
    const layers = [...beneath, ...layersFor(src.id, at, 1), ...nested];
    const innerRoot = inner?.kind === 'managed' ? inner.tree?.rootIds[0] : undefined;
    const root = flattenStyles(layers, {
      beneath: beneath.length,
      wideColumns: true,
      link: !!innerRoot && inner?.tree?.nodes[innerRoot]?.kind === 'link',
      tooMuch,
      // A code component's own stylesheet styles its root as well, beyond what these layers show.
      unseen: chain.code,
      // What the stylesheet shows a placed component's root with: its own kind in this design (an instance: the browser's).
      shownDisplay: () => naturalDisplay(src)
    });
    Object.assign(root, states(layers, !!innerRoot && inner?.tree?.nodes[innerRoot]?.kind === 'link', beneath.length));
    Object.assign(root, containers(layers, root, beneath.length));
    const overrides = Object.fromEntries(Object.entries(src.overrides ?? {}).map(([pid, o]) => [pid, shownPart(pid, o)!]));
    delete overrides.root;
    if (Object.keys(root).length) overrides.root = root;
    if (Object.keys(overrides).length) n.overrides = clone(overrides);
    else delete n.overrides;
    // The design's classes it carried (forwarded to its root), for the theme's hooks there.
    n.detachedFrom = provenance(src);
    delete n.detachedFrom.group;
    keepAnchor(n, src);
    added.push(n);
    return n.id;
  };

  /** A design node's anchor, while the page has no other element with it. */
  const keepAnchor = (n: GraphNode, src: GraphNode) => {
    if (src.id === rootId || !src.anchor) return;
    if (anchors.has(src.anchor)) return void place.anchorTaken?.(src.anchor, src);
    n.anchor = src.anchor;
    anchors.add(src.anchor);
  };

  /** Whether a design node given to a nested slot is only this placement's own slot handed on, as it is (as the generator hands it on). */
  const handsOn = (id: string): boolean => {
    const n = own(design.nodes, id);
    return n?.kind === 'slot' && !slotFallback(n).length && !n.when && !n.unless && !!own(def.slots, n.slot);
  };

  /**
   * Whether a component may show something of its own in a slot left empty: its design's fallback there, code (which
   * can show anything while a slot is not given), or a component it hands that slot on to as it is, that may.
   */
  const ownShown = new Map<string, boolean>();
  const showsOwn = (c: ComponentDefinition | undefined, slot: string, depth = 0): boolean => {
    if (!c || depth > 1000) return false;
    if (c.kind === 'code') return true;
    // Each design and slot is worked out once, however many paths reach it (and a loop reached again is no answer).
    const key = `${c.id}|${slot}`;
    if (ownShown.has(key)) return ownShown.get(key)!;
    ownShown.set(key, false);
    const nodes = c.tree?.nodes ?? {};
    const shown = Object.values(nodes).some((x) => {
      if (x.kind === 'slot') return x.slot === slot && slotFallback(x).length > 0;
      if (x.kind !== 'instance') return false;
      return Object.keys(x.slots ?? {}).some((k) => {
        const ids = slotChildren(x, k);
        const only = ids.length === 1 ? own(nodes, ids[0]) : undefined;
        return (
          only?.kind === 'slot' &&
          only.slot === slot &&
          !slotFallback(only).length &&
          !only.when &&
          !only.unless &&
          showsOwn(own(state.components, x.definitionId), k, depth + 1)
        );
      });
    });
    ownShown.set(key, shown);
    return shown;
  };

  /** The page nodes one of the design's nodes renders as here: none, one, or one per list item. */
  const emit = (id: string, at: At): string[] => {
    const src = own(design.nodes, id);
    if (!src || !rendersIn(state, design, at.scope, src)) return [];
    switch (src.kind) {
      case 'repeat': {
        const list = repeatProp(src) ?? '';
        const schema = own(def.properties, list);
        const rows = evaluate(src.list, at.scope);
        const fields = schema?.type === 'list' ? schema.fields : undefined;
        return (Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : []).flatMap((item) => {
          const id = String(item?.id ?? '');
          const inner: At = {
            scope: { ...at.scope, item, fields },
            items: { ...at.items, [list]: id },
            repeats: [...at.repeats, { id: src.id, item: id }]
          };
          return src.children.flatMap((c) => emit(c, inner));
        });
      }
      case 'slot': {
        const content = slotChildren(inst, src.slot);
        // Left empty, the slot shows the design's fallback, made the page's own like the rest of the design.
        if (!content.length) return slotFallback(src).flatMap((c) => emit(c, at));
        const uses = slotUses.get(src.slot) ?? 0;
        slotUses.set(src.slot, uses + 1);
        // The content moves here; a slot the design shows again (once per list item) gets its own copies.
        return uses === 0 ? [...content] : content.map((c) => copy(tree, c));
      }
      case 'instance':
        return [placement(src, at)];
      default:
        return [element(src, at)];
    }
  };

  return { emit, added, slotUses, keepShownGroups };
}

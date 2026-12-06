/** Component operations (`component.*`) and storefront templates (`storefront.*`). */
import { withProp } from '@shared/bindings';
import { type ProjectState, type ComponentDefinition, SCHEMA_VERSION, type NodeTree, type InstanceNode, type PropSchema, isEntryBinding, conditionRef, type Binding, isBinding, isComparison, type StyleValue, type GraphNode, type RichText, isAppearPreset, isAppearFrom, isAppearDelay, type LinkValue, type RichSpan, isBindingRef, type ListItem } from '@shared/types';
import { groupLookup, hasGroupStyles, partInInteractionGroup } from '@shared/interaction-groups';
import type { Op } from '@shared/ops';
import { partStyleControls, hasStylePropRef, isStylePropRef, styleSetFor } from '@shared/styles';
import { slugify } from '@shared/routes';
import { hasStorefront, customTemplate, customizedDefault, setTemplate } from './storefront-templates';
import { shellLanguage } from '@shared/shell-languages';
import { newId } from '@shared/ids';
import { projectDefinitionId, PROJECT_DEFINITION_ID } from '@shared/component-ids';
import { feedRowFields } from '@shared/entry-feed';
import { variantOptions } from '@shared/variants';
import { CUSTOM_DIR, designHasMedia, generateStandaloneComponent, variantProp, codeTakesBlocks } from '@generator/index';
import { slotsInsideCards } from '@generator/card-links';
import { iconTokenPlaces } from './image-uses';
import { labelKeyFor } from '@generator/checks';
import { designPublishesTable } from '@generator/table-content';
import { showsCollection } from './collection-sources';
import { fail, instancesOf, findParent, subtreeIds, displayName, getNode, childLists, codePlacesClass, getTree } from './tree';
import { clone } from './install';
import { usesState, bindingSlots, enclosingList, isProtoKey, checkPropName, normalizeProperties } from './schema';
import { slotDecl, takesComponent, slotAccepts } from './slots';
import { uniqueCopyName, directDependencies, declareCodeNames } from './definitions';
import type { ApplyContext, OpResult } from './apply-types';
import { editableTree, instanceTarget, own, sourceHash } from './apply-helpers';
import { copySubtree, refuseItemStylesInto } from './apply-pages';
import { primitiveNode, slotLanding } from './apply-nodes';

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

function projectDefId(name: string, prefix = 'proj'): string {
  return projectDefinitionId(name, prefix);
}

/**
 * A new managed project component holding one empty container, its root, ready for elements inserted into it. The
 * editor may name its ID, so the batch that creates it can also place it; any other ID is the engine's own.
 */
export function componentCreate(state: ProjectState, op: Op<'component.create'>): OpResult {
  const name = op.name.trim();
  if (!name) fail('A component needs a name.');
  if (op.definitionId !== undefined) {
    if (!PROJECT_DEFINITION_ID.test(op.definitionId)) fail(`"${op.definitionId}" is not a project component ID.`);
    if (Object.hasOwn(state.components, op.definitionId)) fail(`Component "${op.definitionId}" already exists.`);
  }
  let id = op.definitionId ?? projectDefId(name);
  // A random suffix can repeat one already in use: never put the new design in place of an existing one.
  while (Object.hasOwn(state.components, id)) id = projectDefId(name);
  const [root] = primitiveNode(state, 'container');
  const def: ComponentDefinition = {
    schemaVersion: SCHEMA_VERSION,
    id,
    componentId: `project.${slugify(name) || 'component'}`,
    contractVersion: 1,
    kind: 'managed',
    owner: 'project',
    name,
    description: op.description?.trim() || 'Project component.',
    category: 'custom',
    tags: ['custom', 'project'],
    icon: 'component',
    properties: {},
    parts: { root: { nodeId: root.id, label: 'Root', ...withControls(root) } },
    tree: { rootIds: [root.id], nodes: { [root.id]: root } },
    provenance: { createdBy: 'user' },
    license: 'Project'
  };
  state.components[id] = def;
  return { definitionId: id, rootNodeId: root.id };
}

/** A storefront template made the project's own (engine/storefront-templates.ts): the one it already has, when it has one. */
export function storefrontCustomize(state: ProjectState, op: Op<'storefront.customize'>): OpResult {
  if (!hasStorefront(state.site)) fail('The site is not connected to a Shopify store, so it has no storefront templates.');
  const own = customTemplate(state, op.kind);
  if (own) return { definitionId: own.id, rootNodeId: own.tree!.rootIds[0] };
  const def = customizedDefault(state, op.kind);
  do def.id = projectDefId(def.name);
  while (Object.hasOwn(state.components, def.id));
  state.components[def.id] = def;
  setTemplate(state.site, op.kind, def.id);
  return { definitionId: def.id, rootNodeId: def.tree!.rootIds[0] };
}

export function copyDefinition(state: ProjectState, def: ComponentDefinition, name: string): ComponentDefinition {
  const copy = clone(def);
  copy.id = projectDefId(name);
  copy.owner = 'project';
  copy.name = name;
  copy.componentId = `project.${slugify(name) || 'component'}`;
  copy.category = def.category === 'shell' ? 'shell' : 'custom';
  copy.provenance = { ...copiedProvenance(def), forkedFrom: def.id, createdBy: 'user' };
  if (copy.kind === 'code') {
    copy.sourcePath = `${CUSTOM_DIR}/${pascal(name)}-${copy.id.slice(-5).replace(/[^A-Za-z0-9]/g, '')}.svelte`;
    copy.source ??= '';
    // The controls a release part offers are partly derived from its being the release's (partStyleControls): the copy
    // keeps them, written into its parts, since no tree says what its code draws.
    if (def.owner === 'theme') {
      for (const [k, part] of Object.entries(copy.parts)) {
        const offered = partStyleControls(def, k);
        if (offered) part.styleControls = offered;
      }
    }
  }
  state.components[copy.id] = copy;
  return copy;
}

function pascal(name: string): string {
  const words = name.replace(/[^a-zA-Z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  const out = words.map((w) => w[0].toUpperCase() + w.slice(1)).join('');
  return /^[A-Za-z]/.test(out) ? out : `Component${out}`;
}

/** Fork a theme-owned definition and rebind every use to the project-owned copy. */
export function ensureProjectOwned(state: ProjectState, defId: string): string {
  const def = own(state.components, defId) ?? fail(`Component "${defId}" does not exist.`);
  if (def.owner === 'project') return def.id;
  const copy = copyDefinition(state, def, def.name);
  copy.componentId = def.componentId;
  copy.category = def.category;
  // Theme-owned definitions are fixed theme data: uses inside them stay on the theme original.
  for (const { node, owner } of instancesOf(state, def.id)) {
    if (owner.kind === 'component' && state.components[owner.id]?.owner !== 'project') continue;
    node.definitionId = copy.id;
  }
  return copy.id;
}

export function makeUnique(state: ProjectState, op: Op<'component.makeUnique'>): OpResult {
  const { node, def, tree } = instanceTarget(state, op.owner, op.nodeId);
  const copy = copyDefinition(state, def, op.name?.trim() || uniqueCopyName(state, def.name));
  rebindTo(state, tree, node, def, copy);
  return { definitionId: copy.id };
}

/**
 * A copy of a definition for some of its placements: the placements a change covers move to one project copy
 * they share, and every other keeps the original, which stays available to insert.
 */
export function forkPlacements(state: ProjectState, op: Op<'component.fork'>): OpResult {
  const def = own(state.components, op.definitionId) ?? fail(`Component "${op.definitionId}" does not exist.`);
  const seen = new Set<string>();
  const uses = (op.placements ?? []).map(({ owner, nodeId }) => {
    const key = JSON.stringify([owner.kind, owner.id, nodeId]);
    if (seen.has(key)) fail(`"${nodeId}" is listed twice in placements.`);
    seen.add(key);
    const { node, tree } = instanceTarget(state, owner, nodeId);
    if (node.definitionId !== def.id) fail(`"${nodeId}" is not a placement of “${def.name}”.`);
    return { node, tree };
  });
  const of = instancesOf(state, def.id).length;
  const copy = copyDefinition(state, def, uniqueCopyName(state, def.name));
  for (const { node, tree } of uses) rebindTo(state, tree, node, def, copy);
  return { definitionId: copy.id, moved: uses.length, of };
}

/** Move one placement to a copy of its definition. The slot it sits in must take the copy too: one that names the
 *  original by its ID takes only the original. */
function rebindTo(state: ProjectState, tree: NodeTree, node: InstanceNode, def: ComponentDefinition, copy: ComponentDefinition) {
  const at = findParent(tree, node.id);
  const holder = at?.parentId && Object.hasOwn(tree.nodes, at.parentId) ? tree.nodes[at.parentId] : undefined;
  const decl = holder?.kind === 'instance' && at?.slot !== undefined ? slotDecl(state, holder, at.slot) : undefined;
  if (decl && !takesComponent(decl, copy))
    fail(`The “${decl.label}” slot of “${state.components[(holder as InstanceNode).definitionId]?.name ?? 'its component'}” takes ${slotAccepts(decl, state)}, not a copy of “${def.name}”. Move it out of the slot first.`);
  node.definitionId = copy.id;
}

/**
 * A component made of part of a document keeps what it holds, but not the interaction groups around it: a group state
 * a group outside it shows now would no longer show (a design's own rules follow only its own groups). Refused, naming
 * the element, rather than turning the effect off unseen.
 */
function refuseGroupStylesOut(state: ProjectState, tree: NodeTree, rootId: string) {
  const ids = new Set(subtreeIds(tree, rootId));
  const nearest = groupLookup(tree);
  const lookups = new Map<string, (nodeId: string) => string | null>();
  // The ancestors of a node inside what is taken come before those outside it, so the nearest group decides.
  const inside = (id: string) => {
    const g = nearest(id);
    return g !== null && ids.has(g);
  };
  for (const id of ids) {
    const n = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
    if (!n) continue;
    const before = nearest(id) !== null;
    const lost = (hasGroupStyles(n.styles) && before && !inside(id)) ||
      (n.kind === 'instance' &&
        Object.entries(n.overrides ?? {}).some(([pid, o]) => hasGroupStyles(o) && partInInteractionGroup(state.components[n.definitionId], pid, before, lookups) && !partInInteractionGroup(state.components[n.definitionId], pid, inside(id), lookups)));
    if (lost)
      fail(`“${displayName(state, n)}” has styles for while its card is hovered or has focus, from an interaction group around what the component would hold, which it would no longer follow. Make the component from the card itself, or reset those styles first.`);
  }
}

export function createFromNode(state: ProjectState, op: Op<'component.createFromNode'>): OpResult {
  const tree = editableTree(state, op.owner);
  const root = getNode(tree, op.nodeId);
  const info = findParent(tree, op.nodeId) ?? fail('Node is not attached.');
  if (root.kind === 'slot' || root.kind === 'repeat') fail('Select an element rather than a slot or repeat to create a component.');
  refuseItemStylesInto(state, tree, subtreeIds(tree, op.nodeId), 'every placement of a component shares its items.');
  if (op.owner.kind !== 'component') refuseCodeRootStylesInto(state, tree, subtreeIds(tree, op.nodeId));
  refuseGroupStylesOut(state, tree, op.nodeId);
  // UI state belongs to the design that declares it; the new component would read or change state it does not have.
  if (usesState(subtreeIds(tree, op.nodeId).flatMap((id) => (tree.nodes[id] ? [tree.nodes[id]] : []))))
    fail('Part of this content reads or changes the UI state of the component around it, which a component of its own would not have. Remove those conditions and button actions first.');
  const ownerDef = op.owner.kind === 'component' ? state.components[op.owner.id] : undefined;
  const defTree: NodeTree = { rootIds: [], nodes: {} };
  const properties: Record<string, PropSchema> = {};
  const props: Record<string, unknown> = {};
  const slots: NonNullable<ComponentDefinition['slots']> = {};
  const instSlots: NonNullable<InstanceNode['slots']> = {};
  const used = new Set<string>();
  const propName = (base: string) => {
    let n = base;
    let i = 2;
    while (used.has(n)) n = `${base}${i++}`;
    used.add(n);
    return n;
  };
  const parts: ComponentDefinition['parts'] = {};
  const rootCopy = copySubtree(tree, defTree, op.nodeId, state);
  defTree.rootIds = [rootCopy];
  // An entry's fields are a layout's alone: a component has no entry to read them from.
  if (Object.values(defTree.nodes).some((n) => bindingSlots(n).some((sl) => isEntryBinding(conditionRef(sl.value) ?? sl.value))))
    fail('This shows fields of the entry, which a component cannot read. Unbind them first, or keep it in the layout.');
  const rootNode = defTree.nodes[rootCopy];
  // A component can be placed many times, so its root cannot hold a page-unique anchor: the placement keeps it.
  const anchor = rootNode.anchor;
  delete rootNode.anchor;
  // So does a language's own header or footer: the placement shows on that language's pages (shared/shell-languages.ts).
  const language = shellLanguage(rootNode);
  delete rootNode.language;
  // The root's entrance stays with the placement too, so the section enters as before and the next one chooses its own.
  const appear = rootNode.kind === 'element' || rootNode.kind === 'instance' ? rootNode.appear : undefined;
  // Its lift direction and wait go with it, so the placement shows the entrance the element had.
  const appearFrom = rootNode.kind === 'element' || rootNode.kind === 'instance' ? rootNode.appearFrom : undefined;
  const appearDelay = rootNode.kind === 'element' || rootNode.kind === 'instance' ? rootNode.appearDelay : undefined;
  if (rootNode.kind === 'element' || rootNode.kind === 'instance') {
    delete rootNode.appear;
    delete rootNode.appearFrom;
    delete rootNode.appearDelay;
  }
  // A section made into a component (with the content in its slots) is still called what it was, and its placements
  // offer the styles the section's own root offers.
  const named = root.name ?? (root.kind === 'instance' ? displayName(state, root) : undefined);
  parts.root = { nodeId: rootCopy, label: named ?? 'Root', ...(rootNode.kind === 'instance' ? rootControls(state, rootNode) : withControls(rootNode)) };

  if (ownerDef) {
    // Inside a definition the selection may already show the owner's properties, list item fields and slots.
    // They become properties and slots of the new component, passed straight through by the new instance.
    const outerList = enclosingList(ownerDef, op.nodeId);
    const hoisted = new Map<string, string>();
    const hoist = (b: Binding): Binding => {
      if ('$entry' in b) fail('A component cannot show an entry field: only a collection layout can.');
      const isProp = '$prop' in b;
      const key = isProp ? `p:${b.$prop}` : `i:${b.$item}`;
      let name = hoisted.get(key);
      if (!name) {
        const src = isProp ? b.$prop : b.$item;
        const schema = isProp ? own(ownerDef.properties, b.$prop) : outerList ? own(outerList.fields, b.$item) : undefined;
        if (!schema) fail(`The selection uses "${src}", which "${ownerDef.name}" does not define.`);
        name = propName(src);
        properties[name] = clone(schema);
        // An object field moves with its whole object, which the new component reads the same field of.
        props[name] = isProp ? { $prop: b.$prop } : clone(b);
        hoisted.set(key, name);
      }
      return isProp ? withProp(b, name) : { $prop: name };
    };
    const walk = (id: string, innerRepeat: boolean) => {
      const n = defTree.nodes[id];
      if (!n) return;
      // List item fields inside a repeat that is part of the selection still belong to that repeat.
      const fix = <T,>(v: T): T => (isBinding(v) && !('$item' in v && innerRepeat) ? (hoist(v) as T) : v);
      // A compared condition keeps its comparison; only the value it reads moves to the new property.
      for (const slot of bindingSlots(n)) {
        if (isComparison(slot.value)) slot.set({ ...slot.value, ref: fix(slot.value.ref) });
        else if (isBinding(slot.value)) slot.set(fix(slot.value));
      }
      // A style that follows one of the owner's properties follows the new component's copy of it, passed straight through.
      if (hasStylePropRef(n.styles))
        for (const rules of Object.values(n.styles!)) for (const [k, v] of Object.entries(rules ?? {})) if (isStylePropRef(v)) rules[k] = hoist(v) as StyleValue;
      if (n.kind === 'slot') {
        const decl = own(ownerDef.slots ?? {}, n.slot);
        if (decl && !slots[n.slot]) {
          slots[n.slot] = clone(decl);
          const through: GraphNode = { id: newId('n'), kind: 'slot', slot: n.slot };
          tree.nodes[through.id] = through;
          instSlots[n.slot] = [through.id];
        }
      }
      for (const cl of childLists(n)) cl.ids.forEach((c) => walk(c, innerRepeat || n.kind === 'repeat'));
    };
    walk(rootCopy, false);
  }

  for (const n of Object.values(defTree.nodes)) {
    // A component made from one element (a heading, an image) is that element: the root part already names it, and an
    // element is only ever one part. Its content still becomes a property.
    const part = (name: string) => {
      if (n.id !== rootCopy) parts[name] = { nodeId: n.id, label: titleCase(name), ...withControls(n) };
    };
    if (n.kind === 'text' && !isBinding(n.text)) {
      const isHeading = typeof n.tag === 'string' ? /^h\d$/.test(n.tag) : true;
      const name = propName(n.rich ? 'body' : isHeading ? 'heading' : 'text');
      properties[name] = n.rich
        ? { type: 'richtext', label: titleCase(name), default: clone(n.text as RichText) }
        : { type: 'string', label: titleCase(name), default: String(n.text), multiline: !isHeading };
      n.text = { $prop: name };
      part(name);
    } else if (n.kind === 'image' && !isBinding(n.image)) {
      const name = propName('image');
      properties[name] = { type: 'image', label: titleCase(name), default: clone(n.image) };
      n.image = { $prop: name };
      part(name);
    } else if (n.kind === 'link' && (!isBinding(n.label) || !isBinding(n.link))) {
      const name = propName('button');
      if (!isBinding(n.label)) {
        const key = propName(`${name}Label`);
        properties[key] = { type: 'string', label: `${titleCase(name)} label`, default: String(n.label) };
        n.label = { $prop: key };
      }
      if (!isBinding(n.link)) {
        const key = propName(`${name}Link`);
        properties[key] = { type: 'link', label: `${titleCase(name)} link`, default: clone(n.link) };
        n.link = { $prop: key };
      }
      part(name);
    } else if (n.kind === 'icon' && !isBinding(n.icon)) {
      const name = propName('icon');
      properties[name] = { type: 'icon', label: titleCase(name), default: String(n.icon) };
      n.icon = { $prop: name };
      part(name);
    }
  }
  const def: ComponentDefinition = {
    schemaVersion: SCHEMA_VERSION,
    id: projectDefId(op.name),
    componentId: `project.${slugify(op.name) || 'component'}`,
    contractVersion: 1,
    kind: 'managed',
    owner: 'project',
    name: op.name.trim(),
    description: `Project component created from ${named ?? 'a selection'}.`,
    category: 'custom',
    tags: ['custom', 'project'],
    icon: 'component',
    properties,
    parts,
    tree: defTree,
    provenance: { createdBy: 'user' },
    license: 'Project',
    // Inserted again where the source sat: one of a page's sections, or an element inside a layout (a card in a grid).
    insertAs: op.owner.kind !== 'component' && info.parentId === null ? 'section' : 'element'
  };
  if (Object.keys(slots).length) def.slots = slots;
  const deps = directDependencies(def);
  if (deps.length) def.dependencies = deps;
  state.components[def.id] = def;
  // Replace the subtree with an instance. The content the selection held is the new component's defaults, which the
  // placement follows as every new one does (#2831); only what passes through from an enclosing design is its own.
  const inst: InstanceNode = { id: newId('n'), kind: 'instance', definitionId: def.id, props };
  if (anchor) inst.anchor = anchor;
  if (language) inst.language = language;
  if (appear) inst.appear = appear;
  if (appearFrom) inst.appearFrom = appearFrom;
  if (appearDelay !== undefined) inst.appearDelay = appearDelay;
  if (Object.keys(instSlots).length) inst.slots = instSlots;
  const removed = new Set(subtreeIds(tree, op.nodeId));
  if (ownerDef) {
    // The owner's parts and variant rules on the selection's root now target the new instance; those deeper
    // inside move into the new component, so placements must not still be styling them.
    for (const [pid, p] of Object.entries(ownerDef.parts)) {
      if (p.nodeId === op.nodeId) p.nodeId = inst.id;
      else if (removed.has(p.nodeId)) {
        const styled = instancesOf(state, ownerDef.id).filter((u) => u.node.overrides?.[pid] || u.node.itemOverrides?.[pid]);
        if (styled.length) fail(`"${p.label}" has its own styles in ${styled.length} placement${styled.length === 1 ? '' : 's'}. Reset them first, or create the component from a different element.`);
        delete ownerDef.parts[pid];
      }
    }
    for (const { option: v } of variantOptions(ownerDef)) {
      if (!v.styles) continue;
      // Variant rules inside the selection would need the new component to know the owner's variant.
      const inner = Object.keys(v.styles).filter((nid) => nid !== op.nodeId && removed.has(nid));
      if (inner.length) fail(`The "${v.label}" variant styles elements inside the selection. Remove those variant styles first, or create the component from a different element.`);
      // The new placement takes the option's rules, and a placement cannot follow a property in its styles.
      if (hasStylePropRef(v.styles[op.nodeId])) fail(`The "${v.label}" variant makes the selection's styles follow a component property, which the placement that takes its place cannot. Give those styles values of their own first, or create the component from a different element.`);
      if (v.styles[op.nodeId]) v.styles[inst.id] = v.styles[op.nodeId];
      delete v.styles[op.nodeId];
    }
  }
  // In a slot, the new component takes the selection's place: the slot must take a component of its category. What
  // the slot shows is measured while the selection is still there, so taking its place adds nothing.
  const landed = slotLanding(state, op.owner, tree, info.parentId, info.list);
  for (const id of removed) delete tree.nodes[id];
  tree.nodes[inst.id] = inst;
  info.list.splice(info.index, 1, inst.id);
  landed([inst.id]);
  return { definitionId: def.id, nodeId: inst.id };
}

/** The style controls a part offers: only those that do something on its kind of node. */
function withControls(node: GraphNode): { styleControls?: string[] } {
  const controls = styleSetFor(node);
  return controls ? { styleControls: controls } : {};
}

/**
 * A component placed at the root of a new one: the root offers what that component's own root offers, but Parallax,
 * which the code that frames the picture is told of by its own placement only (the generator's codeFrameKind): the new
 * component's placements pass nothing on to it.
 */
function rootControls(state: ProjectState, node: InstanceNode): { styleControls?: string[] } {
  // A design's root keeps it: its own element is framed by its own rules, which every placement's class reaches.
  const def = own(state.components, node.definitionId);
  const listed = def ? partStyleControls(def, 'root') : undefined;
  const controls = def?.kind === 'code' ? listed?.filter((c) => c !== 'parallax') : listed;
  // Kept as listed, an empty list included: it offers only Hidden on a placement, never every property.
  return controls ? { styleControls: [...controls] } : {};
}

/**
 * Inside a component's design, a code component's root takes styles only through the class it places (its inner parts
 * take theirs through the part classes): root styles that would no longer apply are refused rather than quietly lost.
 * Code may place its class in ways not read here (from its props object, or passed on with the rest of them), so it is
 * refused only when it plainly does not.
 */
export function mayPlaceClass(def: ComponentDefinition): boolean {
  if (codePlacesClass(def)) return true;
  const src = (def.source ?? '').replace(/<style\b[\s\S]*?<\/style>/g, '');
  if (/\.\s*class\b|\[\s*['"`]class['"`]\s*\]|\$\$(rest)?props\b/.test(src)) return true;
  // Passed on with the rest of its props (`let { …, ...rest } = $props()`, then `{...rest}` on an element).
  const rest = src.match(/\.\.\.\s*([A-Za-z_$][\w$]*)\s*\}\s*=\s*\$props\(\)/)?.[1];
  return !!rest && new RegExp(`\\{\\s*\\.\\.\\.\\s*${rest.replace(/\$/g, '\\$')}\\s*\\}`).test(src);
}

function refuseCodeRootStylesInto(state: ProjectState, tree: NodeTree, ids: string[]) {
  for (const id of ids) {
    const n = tree.nodes[id];
    const root = n?.kind === 'instance' ? n.overrides?.root : undefined;
    if (!root || !Object.values(root).some((scope) => !!scope && Object.keys(scope).length > 0)) continue;
    const def = own(state.components, (n as InstanceNode).definitionId);
    if (def?.kind === 'code' && !mayPlaceClass(def)) fail(`"${n!.name ?? def.name}" has its own styles on its root, which this code component takes only on a page. Reset them first, or create the component from a different element.`);
  }
}

function titleCase(s: string): string {
  return s.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()).replace(/(\d+)$/, ' $1');
}

export function convertToCode(state: ProjectState, op: Op<'component.convertToCode'>): OpResult {
  const { node, def } = instanceTarget(state, op.owner, op.nodeId);
  if (def.kind !== 'managed' || !def.tree) fail(`"${def.name}" is already a code component.`);
  refuseItemStylesInto(state, getTree(state, op.owner), [op.nodeId], 'a code component styles its items together.');
  // The code would show only the state's starting values, and its buttons would no longer change them.
  if (Object.keys(def.state ?? {}).length) fail(`"${def.name}" has UI state its buttons change, which a code copy would not keep. Remove its UI state first.`);
  // Code holds what it shows for good: a collection's entries would stay as they are now, however they change.
  if (showsCollection(state, def, node)) fail(`"${def.name}" shows a collection's entries, which a code copy would hold as they are now, never changing with the collection. Show its own items instead first.`);
  // Content placed in such a slot could no longer be checked for links inside the card's own link.
  const carded = slotsInsideCards(state, def);
  if (carded.length) fail(`"${def.name}" places its ${carded.map((s) => `“${def.slots?.[s]?.label ?? s}”`).join(', ')} content inside a card that links somewhere, which a code component cannot keep free of other links. Remove the card's link first.`);
  // Source holds a picture's address for good: the library could no longer count, replace or keep that use.
  if (designHasMedia(def)) fail(`"${def.name}" shows a background image from the library, which a code copy would hold only as a file address the library no longer tracks. Remove the background image from its design first.`);
  // So would an SVG its design shows as an icon (#2112); one a property gives stays a property the library counts.
  let svgIcon: string | undefined;
  for (const n of Object.values(def.tree.nodes)) iconTokenPlaces(n, (id) => (svgIcon ??= id), state);
  if (svgIcon !== undefined) fail(`"${def.name}" shows ${own(state.assets.assets, svgIcon) ? `"${state.assets.assets[svgIcon].name}"` : 'an SVG'} from Assets as an icon in its design, which a code copy would hold only as text the library no longer tracks. Give it an icon property for that icon first, or choose a bundled icon.`);
  const name = op.name?.trim() || `${def.name} (code)`;
  const newId = projectDefId(name, 'code');
  const sourcePath = `${CUSTOM_DIR}/${pascal(name)}-${newId.slice(-5).replace(/[^A-Za-z0-9]/g, '')}.svelte`;
  // One working copy is both generated and stored, so the source shows exactly the properties the copy declares.
  const work: ComponentDefinition = { ...clone(def), id: newId, kind: 'code', sourcePath };
  // An empty state map (all it can be here) means nothing to a code component, which keeps its own state.
  delete work.state;
  // A code component takes `class` for its root's classes, so a property of that name (older documents may have
  // one) moves to a name of its own first, with the placement's value and every binding to it.
  moveCodeReservedProps(work, node);
  promotePageLinks(state, work);
  // With every property the copy will have, each bound where its markup shows it.
  markPublishedTables(state, work);
  // The source renders rich text through the RichText helper, which takes blocks.
  for (const schema of Object.values(work.properties)) {
    if (schema.type === 'richtext') schema.codeForm = 'blocks';
    if (schema.type === 'list' || schema.type === 'object') for (const f of Object.values(schema.fields)) if (f.type === 'richtext') f.codeForm = 'blocks';
  }
  // Generate as if the file already lives at its final path under its own ID, so relative imports resolve and
  // the markup and its <style> block use the new component's class names: the code no longer depends on the
  // original definition's stylesheet. Every placement passes every property, so the source's own fallbacks are
  // only for other callers, and keep no page's address of today.
  // A list's field defaults included, since its items fill in from them.
  const forSource = { ...clone(work), properties: Object.fromEntries(Object.entries(work.properties).map(([k, schema]) => [k, sourceFallback(schema)])) } as ComponentDefinition;
  // The copy takes no entrance from its placement: the placement's own is written into its source.
  const appear = node.appear === 'none' || isAppearPreset(node.appear) ? node.appear : undefined;
  const from = isAppearFrom(node.appearFrom) ? node.appearFrom : undefined;
  const delay = isAppearDelay(node.appearDelay) ? node.appearDelay : undefined;
  const source = generateStandaloneComponent(state, forSource, { appear, from, delay }).replace(
    /^<!-- Generated by[^\n]*\n/,
    `<!-- Code component converted from "${def.name}". Edit freely; declared properties stay editable in SiteOrigin Builder. -->\n`
  );
  const deps = [...new Set([...(def.dependencies ?? []), ...directDependencies(def)])].sort();
  const copy: ComponentDefinition = {
    ...work,
    id: newId,
    componentId: `project.${slugify(name)}`,
    kind: 'code',
    owner: 'project',
    name,
    category: 'custom',
    tree: undefined,
    source,
    provenance: { ...copiedProvenance(def), forkedFrom: def.id, createdBy: 'user' }
  };
  copy.sourcePath = sourcePath;
  // Parts keep their node IDs: the converted source keeps each part's class and so_o hook, so existing
  // placement overrides still reach the same elements.
  // Variant styles now live in the source; the variant names remain the component's contract.
  // The source takes each axis as a design's file does, which its manifest now declares.
  if (copy.variantAxes) copy.variantAxes = Object.fromEntries(Object.entries(copy.variantAxes).map(([axis, a]) => [axis, { ...a, prop: variantProp(axis), options: Object.fromEntries(Object.entries(a.options).map(([k, v]) => [k, { label: v.label }])) }]));
  if (deps.length) copy.dependencies = deps;
  else delete copy.dependencies;
  state.components[copy.id] = copy;
  node.definitionId = copy.id;
  delete node.appear;
  delete node.appearFrom;
  delete node.appearDelay;
  return { definitionId: copy.id, sourcePath: copy.sourcePath };
}

/**
 * The table properties a design shows in full (designPublishesTable), marked on its code copy (still holding the
 * design's tree), whose markup now draws those tables itself (TableProp.published).
 */
function markPublishedTables(state: ProjectState, copy: ComponentDefinition): void {
  for (const [k, schema] of Object.entries(copy.properties)) if (schema.type === 'table' && designPublishesTable(state, copy, k)) schema.published = true;
}

/**
 * A design's generated file, edited outside the app, made a project code component (#737), on `state` in place:
 * `source` (the edited file, relocated to the custom folder) is its code, and every placement of the design places it
 * instead, keeping its values and overrides. It declares what the design declares (properties, slots, parts, variant
 * names), and is called as the design's file is (`generatedFrom`). The design stays: the shared stylesheet's rules for
 * it are the ones the file's classes name, and as a dependency it stays while the code needs it. Uses inside a theme's
 * own designs stay on the design, as for Edit everywhere: those are the theme's.
 */
export function convertEditedDesign(state: ProjectState, definitionId: string, source: string): { definitionId: string; sourcePath: string } {
  const def = own(state.components, definitionId);
  if (!def || def.kind !== 'managed' || !def.tree) return fail('That file is not a component design SiteOrigin Builder makes.');
  const name = `${def.name} (code)`;
  let id = projectDefId(name, 'code');
  // Compared case-folded: on a case-insensitive disk two such names are one file.
  const paths = new Set(Object.values(state.components).flatMap((d) => (d.sourcePath ? [d.sourcePath.toLowerCase()] : [])));
  const pathOf = (i: string) => `${CUSTOM_DIR}/${pascal(name)}-${i.slice(-5).replace(/[^A-Za-z0-9]/g, '')}.svelte`;
  // A random suffix can repeat one already in use: never put the new code in place of existing code.
  while (Object.hasOwn(state.components, id) || paths.has(pathOf(id).toLowerCase())) id = projectDefId(name, 'code');
  const copy: ComponentDefinition = {
    ...clone(def),
    id,
    // The design's contract: a slot that takes the design by it takes the code too, as for Edit everywhere's copy.
    componentId: def.componentId,
    kind: 'code',
    owner: 'project',
    name,
    source,
    sourcePath: pathOf(id),
    generatedFrom: def.id,
    dependencies: [...new Set([def.id, ...(def.dependencies ?? []), ...directDependencies(def)])].sort(),
    provenance: { ...copiedProvenance(def), forkedFrom: def.id, createdBy: 'user' }
  };
  markPublishedTables(state, copy);
  // The design's markup and UI state live on in the file itself.
  delete copy.tree;
  delete copy.state;
  // The file renders rich text through the RichText helper, which takes blocks, as every design's file does.
  for (const schema of Object.values(copy.properties)) {
    if (schema.type === 'richtext') schema.codeForm = 'blocks';
    if (schema.type === 'list' || schema.type === 'object') for (const f of Object.values(schema.fields)) if (f.type === 'richtext') f.codeForm = 'blocks';
  }
  // Variant styles are the design's, in the shared stylesheet; the variant names (and what else an option says of
  // itself) remain the component's contract, and the file takes each axis through the prop the design's file does.
  if (copy.variantAxes)
    copy.variantAxes = Object.fromEntries(
      Object.entries(copy.variantAxes).map(([axis, a]) => [
        axis,
        {
          ...a,
          prop: variantProp(axis),
          options: Object.fromEntries(
            Object.entries(a.options).map(([k, v]) => {
              const { styles: _styles, ...rest } = v;
              return [k, rest];
            })
          )
        }
      ])
    );
  state.components[id] = copy;
  for (const { node, owner } of instancesOf(state, def.id)) {
    if (owner.kind === 'component' && state.components[owner.id]?.owner !== 'project') continue;
    node.definitionId = id;
  }
  return { definitionId: id, sourcePath: copy.sourcePath! };
}

/** A link whose address the site works out as it is generated, so it follows a page or collection that moves. */
const sitesLink = (l: LinkValue | undefined) => l?.type === 'page' || l?.type === 'collection' || l?.type === 'entry';

const holdsPageLink = (v: unknown): boolean => {
  if (Array.isArray(v)) return v.some(holdsPageLink);
  if (!v || typeof v !== 'object' || isBinding(v)) return false;
  return sitesLink(v as LinkValue) || Object.values(v).some(holdsPageLink);
};

/** A value with each page link in it replaced by no link, read as its schema stores it: words stay, no address. */
function withoutPageLinks(schema: PropSchema, v: unknown): unknown {
  if (!v || typeof v !== 'object' || isBinding(v)) return v;
  switch (schema.type) {
    case 'link':
      return sitesLink(v as LinkValue) ? { type: 'none', target: '' } : v;
    case 'richtext':
      // Older strings and malformed blocks hold no links and pass through as they are.
      return Array.isArray(v)
        ? v.map((b) => {
            if (!b || typeof b !== 'object') return b;
            const run = (it: unknown) => (Array.isArray(it) ? it.map(unlinked) : it);
            if (Array.isArray(b.items)) return { ...b, items: b.items.map(run) };
            // A table's cells, each a run of its own.
            if (Array.isArray(b.rows)) return { ...b, rows: b.rows.map((r: unknown) => (Array.isArray(r) ? r.map(run) : r)) };
            return Array.isArray(b.spans) ? { ...b, spans: b.spans.map(unlinked) } : b;
          })
        : v;
    case 'list':
      return Array.isArray(v)
        ? v.map((it) => (it && typeof it === 'object' ? { ...it, ...Object.fromEntries(Object.entries(schema.fields).filter(([f]) => Object.hasOwn(it, f)).map(([f, fs]) => [f, withoutPageLinks(fs, (it as Record<string, unknown>)[f])])) } : it))
        : v;
    case 'object':
      return Array.isArray(v) ? v : { ...v, ...Object.fromEntries(Object.entries(schema.fields).filter(([f]) => Object.hasOwn(v, f)).map(([f, fs]) => [f, withoutPageLinks(fs, (v as Record<string, unknown>)[f])])) };
    default:
      return v;
  }
}
const unlinked = (s: RichSpan): RichSpan => (s && typeof s === 'object' && sitesLink(s.link) ? { ...s, link: { type: 'none', target: '' } } : s);

/** A property as the converted source's own fallback holds it: its default, and a list's field defaults, unlinked from pages. */
function sourceFallback(schema: PropSchema): PropSchema {
  const out = { ...schema, default: withoutPageLinks(schema, schema.default) } as PropSchema;
  if (out.type === 'list' || out.type === 'object') out.fields = Object.fromEntries(Object.entries(out.fields).map(([f, fs]) => [f, { ...fs, default: withoutPageLinks(fs, fs.default) } as typeof fs]));
  return out;
}

/**
 * Before a design becomes source: each literal value in its tree that holds a page link (rich text, a link, or a
 * nested component's property, given or left at its default) becomes a property of its own, with that value as its
 * default. Source keeps only the address a page had when it was written, while a default is a link the project
 * counts, moves with its page and checks, and every placement is given it as the page is now.
 */
function promotePageLinks(state: ProjectState, def: ComponentDefinition) {
  const used = new Set(Object.keys(def.properties));
  // Names the generated code reads for itself (a variant axis, the class); every numbered form of one is too.
  const internal = (n: string) => isProtoKey(n) || /^(variant(_.*)?|class|children|__so|so_.*)$/.test(n);
  const valid = (n: string) => {
    try {
      checkPropName(n);
      return !internal(n);
    } catch {
      return false;
    }
  };
  /** A name the copy's property schema accepts: camelCase, not reserved, with room for a number. */
  const propName = (base: string) => {
    const words = base.split(/[^a-zA-Z0-9]+/).filter(Boolean);
    const camel = words.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w)).join('').replace(/^[^a-zA-Z]+/, '').replace(/^./, (c) => c.toLowerCase()).slice(0, 30);
    const root = camel && valid(camel) && !/^item$/.test(camel) ? camel : `${(camel || 'page').slice(0, 26)}Link`;
    // A name whose label property exists would look as if that label decided whether the link shows.
    for (let i = 1; i < 1000; i++) {
      const n = i === 1 ? root : `${root}${i}`;
      if (!used.has(n) && valid(n) && !used.has(labelKeyFor(n))) {
        used.add(n);
        return n;
      }
    }
    return fail(`"${def.name}" has no free name left for a property that keeps a page link.`);
  };
  const promote = (schema: PropSchema, base: string, value: unknown) => {
    if (used.size >= 60) fail(`"${def.name}" has too many properties to keep its page links as properties of a code copy. Remove a property first.`);
    const name = propName(base);
    def.properties[name] = { ...clone(schema), label: schema.label || titleCase(name), default: clone(value) } as PropSchema;
    return { $prop: name };
  };
  for (const n of Object.values(def.tree?.nodes ?? {})) {
    const nested = n.kind === 'instance' ? state.components[n.definitionId] : undefined;
    const code = nested?.kind === 'code';
    for (const slot of bindingSlots(n)) {
      if (isBindingRef(slot.value) || isComparison(slot.value)) continue;
      // An element that does nothing on click renders no link (see isCardLink), so its destination stays out of the
      // properties, where the site's link checks would count it.
      if (slot.field === 'link' && n.kind === 'element' && n.action === 'none') continue;
      if (slot.field === 'text' && n.kind === 'text' && n.rich) {
        if (holdsPageLink(slot.value)) slot.set(promote({ type: 'richtext', label: '', default: [] }, 'body', slot.value));
      } else if (slot.field === 'link') {
        if (holdsPageLink(slot.value)) slot.set(promote({ type: 'link', label: '', default: { type: 'none', target: '' } }, 'link', slot.value));
      } else if (slot.field === 'prop' && nested && Object.hasOwn(nested.properties, slot.prop!)) {
        const schema = nested.properties[slot.prop!];
        // The value moves as it is: the copied schema keeps the field defaults its items are filled from.
        if (showsPageLink(schema, slot.value, code)) slot.set(promote(schema, slot.prop!, slot.value));
      }
    }
    if (n.kind === 'instance' && nested)
      for (const [k, schema] of Object.entries(nested.properties)) {
        // A list worked out from a collection's entries takes no value, so its fields' defaults would be written into the code.
        // Fields every row supplies itself (a story's own page link) never show their default.
        if (schema.type === 'list' && schema.feed && Object.entries(schema.fields).some(([f, fs]) => !Object.hasOwn(feedRowFields(schema.feed), f) && showsPageLink(fs, fs.default, code)))
          fail(`"${def.name}" shows “${schema.label}”, a list that fills itself from a collection's entries, with a page link in a field's default. A code copy would keep that page's address of today: remove the link first.`);
        if (!Object.hasOwn(n.props, k) && showsPageLink(schema, schema.default, code)) n.props[k] = promote(schema, k, schema.default);
      }
  }
}

/**
 * Whether a nested component's property value shows a link to a page, read as its schema stores it: a link, rich
 * text (unless the nested component is code that takes it as paragraph strings, which keep no links), and list items,
 * whose missing fields show the field's default.
 */
function showsPageLink(schema: PropSchema, v: unknown, code: boolean): boolean {
  if (!v || typeof v !== 'object' || isBinding(v)) return false;
  switch (schema.type) {
    case 'link':
      return sitesLink(v as LinkValue);
    case 'richtext':
      return (!code || codeTakesBlocks(schema)) && holdsPageLink(v);
    case 'list':
      return Array.isArray(v) && v.some((it) => !!it && typeof it === 'object' && Object.entries(schema.fields).some(([f, fs]) => showsPageLink(fs, Object.hasOwn(it, f) ? (it as Record<string, unknown>)[f] : fs.default, code)));
    case 'string':
    case 'number':
    case 'boolean':
    case 'enum':
    case 'icon':
    case 'image':
      return false;
    default:
      return holdsPageLink(v);
  }
}

/**
 * Names a converted code component cannot keep: a placement passes `class` as its root's classes, and a code
 * component's manifest refuses it as a property or list field name.
 */
const CODE_RESERVED_PROPS = ['class'];

/**
 * Renames what a definition converted to code cannot keep (CODE_RESERVED_PROPS): its properties of those names, and
 * its lists' fields of those names, each to a free name of its own (`classValue`, `classValue2`…, also clear of keys
 * saved values still hold). Its schema, list defaults, examples and design follow, and so do the values `placed` (the
 * placement being converted) gives it, so nothing it shows changes. A list whose rows are handed in from the design
 * around it, or handed whole to a component inside it, keeps its fields: its rows carry their keys.
 */
function moveCodeReservedProps(def: ComponentDefinition, placed: InstanceNode) {
  const free = (taken: Set<string>, from: string) => {
    let to = `${from}Value`;
    for (let i = 2; taken.has(to); i++) to = `${from}Value${i}`;
    taken.add(to);
    return to;
  };
  const keyed = <T>(o: Record<string, T>, rename: (k: string) => string) => Object.fromEntries(Object.entries(o).map(([k, v]) => [rename(k), v]));
  const examples = def.examples ?? [];
  const takenProps = new Set([...Object.keys(def.properties), ...Object.keys(placed.props), ...examples.flatMap((e) => Object.keys(e.props))]);
  const props = new Map<string, string>();
  for (const from of CODE_RESERVED_PROPS) if (Object.hasOwn(def.properties, from)) props.set(from, free(takenProps, from));
  const prop = (k: string) => props.get(k) ?? k;
  // Each list's moved fields, by the list's new name. A list whose rows come with their keys from outside (handed in
  // by the design around the placement) or go out with them (handed whole to a component inside the design, which
  // reads those keys) keeps its fields' names.
  const handedOn = new Set(Object.values(def.tree?.nodes ?? {}).flatMap((n) => (n.kind === 'instance' ? Object.values(n.props).flatMap((v) => (isBinding(v) && '$prop' in v ? [v.$prop] : [])) : [])));
  const fields = new Map<string, Map<string, string>>();
  for (const [name, schema] of Object.entries(def.properties)) {
    if (schema.type !== 'list' || isBinding(placed.props[name]) || handedOn.has(name)) continue;
    const saved = [schema.default, placed.props[name], ...examples.map((e) => e.props[name])].flatMap((v) => (Array.isArray(v) ? v : []));
    const taken = new Set([...Object.keys(schema.fields), ...saved.flatMap((it) => (it && typeof it === 'object' ? Object.keys(it) : []))]);
    const moved = new Map<string, string>();
    for (const from of CODE_RESERVED_PROPS) if (Object.hasOwn(schema.fields, from)) moved.set(from, free(taken, from));
    if (moved.size) fields.set(prop(name), moved);
  }
  if (!props.size && !fields.size) return;
  const items = (list: string, v: unknown) => {
    const moved = fields.get(list);
    return moved && Array.isArray(v) ? v.map((it) => (it && typeof it === 'object' && !isBinding(it) ? keyed(it as Record<string, unknown>, (k) => moved.get(k) ?? k) : it)) : v;
  };
  def.properties = Object.fromEntries(
    Object.entries(def.properties).map(([k, schema]): [string, PropSchema] => {
      const name = prop(k);
      const moved = fields.get(name);
      if (schema.type !== 'list' || !moved) return [name, schema];
      const f = (x: string) => moved.get(x) ?? x;
      const teaser = schema.pageTeaser ? (Object.fromEntries(Object.entries(schema.pageTeaser).map(([t, v]) => [t, typeof v === 'string' ? f(v) : v])) as typeof schema.pageTeaser) : undefined;
      return [name, { ...schema, fields: keyed(schema.fields, f), default: items(name, schema.default) as ListItem[], ...(schema.titleField ? { titleField: f(schema.titleField) } : {}), ...(teaser ? { pageTeaser: teaser } : {}) }];
    })
  );
  const values = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [prop(k), items(prop(k), v)]));
  for (const ex of examples) ex.props = values(ex.props);
  placed.props = values(placed.props);
  if (!def.tree) return;
  // Bindings sit anywhere in a node (text, conditions and their comparisons, a nested component's values and
  // variants): a property anywhere, and an item field in what a repeat over that list shows.
  const rebind = (v: unknown, list?: string): unknown => {
    if (Array.isArray(v)) return v.map((x) => rebind(x, list));
    if (!v || typeof v !== 'object') return v;
    if (isBinding(v)) {
      if ('$prop' in v && typeof v.$prop === 'string') return { ...v, $prop: prop(v.$prop) };
      if ('$item' in v && typeof v.$item === 'string' && list) return { ...v, $item: fields.get(list)?.get(v.$item) ?? v.$item };
      return v;
    }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rebind(x, list)]));
  };
  const tree = def.tree;
  const seen = new Set<string>();
  const walk = (id: string, list?: string) => {
    const n = tree.nodes[id];
    if (!n || seen.has(id)) return;
    seen.add(id);
    const next = (tree.nodes[id] = rebind(n, list) as GraphNode);
    const inner = n.kind === 'repeat' && isBinding(n.list) && '$prop' in n.list ? prop(n.list.$prop) : list;
    // A category filter names its item field plainly, not as a binding: it moves with the field.
    const to = next.kind === 'repeat' && next.filter && inner ? fields.get(inner)?.get(next.filter.field) : undefined;
    if (to && next.kind === 'repeat' && next.filter) next.filter = { ...next.filter, field: to };
    for (const cl of childLists(n)) for (const c of cl.ids) walk(c, inner);
  };
  tree.rootIds.forEach((r) => walk(r));
  // A node not attached to the tree still follows the renamed properties.
  for (const [id, n] of Object.entries(tree.nodes)) if (!seen.has(id)) tree.nodes[id] = rebind(n) as GraphNode;
  // So does an option's rule that follows one (see isStylePropRef): it is kept with the option, not the node.
  for (const a of Object.values(def.variantAxes ?? {})) for (const o of Object.values(a?.options ?? {})) if (o?.styles) o.styles = rebind(o.styles) as typeof o.styles;
}

export function createCode(state: ProjectState, op: Op<'component.createCode'>, ctx: ApplyContext): OpResult {
  const properties = normalizeProperties(op.properties, state);
  // Source safety (imports, module scripts, raw HTML) is checked from the syntax tree when the session saves it.
  const id = projectDefId(op.name, 'code');
  const def: ComponentDefinition = {
    schemaVersion: SCHEMA_VERSION,
    id,
    componentId: `project.${slugify(op.name)}`,
    contractVersion: 1,
    kind: 'code',
    owner: 'project',
    name: op.name.trim(),
    description: op.description ?? 'Custom code component.',
    category: 'custom',
    tags: ['custom', 'code'],
    icon: 'code',
    properties,
    parts: { root: { nodeId: 'root', label: 'Root' } },
    source: op.source,
    sourcePath: `${CUSTOM_DIR}/${pascal(op.name)}-${id.slice(-5).replace(/[^A-Za-z0-9]/g, '')}.svelte`,
    provenance: { createdBy: 'user' },
    license: 'Project'
  };
  const names = ctx.codeNames?.(op.source);
  if (names) declareCodeNames(def, names);
  state.components[id] = def;
  return { definitionId: id, sourcePath: def.sourcePath, hash: sourceHash(op.source) };
}

function copiedProvenance(def: ComponentDefinition): ComponentDefinition['provenance'] {
  // A copy is a component of its own: no later import is the one it came from (#3468).
  const { importedFrom: _imported, importedFromProject: _project, importedHash: _hash, landedHash: _landed, ...rest } = def.provenance ?? {};
  return rest;
}

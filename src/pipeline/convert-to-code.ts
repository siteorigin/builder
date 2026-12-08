import {
  type ProjectState,
  type ComponentDefinition,
  type InstanceNode,
  type PropSchema,
  isBinding,
  isComparison,
  type GraphNode,
  isAppearPreset,
  isAppearFrom,
  isAppearDelay,
  type LinkValue,
  type RichSpan,
  isBindingRef,
  type ListItem
} from '@shared/types';
import type { Op } from '@shared/ops';
import { slugify } from '@shared/routes';
import { newId } from '@shared/ids';
import { feedRowFields } from '@shared/entry-feed';
import { generateStandaloneComponent } from '@generator/index';
import { codeTakesBlocks } from '@shared/component-props';
import { designHasMedia } from '@engine/design-styles';
import { variantProp } from '@shared/component-names';
import { CUSTOM_DIR } from '@shared/component-paths';
import { slotsInsideCards } from '@engine/card-links';
import { iconTokenPlaces } from '@engine/image-uses';
import { labelKeyFor } from '@shared/component-props';
import { showsCollection } from '@engine/collection-sources';
import { fail, childLists, getTree } from '@engine/tree';
import { clone } from '@engine/install';
import { bindingSlots, isProtoKey, checkPropName } from '@engine/schema';
import { directDependencies } from '@engine/definitions';
import type { OpResult } from '@engine/apply-types';
import { instanceTarget, own } from '@engine/apply-helpers';
import { refuseItemStylesInto } from '@engine/apply-pages';
import { copiedProvenance, markPublishedTables, pascal, projectDefId, titleCase } from '@engine/apply-components';

export function convertToCode(state: ProjectState, op: Op<'component.convertToCode'>): OpResult {
  const { node, def } = instanceTarget(state, op.owner, op.nodeId);
  if (def.kind !== 'managed' || !def.tree) fail(`"${def.name}" is already a code component.`);
  refuseItemStylesInto(state, getTree(state, op.owner), [op.nodeId], 'a code component styles its items together.');
  // The code would show only the state's starting values, and its buttons would no longer change them.
  if (Object.keys(def.state ?? {}).length)
    fail(`"${def.name}" has UI state its buttons change, which a code copy would not keep. Remove its UI state first.`);
  // Code holds what it shows for good: a collection's entries would stay as they are now, however they change.
  if (showsCollection(state, def, node))
    fail(
      `"${def.name}" shows a collection's entries, which a code copy would hold as they are now, never changing with the collection. Show its own items instead first.`
    );
  // Content placed in such a slot could no longer be checked for links inside the card's own link.
  const carded = slotsInsideCards(state, def);
  if (carded.length)
    fail(
      `"${def.name}" places its ${carded.map((s) => `“${def.slots?.[s]?.label ?? s}”`).join(', ')} content inside a card that links somewhere, which a code component cannot keep free of other links. Remove the card's link first.`
    );
  // Source holds a picture's address for good: the library could no longer count, replace or keep that use.
  if (designHasMedia(def))
    fail(
      `"${def.name}" shows a background image from the library, which a code copy would hold only as a file address the library no longer tracks. Remove the background image from its design first.`
    );
  // So would an SVG its design shows as an icon (#2112); one a property gives stays a property the library counts.
  let svgIcon: string | undefined;
  for (const n of Object.values(def.tree.nodes)) iconTokenPlaces(n, (id) => (svgIcon ??= id), state);
  if (svgIcon !== undefined)
    fail(
      `"${def.name}" shows ${own(state.assets.assets, svgIcon) ? `"${state.assets.assets[svgIcon].name}"` : 'an SVG'} from Assets as an icon in its design, which a code copy would hold only as text the library no longer tracks. Give it an icon property for that icon first, or choose a bundled icon.`
    );
  const name = op.name?.trim() || `${def.name} (code)`;
  const newId = projectDefId(name, 'code');
  const sourcePath = `${CUSTOM_DIR}/${pascal(name)}-${newId.slice(-5).replace(/[^A-Za-z0-9]/g, '')}.svelte`;
  // One working copy is both generated and stored, so the source shows exactly the properties the copy declares.
  const work: ComponentDefinition = { ...clone(def), id: newId, kind: 'code', sourcePath };
  // An empty state map (all it can be here) means nothing to a code component, which keeps its own state.
  delete work.state;
  // A code component takes `class` for its root's classes, so a property of that name (a theme's design may
  // have one) moves to a name of its own first, with the placement's value and every binding to it.
  moveCodeReservedProps(work, node);
  promotePageLinks(state, work);
  // With every property the copy will have, each bound where its markup shows it.
  markPublishedTables(state, work);
  // The source renders rich text through the RichText helper, which takes blocks.
  for (const schema of Object.values(work.properties)) {
    if (schema.type === 'richtext') schema.codeForm = 'blocks';
    if (schema.type === 'list' || schema.type === 'object')
      for (const f of Object.values(schema.fields)) if (f.type === 'richtext') f.codeForm = 'blocks';
  }
  // Generate as if the file already lives at its final path under its own ID, so relative imports resolve and
  // the markup and its <style> block use the new component's class names: the code no longer depends on the
  // original definition's stylesheet. Every placement passes every property, so the source's own fallbacks are
  // only for other callers, and keep no page's address of today.
  // A list's field defaults included, since its items fill in from them.
  const forSource = {
    ...clone(work),
    properties: Object.fromEntries(Object.entries(work.properties).map(([k, schema]) => [k, sourceFallback(schema)]))
  } as ComponentDefinition;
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
  if (copy.variantAxes)
    copy.variantAxes = Object.fromEntries(
      Object.entries(copy.variantAxes).map(([axis, a]) => [
        axis,
        { ...a, prop: variantProp(axis), options: Object.fromEntries(Object.entries(a.options).map(([k, v]) => [k, { label: v.label }])) }
      ])
    );
  if (deps.length) copy.dependencies = deps;
  else delete copy.dependencies;
  state.components[copy.id] = copy;
  node.definitionId = copy.id;
  delete node.appear;
  delete node.appearFrom;
  delete node.appearDelay;
  return { definitionId: copy.id, sourcePath: copy.sourcePath };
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
        ? v.map((it) =>
            it && typeof it === 'object'
              ? {
                  ...it,
                  ...Object.fromEntries(
                    Object.entries(schema.fields)
                      .filter(([f]) => Object.hasOwn(it, f))
                      .map(([f, fs]) => [f, withoutPageLinks(fs, (it as Record<string, unknown>)[f])])
                  )
                }
              : it
          )
        : v;
    case 'object':
      return Array.isArray(v)
        ? v
        : {
            ...v,
            ...Object.fromEntries(
              Object.entries(schema.fields)
                .filter(([f]) => Object.hasOwn(v, f))
                .map(([f, fs]) => [f, withoutPageLinks(fs, (v as Record<string, unknown>)[f])])
            )
          };
    default:
      return v;
  }
}
const unlinked = (s: RichSpan): RichSpan =>
  s && typeof s === 'object' && sitesLink(s.link) ? { ...s, link: { type: 'none', target: '' } } : s;
/** A property as the converted source's own fallback holds it: its default, and a list's field defaults, unlinked from pages. */
function sourceFallback(schema: PropSchema): PropSchema {
  const out = { ...schema, default: withoutPageLinks(schema, schema.default) } as PropSchema;
  if (out.type === 'list' || out.type === 'object')
    out.fields = Object.fromEntries(
      Object.entries(out.fields).map(([f, fs]) => [f, { ...fs, default: withoutPageLinks(fs, fs.default) } as typeof fs])
    );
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
    const camel = words
      .map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w))
      .join('')
      .replace(/^[^a-zA-Z]+/, '')
      .replace(/^./, (c) => c.toLowerCase())
      .slice(0, 30);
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
    if (used.size >= 60)
      fail(`"${def.name}" has too many properties to keep its page links as properties of a code copy. Remove a property first.`);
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
        if (holdsPageLink(slot.value))
          slot.set(promote({ type: 'link', label: '', default: { type: 'none', target: '' } }, 'link', slot.value));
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
        if (
          schema.type === 'list' &&
          schema.feed &&
          Object.entries(schema.fields).some(
            ([f, fs]) => !Object.hasOwn(feedRowFields(schema.feed), f) && showsPageLink(fs, fs.default, code)
          )
        )
          fail(
            `"${def.name}" shows “${schema.label}”, a list that fills itself from a collection's entries, with a page link in a field's default. A code copy would keep that page's address of today: remove the link first.`
          );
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
      return (
        Array.isArray(v) &&
        v.some(
          (it) =>
            !!it &&
            typeof it === 'object' &&
            Object.entries(schema.fields).some(([f, fs]) =>
              showsPageLink(fs, Object.hasOwn(it, f) ? (it as Record<string, unknown>)[f] : fs.default, code)
            )
        )
      );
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
  const keyed = <T>(o: Record<string, T>, rename: (k: string) => string) =>
    Object.fromEntries(Object.entries(o).map(([k, v]) => [rename(k), v]));
  const examples = def.examples ?? [];
  const takenProps = new Set([
    ...Object.keys(def.properties),
    ...Object.keys(placed.props),
    ...examples.flatMap((e) => Object.keys(e.props))
  ]);
  const props = new Map<string, string>();
  for (const from of CODE_RESERVED_PROPS) if (Object.hasOwn(def.properties, from)) props.set(from, free(takenProps, from));
  const prop = (k: string) => props.get(k) ?? k;
  // Each list's moved fields, by the list's new name. A list whose rows come with their keys from outside (handed in
  // by the design around the placement) or go out with them (handed whole to a component inside the design, which
  // reads those keys) keeps its fields' names.
  const handedOn = new Set(
    Object.values(def.tree?.nodes ?? {}).flatMap((n) =>
      n.kind === 'instance' ? Object.values(n.props).flatMap((v) => (isBinding(v) && '$prop' in v ? [v.$prop] : [])) : []
    )
  );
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
    return moved && Array.isArray(v)
      ? v.map((it) =>
          it && typeof it === 'object' && !isBinding(it) ? keyed(it as Record<string, unknown>, (k) => moved.get(k) ?? k) : it
        )
      : v;
  };
  def.properties = Object.fromEntries(
    Object.entries(def.properties).map(([k, schema]): [string, PropSchema] => {
      const name = prop(k);
      const moved = fields.get(name);
      if (schema.type !== 'list' || !moved) return [name, schema];
      const f = (x: string) => moved.get(x) ?? x;
      const teaser = schema.pageTeaser
        ? (Object.fromEntries(
            Object.entries(schema.pageTeaser).map(([t, v]) => [t, typeof v === 'string' ? f(v) : v])
          ) as typeof schema.pageTeaser)
        : undefined;
      return [
        name,
        {
          ...schema,
          fields: keyed(schema.fields, f),
          default: items(name, schema.default) as ListItem[],
          ...(schema.titleField ? { titleField: f(schema.titleField) } : {}),
          ...(teaser ? { pageTeaser: teaser } : {})
        }
      ];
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
  for (const a of Object.values(def.variantAxes ?? {}))
    for (const o of Object.values(a?.options ?? {})) if (o?.styles) o.styles = rebind(o.styles) as typeof o.styles;
}

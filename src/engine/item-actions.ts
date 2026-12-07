/**
 * A list item's destination that only a click action of the same item follows (#4093): a gallery photo's Link, which
 * does something only while its When clicked is Follow link. With the action on anything else the destination changes
 * nothing, so the Inspector leaves its field out of the item and the field locator finds none, each keeping the value
 * for a switch back to Follow link.
 *
 * Read from the definition's own design: a managed tree, or for a code section exactly as a bundled theme ships it,
 * the outline its theme declares of its markup (docs/themes.md, tests/unit/shipped-outlines.test.ts holds it to the
 * markup). A destination counts only when every element that reads it does so through an item action (ElementNode's
 * `action` and `link`, both the item's own fields); anything else that reads it (a Read more button, a condition)
 * keeps the field, as does a code component no outline describes.
 */
import type { ComponentDefinition, GraphNode, ListItem, ListProp, NodeTree } from '@shared/types';
import { isBinding, repeatProp } from '@shared/types';
import { outlineTree } from '@shared/section-outline';
import { bundledRendering } from './shipped-copy';
import { bindingSites } from './schema';

/** By an item's link field, the item's action fields that gate it. */
export type ItemActionLinks = ReadonlyMap<string, readonly string[]>;

/** Outline trees, made once per shipped definition. */
const outlineTrees = new WeakMap<ComponentDefinition, NodeTree | null>();
/** The answer, per definition object (a change replaces it) and list. */
const found = new WeakMap<ComponentDefinition, Map<string, ItemActionLinks>>();

function designTree(def: ComponentDefinition): NodeTree | undefined {
  if (def.kind === 'managed') return def.tree;
  const shipped = bundledRendering(def);
  const outline = shipped?.outline;
  // An outline of a section's buttons alone says nothing of the rest of its markup.
  if (!shipped || !outline || outline.buttonsOnly) return undefined;
  let tree = outlineTrees.get(shipped);
  if (tree === undefined) outlineTrees.set(shipped, (tree = outlineTree(outline).tree ?? null));
  return tree ?? undefined;
}

/** By node ID, the list property of the nearest repeat around it (not the node itself), as `$item` reads it. */
function itemLists(tree: NodeTree): Map<string, string | undefined> {
  const out = new Map<string, string | undefined>();
  const walk = (id: string, list: string | undefined) => {
    if (out.has(id)) return;
    out.set(id, list);
    const n = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
    const children = (n as { children?: unknown } | undefined)?.children;
    if (!Array.isArray(children)) return;
    const inner = n?.kind === 'repeat' ? repeatProp(n) : list;
    for (const c of children) if (typeof c === 'string') walk(c, inner);
  };
  for (const r of tree.rootIds) walk(r, undefined);
  return out;
}

/**
 * The link fields of `listProp`'s items that only an item action follows, each with the action fields that follow it.
 * Empty for any other list, and for a design that doesn't say.
 */
export function itemActionLinks(def: ComponentDefinition | undefined, listProp: string): ItemActionLinks {
  const empty: ItemActionLinks = new Map();
  if (!def) return empty;
  const schema = Object.hasOwn(def.properties, listProp) ? def.properties[listProp] : undefined;
  if (schema?.type !== 'list') return empty;
  let lists = found.get(def);
  const known = lists?.get(listProp);
  if (known) return known;
  const tree = designTree(def);
  const result = new Map<string, string[]>();
  if (tree) {
    const lists = itemLists(tree);
    const free = new Set<string>();
    for (const site of bindingSites({ ...def, kind: 'managed', tree })) {
      const b = site.binding;
      if (!isBinding(b) || !('$item' in b) || lists.get(site.node.id) !== listProp) continue;
      const field = b.$item;
      const action = gatingAction(site.node, site.field);
      if (action === null) continue;
      if (action === undefined) free.add(field);
      else result.set(field, [...new Set([...(result.get(field) ?? []), action])]);
    }
    for (const [link, actions] of result) {
      const ok =
        !free.has(link) &&
        schema.fields[link]?.type === 'link' &&
        actions.every((a) => Object.hasOwn(schema.fields, a) && schema.fields[a].type === 'enum');
      if (!ok) result.delete(link);
    }
  }
  if (!lists) found.set(def, (lists = new Map()));
  lists.set(listProp, result);
  return result;
}

/**
 * For an element's `link` read through its item's action, that action field; null when the element never follows its
 * link (an action fixed on something else); undefined for any other read.
 */
function gatingAction(node: GraphNode, field: string): string | null | undefined {
  if (field !== 'link' || node.kind !== 'element' || node.action === undefined) return undefined;
  const action = node.action;
  if (isBinding(action)) return '$item' in action ? action.$item : undefined;
  return action === 'link' ? undefined : null;
}

/** The value an item's field has: its own, or the field's default. */
const itemValue = (schema: ListProp, item: ListItem, field: string): unknown =>
  Object.hasOwn(item, field) ? item[field] : (schema.fields[field] as { default?: unknown } | undefined)?.default;

/** The fields of `item` that change nothing as its click action stands: each link none of its actions follows. */
export function itemActionHidden(def: ComponentDefinition | undefined, listProp: string, item: ListItem): string[] {
  const pairs = itemActionLinks(def, listProp);
  if (!pairs.size || !def) return [];
  const schema = def.properties[listProp] as ListProp;
  const out: string[] = [];
  for (const [link, actions] of pairs) {
    // An action bound to something else is known only where the page renders: the link stays.
    if (
      actions.every((a) => {
        const v = itemValue(schema, item, a);
        return typeof v === 'string' && v !== 'link';
      })
    )
      out.push(link);
  }
  return out;
}

/** itemActionHidden as a list editor's `hiddenFields`, or undefined for a list with no such links. */
export function itemActionHiddenFields(def: ComponentDefinition | undefined, listProp: string): ((item: ListItem) => string[]) | undefined {
  return itemActionLinks(def, listProp).size ? (item) => itemActionHidden(def, listProp, item) : undefined;
}

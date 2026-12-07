/**
 * The products and collections a site's components name (#3218): every ProductBinding and CollectionBinding
 * (shared/shopify/connection.ts) in the project, wherever a component keeps one (a property of a placement, a list
 * item's field, a component property's starting value), and which of them the site's Shopify connection cannot
 * resolve. A binding names its store by `connectionId`, and a new store always gets a new one (switching a demo store
 * to a live one included), so a binding made for another store is never taken for one of this store's products, even
 * when a product there has the same ID or handle: it waits, flagged, until the author chooses its product again
 * (`shopify.remapBinding`). Nothing is matched by guess.
 */
import {
  isShopifyConnection,
  MOCK_SHOP_STORES,
  shopifyBindingProblem,
  type ShopifyBinding,
  type ShopifyConnection
} from '@shared/shopify/connection';
import type { ShopifyWriteGrant } from '@shared/shopify-setup';
import { productGridHiddenProps } from '@shared/product-grid';
import type { EditOperation } from '@shared/ops';
import type { CheckedTree } from './validation-cache';
import type { GraphNode, OwnerRef, ProjectState, ValuePlace } from '@shared/types';
import { allTrees, fail, getTree } from './tree';

/** A binding where it is in the project, and what to call that place. */
export interface ShopifyBindingUse {
  place: ValuePlace;
  binding: ShopifyBinding;
  /** The page, part or component it is in (`Home`, `Header`, `Product card (starting value)`). */
  label: string;
}

const BINDING_KEYS = ['connectionId', 'handle', 'id', 'kind'];

/** Whether `v` is a binding: exactly a binding's four settings, each one a binding can hold. */
export function isShopifyBinding(v: unknown): v is ShopifyBinding {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const keys = Object.keys(v).sort();
  return keys.length === BINDING_KEYS.length && keys.every((k, i) => k === BINDING_KEYS[i]) && shopifyBindingProblem(v) === null;
}

/** Every binding in `v`, by its path from `v`. */
function bindingsIn(
  v: unknown,
  path: Array<string | number>,
  found: (binding: ShopifyBinding, path: Array<string | number>) => void
): void {
  if (isShopifyBinding(v)) return found(v, path);
  if (Array.isArray(v)) v.forEach((x, i) => bindingsIn(x, [...path, i], found));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) bindingsIn(x, [...path, k], found);
}

/** The bindings in one tree's nodes: what a tree alone decides, kept by validation for as long as the tree is the same. */
export function treeShopifyBindings({ owner, tree, label }: Pick<CheckedTree, 'owner' | 'tree' | 'label'>): ShopifyBindingUse[] {
  const out: ShopifyBindingUse[] = [];
  for (const n of Object.values(tree.nodes))
    bindingsIn(n, [], (binding, path) => out.push({ place: { owner, nodeId: n.id, path }, binding, label }));
  return out;
}

/** The bindings in the components' starting values. */
export function definitionShopifyBindings(state: ProjectState): ShopifyBindingUse[] {
  const out: ShopifyBindingUse[] = [];
  for (const d of Object.values(state.components))
    for (const [prop, schema] of Object.entries(d.properties ?? {}))
      bindingsIn(schema, [prop], (binding, path) =>
        out.push({ place: { definitionId: d.id, path }, binding, label: `${d.name} (starting value)` })
      );
  return out;
}

/** Every binding in the project. */
export function shopifyBindingUses(state: ProjectState): ShopifyBindingUse[] {
  return [...allTrees(state).flatMap(treeShopifyBindings), ...definitionShopifyBindings(state)];
}

/** The connection a binding can resolve to: the site's, while it has one. */
const currentConnectionId = (state: ProjectState): string | null =>
  state.site.shopify && typeof state.site.shopify.connectionId === 'string' ? state.site.shopify.connectionId : null;

/** Whether the site's connection can resolve `binding`: it names that connection. */
export const resolvesBinding = (state: ProjectState, binding: ShopifyBinding): boolean =>
  binding.connectionId === currentConnectionId(state);

/** The bindings the site's connection cannot resolve: made for another store, or with no store connected. */
export function unresolvedShopifyBindings(
  state: ProjectState,
  uses: readonly ShopifyBindingUse[] = shopifyBindingUses(state)
): ShopifyBindingUse[] {
  return uses.filter((u) => !resolvesBinding(state, u.binding));
}

/**
 * Whether a binding sits in a placement's property that its other settings leave unused, so it shows nothing whichever
 * store it is from: the source a Product grid is not reading (#4225), which its Content leaves out too. It is kept for a
 * switch back (and a store switch still remaps it), but nothing asks for it to be chosen again while it does nothing.
 */
export function unusedShopifyPlace(state: ProjectState, place: ValuePlace): boolean {
  if ('definitionId' in place || place.path[0] !== 'props' || typeof place.path[1] !== 'string') return false;
  let node: GraphNode | null = null;
  try {
    node = nodeAt(state, place.owner, place.nodeId);
  } catch {
    return false;
  }
  if (node?.kind !== 'instance') return false;
  const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  return productGridHiddenProps(def, node.props).includes(place.path[1]);
}

/** A place said for telling one finding from another: the same while the binding stays where it is. */
export const placeKey = (place: ValuePlace): string =>
  JSON.stringify(
    'definitionId' in place ? ['default', place.definitionId, place.path] : [place.owner.kind, place.owner.id, place.nodeId, place.path]
  );

/** What a flagged binding says. */
export function unresolvedBindingMessage(state: ProjectState, use: ShopifyBindingUse): string {
  const what = use.binding.kind === 'product' ? 'product' : 'collection';
  const why = currentConnectionId(state)
    ? 'was chosen from another Shopify store than the one the site is connected to now'
    : 'was chosen from a Shopify store, and the site is not connected to one';
  return `${use.label}: the ${what} “${use.binding.handle}” ${why}, so it shows nothing until its ${what} is chosen again from the store in Site settings > Shopify.`;
}

/** The node at a place, or null. */
function nodeAt(state: ProjectState, owner: OwnerRef, nodeId: string): GraphNode | null {
  const tree = getTree(state, owner);
  return Object.hasOwn(tree.nodes, nodeId) ? tree.nodes[nodeId] : null;
}

/**
 * Put `to` in place of the binding at `place`, while that is still `from` (shopify.remapBinding): only that one value
 * changes. Refused unless `to` names the site's connection and is the same kind of thing.
 */
export function remapShopifyBinding(state: ProjectState, place: ValuePlace, from: ShopifyBinding, to: ShopifyBinding): void {
  const connection = currentConnectionId(state);
  if (!connection) fail('The site is not connected to a Shopify store, so no product or collection can be chosen from one.');
  if (!isShopifyBinding(to))
    fail(`The new choice is not one a component can show: ${shopifyBindingProblem(to) ?? 'it has a setting a binding does not have.'}`);
  if (to.connectionId !== connection) fail('The new choice is not from the store the site is connected to.');
  if (to.kind !== from.kind) fail(`A ${from.kind} can only be replaced by another ${from.kind}.`);
  if (!place.path.length) fail('Name the value to change.');
  let holder: unknown;
  if ('definitionId' in place) {
    const def = Object.hasOwn(state.components, place.definitionId) ? state.components[place.definitionId] : undefined;
    if (!def) fail(`Component "${place.definitionId}" does not exist.`);
    holder = def!.properties;
  } else {
    const node = nodeAt(state, place.owner, place.nodeId);
    if (!node) fail(`Element "${place.nodeId}" does not exist.`);
    holder = node;
  }
  for (const step of place.path.slice(0, -1)) {
    if (!holder || typeof holder !== 'object' || !Object.hasOwn(holder as object, step))
      fail('That value is no longer there: the page changed since it was found.');
    holder = (holder as Record<string | number, unknown>)[step];
  }
  const last = place.path[place.path.length - 1];
  const now =
    holder && typeof holder === 'object' && Object.hasOwn(holder as object, last)
      ? (holder as Record<string | number, unknown>)[last]
      : undefined;
  if (
    !isShopifyBinding(now) ||
    now.kind !== from.kind ||
    now.connectionId !== from.connectionId ||
    now.id !== from.id ||
    now.handle !== from.handle
  )
    fail('That value changed since it was found: look at it again.');
  (holder as Record<string | number, unknown>)[last] = { kind: to.kind, connectionId: to.connectionId, id: to.id, handle: to.handle };
}

/** A binding said as one value, to tell it from another. */
const bindingKey = (b: ShopifyBinding): string => JSON.stringify([b.kind, b.connectionId, b.id, b.handle]);

/** Whether two values are the same binding. */
const sameBinding = (a: unknown, b: ShopifyBinding): boolean =>
  isShopifyBinding(a) && isShopifyBinding(b) && bindingKey(a) === bindingKey(b);

/**
 * The bindings a batch of the assistant's writes that the project does not hold already, nor `allowed` (the one its
 * bind tool looked up in the store, #3222): a product or collection the model named itself, which nothing checked is
 * in the store. One copied from a placement that has it (a section duplicated, say) is the project's already.
 */
export function unverifiedShopifyBindings(state: ProjectState, ops: readonly EditOperation[], allowed?: ShopifyBinding): ShopifyBinding[] {
  const found: ShopifyBinding[] = [];
  for (const op of ops) bindingsIn(op, [], (b) => found.push(b));
  if (!found.length) return [];
  const held = new Set(shopifyBindingUses(state).map((u) => bindingKey(u.binding)));
  if (allowed) held.add(bindingKey(allowed));
  return found.filter((b) => !held.has(bindingKey(b)));
}

/** Whether two connections are the same, setting by setting. */
function sameConnection(a: unknown, b: ShopifyConnection): boolean {
  if (!isShopifyConnection(a) || !isShopifyConnection(b)) return false;
  const keys = (c: ShopifyConnection) =>
    JSON.stringify([
      c.connectionId,
      c.provider,
      c.mode,
      c.shopDomain,
      c.apiVersion,
      c.publicToken ?? null,
      c.market?.country ?? null,
      c.market?.language ?? null
    ]);
  return [a, b].every((c) => Object.keys(c).every((k) => CONNECTION_KEYS.has(k))) && keys(a) === keys(b);
}
const CONNECTION_KEYS = new Set(['connectionId', 'provider', 'mode', 'shopDomain', 'apiVersion', 'publicToken', 'market']);

/**
 * Why a batch asks for more than an assistant's Shopify tool was granted (#3222), or null. connect_shopify_demo saves
 * exactly the Mock.shop demo connection it tested, with no token, over the connection the site had when the author
 * allowed it, and never over a live store's. A bind tool sets exactly the binding it looked up, in one placement's own
 * property or one field of a list item of it, or puts it in place of the one binding there.
 */
export function shopifyGrantRefusal(state: ProjectState, ops: readonly EditOperation[], grant: ShopifyWriteGrant): string | null {
  const op = ops[0];
  if (ops.length !== 1 || !op) return 'A Shopify tool writes one change, and nothing else.';
  if (grant.kind === 'connect') {
    if (op.type !== 'shopify.connect') return 'connect_shopify_demo connects a demo store, and nothing else.';
    const now = state.site.shopify;
    if (now?.mode === 'live') return 'The site sells from a live Shopify store, which only the author changes, in Site settings > Shopify.';
    if ((typeof now?.connectionId === 'string' ? now.connectionId : null) !== grant.base)
      return 'The site’s Shopify store changed since the author allowed this, so nothing was connected. Look again.';
    const c = grant.connection;
    if (c.mode !== 'mock' || c.publicToken !== undefined || !MOCK_SHOP_STORES.some((s) => s.domain === c.shopDomain))
      return 'The assistant connects only one of Mock.shop’s demo stores, with no token.';
    return sameConnection(op.connection, c) ? null : 'connect_shopify_demo saves only the demo store it tested.';
  }
  if (op.type === 'shopify.remapBinding')
    return sameBinding(op.to, grant.binding) ? null : 'A Shopify bind tool puts in only the product or collection it looked up.';
  // A placement's own property, or one field of one of its list's items: never a whole item.
  const item =
    op.type === 'instance.setProp' &&
    (op.itemId === undefined && op.field === undefined
      ? true
      : typeof op.itemId === 'string' && !!op.itemId && typeof op.field === 'string' && !!op.field);
  if (op.type === 'instance.setProp' && item)
    return sameBinding(op.value, grant.binding) ? null : 'A Shopify bind tool sets only the product or collection it looked up.';
  return 'A Shopify bind tool sets one placement’s product or collection, and nothing else.';
}

/** A shop section that would show visitors nothing (#3604): where it is, and the choice it is waiting for. */
export interface EmptyShopifyChoice {
  owner: OwnerRef;
  nodeId: string;
  /** Its property that shows nothing until a product or collection is chosen in it (a list's, for a grid's chosen products). */
  prop: string;
  kind: 'product' | 'collection';
  /** The section as the Layers panel names it, and the page or part it is on. */
  name: string;
  label: string;
}

type ShopChoice = { prop: string; kind: 'product' | 'collection' } | null;

/**
 * What each of Foundation's shop sections shows nothing without, by component ID, read from its values with `chosen`
 * (a binding of the connected store: the runtime drops another store's): the Product grid a collection (or, set to
 * "Products I choose", one chosen product), and a Product card or Product details a product. The Collection grid lists
 * the store's collections while none is chosen, so it always shows something. Its schema alone can't say this: a grid's
 * unchosen collection is fine while it shows chosen products.
 */
const SHOP_CHOICES: Readonly<
  Record<string, (value: (prop: string) => unknown, chosen: (v: unknown, kind: 'product' | 'collection') => boolean) => ShopChoice>
> = {
  'shop.product-grid': (value, chosen) => {
    if (value('source') !== 'manual') return chosen(value('collection'), 'collection') ? null : { prop: 'collection', kind: 'collection' };
    const items = value('products');
    return Array.isArray(items) &&
      items.some((i) => !!i && typeof i === 'object' && chosen((i as Record<string, unknown>).product, 'product'))
      ? null
      : { prop: 'products', kind: 'product' };
  },
  'shop.product-card': (value, chosen) => (chosen(value('product'), 'product') ? null : { prop: 'product', kind: 'product' }),
  'shop.product-details': (value, chosen) => (chosen(value('product'), 'product') ? null : { prop: 'product', kind: 'product' })
};

/**
 * Whether a page's address names a product or collection, as a section left unchosen there reads it (routeHandle in
 * generator/commerce): /products/candle/ or /collections/footwear/, at the site's root or under a language's.
 */
const routeNames = (route: string, kind: 'product' | 'collection') =>
  new RegExp(`^(?:/[a-z]{2,3}(?:-[a-z0-9]+)?)?/${kind === 'product' ? 'products' : 'collections'}/[^/]+/?$`, 'i').test(route);

/** The choice a placement of a shop section on `owner` is waiting for, or null when it has one (or is no shop section). */
function emptyChoice(state: ProjectState, owner: OwnerRef, node: GraphNode | undefined): ShopChoice {
  if (node?.kind !== 'instance') return null;
  const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  const rule = def && Object.hasOwn(SHOP_CHOICES, def.componentId) ? SHOP_CHOICES[def.componentId] : undefined;
  if (!def || !rule) return null;
  const connection = currentConnectionId(state);
  // Its own value, or the starting value it follows.
  const value = (prop: string) => (Object.hasOwn(node.props ?? {}, prop) ? node.props[prop] : def.properties[prop]?.default);
  const empty = rule(value, (v, kind) => isShopifyBinding(v) && v.kind === kind && v.connectionId === connection);
  // The address is read only while nothing is chosen (one of another store shows nothing) and a store is connected.
  if (
    !empty ||
    empty.prop === 'products' ||
    owner.kind !== 'page' ||
    !connection ||
    (value(empty.prop) !== null && value(empty.prop) !== undefined)
  )
    return empty;
  const page = Object.hasOwn(state.pages, owner.id) ? state.pages[owner.id] : undefined;
  return page && typeof page.route === 'string' && routeNames(page.route, empty.kind) ? null : empty;
}

/**
 * The shop sections on the site's pages and in its header and footer that show nothing for want of a product or
 * collection (#3604), which a run placed or left that way: each one new since `before`, given another component, or
 * emptied of what it showed. One already waiting before the run, and still the same component, is the author's own.
 * One on a page whose address names its product or collection shows that one.
 */
export function emptyShopifyChoices(before: ProjectState, after: ProjectState): EmptyShopifyChoice[] {
  const out: EmptyShopifyChoice[] = [];
  for (const { owner, tree, label } of allTrees(after)) {
    if (owner.kind !== 'page' && owner.kind !== 'shell') continue;
    let prior: Record<string, GraphNode> = {};
    try {
      prior = getTree(before, owner).nodes;
    } catch {
      prior = {};
    }
    for (const n of Object.values(tree.nodes)) {
      const empty = emptyChoice(after, owner, n);
      if (!empty || n.kind !== 'instance') continue;
      const was = Object.hasOwn(prior, n.id) ? prior[n.id] : undefined;
      if (was?.kind === 'instance' && was.definitionId === n.definitionId && emptyChoice(before, owner, was)) continue;
      out.push({ owner, nodeId: n.id, ...empty, name: n.name || (after.components[n.definitionId]?.name ?? 'Shop section'), label });
    }
  }
  return out;
}

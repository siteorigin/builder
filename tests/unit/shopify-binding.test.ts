/**
 * The Shopify product and collection property (#3220): its schema and value, alone and as a list's field, what keeps a
 * product apart from a collection (a swap, a theme update, a change of the property), what the project reports of one
 * from another store, what a code component receives, and what a theme pack may declare.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { P } from '@catalogue/dsl';
import { applyOperations } from '@engine/apply';
import { normalizePropSchema } from '@engine/schema';
import { planSwap } from '@engine/swap';
import { contractConflicts } from '@engine/theme-updates';
import { validateState } from '@engine/validate';
import { normalizeProp } from '@engine/values';
import { generateProject } from '@generator/index';
import type { ShopifyBinding, ShopifyConnection } from '@shared/shopify/connection';
import { guaranteesValue, isEmptyPropValue, requiredHint } from '@shared/required';
import { sameValueType, type ComponentDefinition, type InstanceNode, type ListItem, type OwnerRef, type ProjectState, type PropSchema } from '@shared/types';
import { propJsonSchema } from '../../src/agent/propschema';

const STORE: ShopifyConnection = { connectionId: 'demo', provider: 'shopify', mode: 'mock', shopDomain: 'candles.mock.shop', apiVersion: '2026-10' };
const product: ShopifyBinding = { kind: 'product', connectionId: 'demo', id: 'gid://shopify/Product/4444', handle: 'deep-orange-soy-candle' };
const collection: ShopifyBinding = { kind: 'collection', connectionId: 'demo', id: 'gid://shopify/Collection/616', handle: 'earthen-glow-vessels' };

const single: PropSchema = P.shopify('Product', 'product');
const picks: PropSchema = { type: 'list', label: 'Picks', itemLabel: 'Pick', fields: { title: { type: 'string', label: 'Title', default: '' }, shelf: P.shopify('Shelf', 'collection') }, default: [] };

/** A site with a code component of its own holding a product and a list of collections, placed on the home page. */
function project(shopify: ShopifyConnection | null = STORE) {
  const s = createStarterState('blank', 'Riverside Studio', false);
  if (shopify) s.site.shopify = shopify;
  const r = applyOperations(s, [{ type: 'component.createCode', name: 'Shelf', source: '<script>let { product, picks } = $props();</script><p>{product?.handle}{picks.length}</p>', properties: { product: { ...single }, picks: structuredClone(picks) } as never }]);
  const definitionId = r.results[0].definitionId as string;
  const owner: OwnerRef = { kind: 'page', id: s.site.homePageId };
  const placed = applyOperations(r.state, [{ type: 'node.insert', owner, parentId: null, definitionId }]).state;
  const nodeId = placed.pages[owner.id].rootIds.at(-1)!;
  const inst = (x: ProjectState) => x.pages[owner.id].nodes[nodeId] as InstanceNode;
  const set = (x: ProjectState, prop: string, value: unknown) => applyOperations(x, [{ type: 'instance.setProp', owner, nodeId, prop, value }]).state;
  return { s: placed, definitionId, owner, nodeId, inst, set };
}
const found = (s: ProjectState) => validateState(s).filter((d) => d.code.startsWith('SHOPIFY_BINDING'));

describe('the property’s schema', () => {
  const s = createStarterState('blank', 'Riverside Studio', false);
  it('names products or collections and starts with none', () => {
    expect(normalizePropSchema({ type: 'shopify', label: 'Product', bindingKind: 'product' }, s, 'product')).toEqual({ type: 'shopify', label: 'Product', bindingKind: 'product', default: null });
    expect(normalizePropSchema({ ...single, required: true }, s, 'product')).toMatchObject({ required: true, default: null });
    expect(() => normalizePropSchema({ type: 'shopify', label: 'Product' }, s, 'product')).toThrow(/bindingKind must be product or collection/);
    expect(() => normalizePropSchema({ ...single, bindingKind: 'page' }, s, 'product')).toThrow(/bindingKind must be product or collection/);
    expect(() => normalizePropSchema({ ...single, default: product }, s, 'product')).toThrow(/default must be null/);
    expect(normalizePropSchema(picks, s, 'picks')).toMatchObject({ fields: { shelf: { type: 'shopify', bindingKind: 'collection', default: null } } });
  });

  it('refuses one store’s product as a design’s default', () => {
    const { s: placed, definitionId } = project();
    expect(() => applyOperations(placed, [{ type: 'component.setPropDefault', definitionId, prop: 'product', value: product }])).toThrow(/default must be null/);
    expect(applyOperations(placed, [{ type: 'component.setPropDefault', definitionId, prop: 'product', value: null }]).state.components[definitionId].properties.product.default).toBeNull();
  });

  it('is empty until something is chosen', () => {
    expect([isEmptyPropValue(single, null), isEmptyPropValue(single, product), guaranteesValue(single)]).toEqual([true, false, false]);
    expect(requiredHint(single)).toBe('it needs a product from the Shopify store');
  });

  it('is described to the AI as a value to copy, never to make up', () => {
    expect(propJsonSchema(single)).toMatchObject({ type: ['object', 'null'], properties: { kind: { enum: ['product'] } }, description: expect.stringContaining('Never make one up') });
    expect(propJsonSchema({ ...single, required: true } as PropSchema)).toMatchObject({ type: 'object' });
  });
});

describe('its value', () => {
  const { s, set, inst } = project();
  it('is a binding of its kind, or null', () => {
    expect(inst(set(s, 'product', product)).props.product).toEqual(product);
    expect(inst(set(set(s, 'product', product), 'product', null)).props.product).toBeNull();
    expect(() => set(s, 'product', collection)).toThrow(/expected a Shopify product, not a collection/);
    for (const bad of ['deep-orange-soy-candle', {}, { ...product, id: '4444' }, { ...product, handle: 'Not A Handle' }, { ...product, endpoint: 'https://evil.example' }]) expect(() => set(s, 'product', bad), JSON.stringify(bad)).toThrow(/expected a Shopify product chosen from the store/);
  });

  it('may be empty only where it is not required', () => {
    expect(() => normalizeProp({ ...single, required: true } as PropSchema, null, s, 'Product')).toThrow(/required/);
    expect(normalizeProp({ ...single, required: true } as PropSchema, product, s, 'Product')).toEqual(product);
  });

  it('is checked the same way in a list’s items', () => {
    const items = inst(set(s, 'picks', [{ title: 'One', shelf: collection }, { title: 'Two' }])).props.picks as ListItem[];
    expect(items.map((x) => x.shelf)).toEqual([collection, null]);
    expect(() => set(s, 'picks', [{ title: 'One', shelf: product }])).toThrow(/expected a Shopify collection, not a product/);
  });

  it('of another store is kept', () => {
    expect(inst(set(s, 'product', { ...product, connectionId: 'old-store' })).props.product).toEqual({ ...product, connectionId: 'old-store' });
  });
});

describe('the project’s diagnostics', () => {
  it('say nothing of a product of the site’s own store, or of none', () => {
    const { s, set } = project();
    expect(found(s)).toEqual([]);
    expect(found(set(set(s, 'product', product), 'picks', [{ title: 'One', shelf: collection }]))).toEqual([]);
  });

  it('warn of each from another store, and of any while no store is connected', () => {
    const { s, set, nodeId } = project();
    const filled = set(set(s, 'product', product), 'picks', [{ title: 'One', shelf: { ...collection, connectionId: 'old-store' } }]);
    expect(found(filled).map((d) => [d.severity, d.code, d.nodeId])).toEqual([['warning', 'SHOPIFY_BINDING_OTHER_STORE', nodeId]]);
    expect(found(filled)[0].message).toMatch(/“Shelf” in .* is the collection “earthen-glow-vessels” of another Shopify store than the site’s\. Choose the collection again/);
    const { shopify: _gone, ...site } = filled.site;
    const none = found({ ...filled, site } as ProjectState);
    expect(none.map((d) => d.code)).toEqual(['SHOPIFY_BINDING_OTHER_STORE', 'SHOPIFY_BINDING_OTHER_STORE']);
    expect(none[0].message).toMatch(/connected to none\. Connect the store, then choose the product again/);
  });

  it('warn of one a hand edit damaged, or of the wrong kind', () => {
    for (const bad of [{ ...product, id: 'x' }, collection, 'x']) {
      const { s, inst } = project();
      const copy = structuredClone(s);
      inst(copy).props.product = bad;
      expect(found(copy).map((d) => [d.severity, d.code]), JSON.stringify(bad)).toEqual([['warning', 'SHOPIFY_BINDING_INVALID']]);
    }
  });
});

describe('products and collections are two contracts', () => {
  const { s, set, inst, definitionId, owner } = project();
  const def = s.components[definitionId];
  const other = (properties: ComponentDefinition['properties']): ComponentDefinition => ({ ...structuredClone(def), id: 'proj.other', componentId: 'proj.other', name: 'Other', properties });
  const ofCollection = P.shopify('Product', 'collection');
  const ofProducts = { ...picks, fields: { ...(picks as Extract<PropSchema, { type: 'list' }>).fields, shelf: P.shopify('Shelf', 'product') } } as PropSchema;

  it('compared by kind', () => {
    expect(sameValueType(single, { ...single, label: 'Other' })).toBe(true);
    expect(sameValueType(single, ofCollection)).toBe(false);
  });

  it('in a theme update, alone and in a list', () => {
    expect(contractConflicts(s, def, other(def.properties))).toEqual([]);
    expect(contractConflicts(s, def, other({ ...def.properties, product: ofCollection }))).toEqual([expect.stringContaining('property "product" takes a Shopify collection, not a product')]);
    expect(contractConflicts(s, def, other({ ...def.properties, picks: ofProducts }))).toEqual([expect.stringContaining('item field "shelf" is not compatible')]);
  });

  it('in a swap', () => {
    const filled = set(s, 'product', product);
    const plan = (properties: ComponentDefinition['properties']) => planSwap(filled, owner, filled.pages[owner.id], inst(filled), other(properties));
    expect(plan(def.properties).props.product).toEqual(product);
    const away = plan({ product: ofCollection });
    expect(away.props.product ?? null).toBeNull();
    expect(away.dropped).toHaveLength(1);
  });

  it('when the property itself changes: an empty one follows, a chosen one is refused', () => {
    const change = { type: 'component.setPropSchema' as const, definitionId, prop: 'product', schema: { ...ofCollection } as Record<string, unknown> };
    expect(applyOperations(set(s, 'product', null), [change]).state.components[definitionId].properties.product).toMatchObject({ bindingKind: 'collection' });
    expect(() => applyOperations(set(s, 'product', product), [change])).toThrow(/has content that a Shopify collection property cannot keep/);
  });
});

describe('the generated site', () => {
  const page = (s: ProjectState) => [...generateProject(s)].find(([p]) => p.startsWith('src/routes/') && p.endsWith('+page.svelte'))![1] as string;
  it('hands a code component the binding’s four fields, or null', () => {
    const { s, set, inst } = project();
    const filled = set(set(s, 'product', product), 'picks', [{ title: 'One', shelf: collection }]);
    expect(page(filled)).toContain(product.id);
    expect(page(filled)).toContain(collection.id);
    expect(page(filled)).toContain('deep-orange-soy-candle');
    // A hand edit's extra field, or another kind, never reaches the page.
    const copy = structuredClone(filled);
    inst(copy).props.product = { ...product, secret: 'SENTINEL' };
    expect(page(copy)).not.toContain('SENTINEL');
    inst(copy).props.product = { ...collection, id: 'gid://shopify/Collection/999' };
    expect(page(copy)).not.toContain('gid://shopify/Collection/999');
  });
});

/**
 * The Shopify product and collection property (#3220): its schema and value, alone and as a list's field, what keeps a
 * product apart from a collection (a swap, a theme update, a change of the property), what the project reports of one
 * from another store, what a code component receives, and what a theme pack may declare.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { P } from '@catalogue/dsl';
import { applyOperations } from '@pipeline/apply';
import { normalizePropSchema } from '@engine/schema';
import { planSwap } from '@engine/swap';
import { contractConflicts } from '@engine/theme-updates';
import { validateState } from '@pipeline/validate';
import { normalizeProp } from '@engine/values';
import { generateProject } from '@generator/index';
import type { ShopifyBinding, ShopifyConnection } from '@shared/shopify/connection';
import { guaranteesValue, isEmptyPropValue, requiredHint } from '@shared/required';
import {
  sameValueType,
  type ComponentDefinition,
  type InstanceNode,
  type ListItem,
  type OwnerRef,
  type ProjectState,
  type PropSchema
} from '@shared/types';
import { propJsonSchema } from '../../src/agent/propschema';

const STORE: ShopifyConnection = {
  connectionId: 'demo',
  provider: 'shopify',
  mode: 'mock',
  shopDomain: 'candles.mock.shop',
  apiVersion: '2026-10'
};
const product: ShopifyBinding = {
  kind: 'product',
  connectionId: 'demo',
  id: 'gid://shopify/Product/4444',
  handle: 'deep-orange-soy-candle'
};
const collection: ShopifyBinding = {
  kind: 'collection',
  connectionId: 'demo',
  id: 'gid://shopify/Collection/616',
  handle: 'earthen-glow-vessels'
};

const single: PropSchema = P.shopify('Product', 'product');
const picks: PropSchema = {
  type: 'list',
  label: 'Picks',
  itemLabel: 'Pick',
  fields: { title: { type: 'string', label: 'Title', default: '' }, shelf: P.shopify('Shelf', 'collection') },
  default: []
};

/** A site with a code component of its own holding a product and a list of collections, placed on the home page. */
function project(shopify: ShopifyConnection | null = STORE) {
  const s = createStarterState('blank', 'Riverside Studio', false);
  if (shopify) s.site.shopify = shopify;
  const r = applyOperations(s, [
    {
      type: 'component.createCode',
      name: 'Shelf',
      source: '<script>let { product, picks } = $props();</script><p>{product?.handle}{picks.length}</p>',
      properties: { product: { ...single }, picks: structuredClone(picks) } as never
    }
  ]);
  const definitionId = r.results[0].definitionId as string;
  const owner: OwnerRef = { kind: 'page', id: s.site.homePageId };
  const placed = applyOperations(r.state, [{ type: 'node.insert', owner, parentId: null, definitionId }]).state;
  const nodeId = placed.pages[owner.id].rootIds.at(-1)!;
  const inst = (x: ProjectState) => x.pages[owner.id].nodes[nodeId] as InstanceNode;
  const set = (x: ProjectState, prop: string, value: unknown) =>
    applyOperations(x, [{ type: 'instance.setProp', owner, nodeId, prop, value }]).state;
  return { s: placed, definitionId, owner, nodeId, inst, set };
}
const found = (s: ProjectState) => validateState(s).filter((d) => d.code.startsWith('SHOPIFY_BINDING'));

describe('the property’s schema', () => {
  const s = createStarterState('blank', 'Riverside Studio', false);
  it('names products or collections and starts with none', () => {
    expect(normalizePropSchema({ type: 'shopify', label: 'Product', bindingKind: 'product' }, s, 'product')).toEqual({
      type: 'shopify',
      label: 'Product',
      bindingKind: 'product',
      default: null
    });
    expect(normalizePropSchema({ ...single, required: true }, s, 'product')).toMatchObject({ required: true, default: null });
    expect(() => normalizePropSchema({ type: 'shopify', label: 'Product' }, s, 'product')).toThrow(
      /bindingKind must be product or collection/
    );
    expect(() => normalizePropSchema({ ...single, bindingKind: 'page' }, s, 'product')).toThrow(
      /bindingKind must be product or collection/
    );
    expect(() => normalizePropSchema({ ...single, default: product }, s, 'product')).toThrow(/default must be null/);
    expect(normalizePropSchema(picks, s, 'picks')).toMatchObject({
      fields: { shelf: { type: 'shopify', bindingKind: 'collection', default: null } }
    });
  });

  it('refuses one store’s product as a design’s default', () => {
    const { s: placed, definitionId } = project();
    expect(() => applyOperations(placed, [{ type: 'component.setPropDefault', definitionId, prop: 'product', value: product }])).toThrow(
      /default must be null/
    );
    expect(
      applyOperations(placed, [{ type: 'component.setPropDefault', definitionId, prop: 'product', value: null }]).state.components[
        definitionId
      ].properties.product.default
    ).toBeNull();
  });

  it('refuses one inside an object’s or a list’s own default too', () => {
    const promo = { type: 'object', label: 'Promo', fields: { offer: single }, default: {} };
    expect(() => normalizePropSchema({ ...promo, default: { offer: product } }, s, 'promo')).toThrow(
      /the "offer" in its default must be null/
    );
    expect(() => normalizePropSchema({ ...picks, default: [{ title: 'One' }, { title: 'Two', shelf: collection }] }, s, 'picks')).toThrow(
      /the "shelf" in its default must be null/
    );
    expect(normalizePropSchema(promo, s, 'promo')).toMatchObject({ default: { offer: null } });
    // A required one is asked for in each placement, so it starts with none too.
    const needed = { ...single, required: true };
    expect(normalizePropSchema({ ...promo, fields: { offer: needed } }, s, 'promo')).toMatchObject({
      fields: { offer: { required: true } },
      default: { offer: null }
    });
    expect(normalizePropSchema({ ...picks, fields: { shelf: needed }, min: 1, default: undefined }, s, 'picks')).toMatchObject({
      fields: { shelf: { required: true } },
      default: [{ shelf: null }]
    });

    const { s: placed, definitionId } = project();
    const withPromo = applyOperations(placed, [
      { type: 'component.setPropSchema', definitionId, prop: 'promo', schema: promo as never }
    ]).state;
    const setDefault = (prop: string, value: unknown) =>
      applyOperations(withPromo, [{ type: 'component.setPropDefault', definitionId, prop, value }]).state.components[definitionId]
        .properties[prop].default;
    expect(() => setDefault('promo', { offer: product })).toThrow(/the "offer" in its default must be null/);
    expect(() => setDefault('picks', [{ title: 'One', shelf: collection }])).toThrow(/the "shelf" in its default must be null/);
    expect(setDefault('promo', { offer: null })).toEqual({ offer: null });
    expect(setDefault('picks', [{ title: 'One' }])).toMatchObject([{ title: 'One', shelf: null }]);
  });

  it('is empty until something is chosen', () => {
    expect([isEmptyPropValue(single, null), isEmptyPropValue(single, product), guaranteesValue(single)]).toEqual([true, false, false]);
    expect(requiredHint(single)).toBe('it needs a product from the Shopify store');
  });

  it('is described to the AI as a value to copy, never to make up', () => {
    const fields = (kind: string) => ({
      properties: {
        kind: { type: 'string', enum: [kind] },
        connectionId: { type: 'string', maxLength: 64 },
        id: { type: 'string', maxLength: 300 },
        handle: { type: 'string', maxLength: 255 }
      },
      required: ['kind', 'connectionId', 'id', 'handle'],
      additionalProperties: false
    });
    expect(propJsonSchema(single)).toEqual({
      type: ['object', 'null'],
      ...fields('product'),
      description: expect.stringContaining('Never make one up')
    });
    expect(propJsonSchema(P.shopify('Shelf', 'collection'))).toMatchObject({ type: ['object', 'null'], ...fields('collection') });
    expect(propJsonSchema({ ...single, required: true } as PropSchema)).toMatchObject({ type: 'object' });
  });
});

describe('its value', () => {
  const { s, set, inst } = project();
  it('is a binding of its kind, or null', () => {
    expect(inst(set(s, 'product', product)).props.product).toEqual(product);
    expect(inst(set(set(s, 'product', product), 'product', null)).props.product).toBeNull();
    expect(() => set(s, 'product', collection)).toThrow(/expected a Shopify product, not a collection/);
    for (const bad of [
      'deep-orange-soy-candle',
      {},
      { ...product, id: '4444' },
      { ...product, handle: 'Not A Handle' },
      { ...product, endpoint: 'https://evil.example' }
    ])
      expect(() => set(s, 'product', bad), JSON.stringify(bad)).toThrow(/expected a Shopify product chosen from the store/);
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
    expect(inst(set(s, 'product', { ...product, connectionId: 'old-store' })).props.product).toEqual({
      ...product,
      connectionId: 'old-store'
    });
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
    // Once each, as every binding the site's connection cannot resolve is (engine/shopify-bindings.ts, #3218).
    expect(found(filled).map((d) => [d.severity, d.code, d.nodeId])).toEqual([['warning', 'SHOPIFY_BINDING_UNRESOLVED', nodeId]]);
    expect(found(filled)[0].message).toMatch(
      /the collection “earthen-glow-vessels” was chosen from another Shopify store than the one the site is connected to now, so it shows nothing until its collection is chosen again/
    );
    const { shopify: _gone, ...site } = filled.site;
    const none = found({ ...filled, site } as ProjectState);
    expect(none.map((d) => d.code)).toEqual(['SHOPIFY_BINDING_UNRESOLVED', 'SHOPIFY_BINDING_UNRESOLVED']);
    expect(none.map((d) => d.message).join('\n')).toMatch(
      /the product “deep-orange-soy-candle” was chosen from a Shopify store, and the site is not connected to one/
    );
  });

  it('warn of one a hand edit damaged, or of the wrong kind', () => {
    for (const bad of [{ ...product, id: 'x' }, collection, 'x']) {
      const { s, inst } = project();
      const copy = structuredClone(s);
      inst(copy).props.product = bad;
      expect(
        found(copy).map((d) => [d.severity, d.code]),
        JSON.stringify(bad)
      ).toEqual([['warning', 'SHOPIFY_BINDING_INVALID']]);
    }
  });
});

describe('products and collections are two contracts', () => {
  const { s, set, inst, definitionId, owner } = project();
  const def = s.components[definitionId];
  const other = (properties: ComponentDefinition['properties']): ComponentDefinition => ({
    ...structuredClone(def),
    id: 'proj.other',
    componentId: 'proj.other',
    name: 'Other',
    properties
  });
  const ofCollection = P.shopify('Product', 'collection');
  const ofProducts = {
    ...picks,
    fields: { ...(picks as Extract<PropSchema, { type: 'list' }>).fields, shelf: P.shopify('Shelf', 'product') }
  } as PropSchema;

  it('compared by kind', () => {
    expect(sameValueType(single, { ...single, label: 'Other' })).toBe(true);
    expect(sameValueType(single, ofCollection)).toBe(false);
  });

  it('in a theme update, alone and in a list', () => {
    expect(contractConflicts(s, def, other(def.properties))).toEqual([]);
    expect(contractConflicts(s, def, other({ ...def.properties, product: ofCollection }))).toEqual([
      expect.stringContaining('property "product" takes a Shopify collection, not a product')
    ]);
    expect(contractConflicts(s, def, other({ ...def.properties, picks: ofProducts }))).toEqual([
      expect.stringContaining('item field "shelf" is not compatible')
    ]);
  });

  it('in a swap', () => {
    const filled = set(s, 'product', product);
    const plan = (properties: ComponentDefinition['properties']) =>
      planSwap(filled, owner, filled.pages[owner.id], inst(filled), other(properties));
    expect(plan(def.properties).props.product).toEqual(product);
    const away = plan({ product: ofCollection });
    expect(away.props.product ?? null).toBeNull();
    expect(away.dropped).toHaveLength(1);
  });

  it('when the property itself changes: an empty one follows, a chosen one is refused', () => {
    const change = {
      type: 'component.setPropSchema' as const,
      definitionId,
      prop: 'product',
      schema: { ...ofCollection } as Record<string, unknown>
    };
    expect(applyOperations(set(s, 'product', null), [change]).state.components[definitionId].properties.product).toMatchObject({
      bindingKind: 'collection'
    });
    expect(() => applyOperations(set(s, 'product', product), [change])).toThrow(
      /has content that a Shopify collection property cannot keep/
    );
  });
});

describe('passed on by a design to a component inside it', () => {
  const list = (f: PropSchema): PropSchema =>
    ({ type: 'list', label: 'Rows', itemLabel: 'Row', fields: { title: f }, default: [] }) as PropSchema;
  const object = (f: PropSchema): PropSchema => ({ type: 'object', label: 'Rows', fields: { title: f }, default: {} }) as PropSchema;
  const text: PropSchema = { type: 'string', label: 'Title', default: '' };
  /** A design whose `rows` are bound to the `rows` of a code component placed in it. */
  const pass = (from: PropSchema, to: PropSchema) => {
    const s = createStarterState('blank', 'Riverside Studio', false);
    s.site.shopify = STORE;
    const made = applyOperations(s, [
      {
        type: 'component.createCode',
        name: 'Inner',
        source: '<script>let { rows } = $props();</script><p>{JSON.stringify(rows)}</p>',
        properties: { rows: to } as never
      },
      { type: 'component.create', name: 'Outer' }
    ]);
    const [inner, outer] = made.results.map((r) => r.definitionId as string);
    const owner: OwnerRef = { kind: 'component', id: outer };
    const placed = applyOperations(made.state, [
      { type: 'component.setPropSchema', definitionId: outer, prop: 'rows', schema: from as never },
      { type: 'node.insert', owner, parentId: made.results[1].rootNodeId as string, definitionId: inner }
    ]);
    const nodeId = placed.results[1].nodeId as string;
    return {
      inner,
      outer,
      state: applyOperations(placed.state, [
        { type: 'node.setBinding', owner, nodeId, field: 'prop', prop: 'rows', binding: { $prop: 'rows' } }
      ]).state
    };
  };
  const pick = P.shopify('Title', 'product');
  const shelf = P.shopify('Title', 'collection');

  it('keeps to the same kind of field, whichever side takes a product', () => {
    for (const holder of [list, object]) {
      expect(() => pass(holder(pick), holder(pick))).not.toThrow();
      for (const [from, to] of [
        [pick, text],
        [text, pick],
        [pick, shelf],
        [shelf, pick]
      ])
        expect(() => pass(holder(from), holder(to)), `${holder === list ? 'list' : 'object'} ${from.type} to ${to.type}`).toThrow(
          /passes "Rows" to "Rows" of "Inner", whose/
        );
    }
    expect(() => pass(list(pick), list(text))).toThrow(/whose "title" takes a string, not a Shopify product/);
  });

  it('reports the component inside changing to a field the design’s does not fit', () => {
    const { state, inner } = pass(list(pick), list(pick));
    expect(validateState(state).filter((d) => d.code === 'BINDING_INVALID')).toEqual([]);
    const retyped = applyOperations(state, [
      { type: 'component.setPropSchema', definitionId: inner, prop: 'rows', schema: list(text) as never }
    ]).state;
    expect(
      validateState(retyped)
        .filter((d) => d.code === 'BINDING_INVALID')
        .map((d) => [d.severity, d.message])
    ).toEqual([['error', expect.stringContaining('whose "title" takes a string, not a Shopify product')]]);
  });

  it('refuses the design’s field changing to one the component inside does not take', () => {
    const { state, outer } = pass(list(pick), list(pick));
    for (const f of [text, shelf])
      expect(
        () => applyOperations(state, [{ type: 'component.setPropSchema', definitionId: outer, prop: 'rows', schema: list(f) as never }]),
        f.type
      ).toThrow(/"rows" cannot change this way/);
  });
});

describe('the generated site', () => {
  const page = (s: ProjectState) =>
    [...generateProject(s)].find(([p]) => p.startsWith('src/routes/') && p.endsWith('+page.svelte'))![1] as string;
  /** What the placed component is handed as a property, exactly. */
  const given = (s: ProjectState, prop: string) => JSON.parse(new RegExp(`^\\t${prop}=\\{(.*)\\}$`, 'm').exec(page(s))![1]);
  it('hands a code component the binding’s four fields, or null', () => {
    const { s, set, inst } = project();
    const filled = set(set(s, 'product', product), 'picks', [{ title: 'One', shelf: collection }]);
    expect(given(filled, 'product')).toEqual(product);
    expect(given(filled, 'picks')).toMatchObject([{ title: 'One', shelf: collection }]);
    expect(given(set(filled, 'product', null), 'product')).toBeNull();
    expect(page(filled)).toContain(product.id);
    expect(page(filled)).toContain(collection.id);
    expect(page(filled)).toContain('deep-orange-soy-candle');
    // A hand edit's extra field, or another kind, never reaches the page.
    const copy = structuredClone(filled);
    inst(copy).props.product = { ...product, secret: 'SENTINEL' };
    expect(page(copy)).not.toContain('SENTINEL');
    inst(copy).props.product = { ...collection, id: 'gid://shopify/Collection/999' };
    expect(page(copy)).not.toContain('gid://shopify/Collection/999');
    expect(given(copy, 'product')).toBeNull();
  });
});

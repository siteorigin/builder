/**
 * A site's Shopify connection, and what its components chose from the store (#3218): the editor's own operations
 * connect and disconnect a store and choose a product or collection again; every binding in the project is found,
 * wherever a component keeps one; one made for another store (a demo the site was switched from) is never taken for
 * this store's, however alike its ID or handle, and is flagged until it is chosen again. Layouts and styles are not
 * touched by a switch. The AI never sends these operations, and a session refuses them from a run.
 */
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ShopifyBinding, ShopifyConnection } from '@shared/shopify/connection';
import type { InstanceNode, ProjectState } from '@shared/types';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  utilityProcess: { fork: () => new EventEmitter() }
}));

const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { allTrees, getTree } = await import('@engine/tree');
const { coreValidation } = await import('@pipeline/validate');
const { isShopifyBinding, placeKey, shopifyBindingUses, unresolvedShopifyBindings, unusedShopifyPlace } =
  await import('@engine/shopify-bindings');
const { installComponent, makeInstance } = await import('@engine/install');
const { runInspectUnresolvedShopify } = await import('@agent/shopify-tools');
const { toolsForRun } = await import('@agent/tools');

const DEMO: ShopifyConnection = {
  connectionId: 'shop-demo1',
  provider: 'shopify',
  mode: 'mock',
  shopDomain: 'candles.mock.shop',
  apiVersion: '2026-10'
};
const LIVE: ShopifyConnection = {
  connectionId: 'shop-live1',
  provider: 'shopify',
  mode: 'live',
  shopDomain: 'harbour-lane.myshopify.com',
  apiVersion: '2026-10',
  publicToken: '0123456789abcdef0123456789abcdef'
};
const PRODUCT: ShopifyBinding = {
  kind: 'product',
  connectionId: 'shop-demo1',
  id: 'gid://shopify/Product/4444',
  handle: 'deep-orange-soy-candle'
};
const COLLECTION: ShopifyBinding = {
  kind: 'collection',
  connectionId: 'shop-demo1',
  id: 'gid://shopify/Collection/616',
  handle: 'earthen-glow-vessels'
};

const dirs: string[] = [];
const open: Array<{ close: () => Promise<unknown> }> = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ok = (state: ProjectState, ...ops: unknown[]): ProjectState => applyOperations(state, ops as EditOperation[]).state;
/** Why the operations are refused (the engine throws), or null. */
const refusal = (state: ProjectState, ...ops: unknown[]): string | null => {
  try {
    applyOperations(state, ops as EditOperation[]);
    return null;
  } catch (e) {
    return (e as Error).message;
  }
};
const shopifyWarnings = (state: ProjectState) => coreValidation(state).core.filter((d) => d.code === 'SHOPIFY_BINDING_UNRESOLVED');

/**
 * A site connected to the demo store, with a product chosen in a component placed on a page (and a collection in a
 * list item of it), and a product as a component property's starting value.
 */
function demoSite() {
  let state = createStarterState('business', 'Harbour Lane', false);
  state = ok(state, { type: 'shopify.connect', connection: DEMO });
  state = structuredClone(state);
  const at = allTrees(state).find((t) => Object.values(t.tree.nodes).some((n) => n.kind === 'instance'));
  if (!at) throw new Error('The starter has no component placed.');
  const node = Object.values(getTree(state, at.owner).nodes).find((n): n is InstanceNode => n.kind === 'instance')!;
  node.props = { ...node.props, featured: { ...PRODUCT }, shelves: [{ id: 'i1', collection: { ...COLLECTION } }] };
  const def = Object.values(state.components).find((d) => d.properties && Object.keys(d.properties).length)!;
  const [prop] = Object.keys(def.properties!);
  (def.properties![prop] as unknown as Record<string, unknown>).default = { ...PRODUCT };
  return { state, owner: at.owner, nodeId: node.id, label: at.label, def, prop };
}

describe('the bindings in a project', () => {
  it('are found wherever a component keeps one, and only values that are exactly a binding', () => {
    const { state, owner, nodeId, def, prop } = demoSite();
    const uses = shopifyBindingUses(state);
    expect(uses.map((u) => u.place)).toEqual([
      { owner, nodeId, path: ['props', 'featured'] },
      { owner, nodeId, path: ['props', 'shelves', 0, 'collection'] },
      { definitionId: def.id, path: [prop, 'default'] }
    ]);
    expect(uses[2].label).toBe(`${def.name} (starting value)`);
    // Alike is not enough: one setting more, or one a binding can't hold, is not a binding.
    expect(isShopifyBinding({ ...PRODUCT, title: 'x' })).toBe(false);
    expect(isShopifyBinding({ ...PRODUCT, id: 'gid://shopify/Collection/1' })).toBe(false);
    expect(isShopifyBinding([PRODUCT])).toBe(false);
  });

  it('resolve while they name the site’s connection, and are flagged once it is another', () => {
    const { state } = demoSite();
    expect(unresolvedShopifyBindings(state)).toEqual([]);
    expect(shopifyWarnings(state)).toEqual([]);
    // Switched to the live store: every binding waits to be chosen again, even one whose ID the live store has too.
    const live = ok(state, { type: 'shopify.connect', connection: LIVE });
    const flagged = shopifyWarnings(live);
    expect(flagged).toHaveLength(3);
    expect(flagged.every((d) => d.severity === 'warning')).toBe(true);
    expect(flagged[0].message).toMatch(/the product “deep-orange-soy-candle” was chosen from another Shopify store/);
    expect(flagged.map((d) => d.site)).toEqual(unresolvedShopifyBindings(live).map((u) => placeKey(u.place)));
    // Disconnected: flagged as from a store the site has none of.
    const none = ok(state, { type: 'shopify.disconnect' });
    expect(none.site.shopify).toBeUndefined();
    expect(shopifyWarnings(none)[0].message).toMatch(/the site is not connected to one/);
  });

  it('are not asked for again in the source a Product grid is not reading, which its Content leaves out (#4225)', () => {
    const state = structuredClone(ok(createStarterState('business', 'Harbour Lane', false), { type: 'shopify.connect', connection: DEMO }));
    const def = state.components[installComponent(state, 'shop.product-grid')];
    const grid = makeInstance(def, { source: 'manual' });
    // Both sources saved, one of them damaged: a product where the collection goes.
    grid.props.collection = { ...COLLECTION };
    grid.props.products = [{ id: 'r1', product: { ...PRODUCT } }];
    const home = state.pages[state.site.homePageId];
    home.nodes[grid.id] = grid;
    home.rootIds.push(grid.id);
    const owner = { kind: 'page' as const, id: home.id };
    const at = (u: { place: unknown }) => (u.place as { path: unknown[] }).path.slice(0, 2).join('.');
    const unused = (path: Array<string | number>) => unusedShopifyPlace(state, { owner, nodeId: grid.id, path });
    const shown = (s: ProjectState) =>
      shopifyWarnings(s)
        .filter((d) => d.nodeId === grid.id)
        .map((d) => d.message);
    const asked = (s: ProjectState) =>
      (
        runInspectUnresolvedShopify({}, { state: () => s, revision: () => 1 } as never) as unknown as {
          content: { findings: Array<{ handle: string }> };
        }
      ).content.findings.map((f) => f.handle);
    // Switched to the live store, choosing products: only the chosen product waits to be chosen again.
    const live = ok(state, { type: 'shopify.connect', connection: LIVE });
    expect(
      unresolvedShopifyBindings(live)
        .filter((u) => 'nodeId' in u.place && u.place.nodeId === grid.id)
        .map(at)
    ).toEqual(['props.collection', 'props.products']);
    expect(shown(live)).toEqual([expect.stringContaining('the product “deep-orange-soy-candle”')]);
    expect(asked(live)).toContain('deep-orange-soy-candle');
    expect(asked(live)).not.toContain('earthen-glow-vessels');
    expect(unused(['props', 'collection'])).toBe(true);
    expect(unused(['props', 'products', 0, 'product'])).toBe(false);
    // A collection: only the collection, and the chosen products wait as they are for a switch back.
    const set = (s: ProjectState, props: Record<string, unknown>) => {
      const next = structuredClone(s);
      Object.assign((next.pages[home.id].nodes[grid.id] as InstanceNode).props, props);
      return next;
    };
    const collection = set(live, { source: 'collection' });
    expect(shown(collection)).toEqual([expect.stringContaining('the collection “earthen-glow-vessels”')]);
    expect(asked(collection)).toEqual(['earthen-glow-vessels']);
    // A value of the wrong kind is said only where the grid reads it.
    const invalid = (s: ProjectState) => coreValidation(s).core.filter((d) => d.code === 'SHOPIFY_BINDING_INVALID' && d.nodeId === grid.id);
    expect(invalid(set(state, { collection: { ...PRODUCT } }))).toEqual([]);
    expect(invalid(set(state, { collection: { ...PRODUCT }, source: 'collection' })).map((d) => d.message)).toEqual([
      expect.stringContaining('it is a product, not a collection')
    ]);
  });

  it('keep the site’s layouts and styles as they are across a switch', () => {
    const { state } = demoSite();
    const live = ok(state, { type: 'shopify.connect', connection: LIVE });
    expect(live.pages).toEqual(state.pages);
    expect(live.components).toEqual(state.components);
    expect(live.tokens).toEqual(state.tokens);
    expect(live.collections).toEqual(state.collections);
    // The site's settings but its store, too.
    const { shopify: _before, ...site } = state.site;
    const { shopify: after, ...liveSite } = live.site;
    expect(liveSite).toEqual(site);
    expect(after).toEqual(LIVE);
  });
});

describe('the Shopify operations', () => {
  it('save only a connection that can be used, as the connection’s own settings', () => {
    const state = createStarterState('blank', 'Harbour Lane', false);
    for (const connection of [
      { ...LIVE, shopDomain: 'evil.example' },
      { ...LIVE, privateToken: 'shpss_x' },
      { ...DEMO, shopDomain: 'harbour-lane.myshopify.com' },
      { ...LIVE, connectionId: 'Not An ID' }
    ])
      expect(refusal(state, { type: 'shopify.connect', connection }), JSON.stringify(connection)).toMatch(/cannot be saved/);
    const saved = ok(state, { type: 'shopify.connect', connection: { ...LIVE } });
    expect(Object.keys(saved.site.shopify!).sort()).toEqual([
      'apiVersion',
      'connectionId',
      'mode',
      'provider',
      'publicToken',
      'shopDomain'
    ]);
  });

  it('choose a product again: only that one value, only for one of the store’s, only while it is still as it was found', () => {
    const { state, owner, nodeId, def, prop } = demoSite();
    const live = ok(state, { type: 'shopify.connect', connection: LIVE });
    const to = { kind: 'product', connectionId: 'shop-live1', id: 'gid://shopify/Product/9001', handle: 'soy-candle' };
    const place = { owner, nodeId, path: ['props', 'featured'] };
    const remapped = ok(live, { type: 'shopify.remapBinding', place, from: PRODUCT, to });
    const node = getTree(remapped, owner).nodes[nodeId] as InstanceNode;
    expect(node.props.featured).toEqual(to);
    expect((node.props.shelves as Array<{ collection: unknown }>)[0].collection).toEqual(COLLECTION);
    expect(unresolvedShopifyBindings(remapped)).toHaveLength(2);
    // A starting value too.
    const defaults = ok(remapped, {
      type: 'shopify.remapBinding',
      place: { definitionId: def.id, path: [prop, 'default'] },
      from: PRODUCT,
      to
    });
    expect((defaults.components[def.id].properties![prop] as unknown as { default: unknown }).default).toEqual(to);

    const refused = (op: Record<string, unknown>, s: ProjectState = live) =>
      refusal(s, { type: 'shopify.remapBinding', place, from: PRODUCT, to, ...op });
    expect(refused({ to: { ...to, connectionId: 'shop-demo1' } })).toMatch(/not from the store the site is connected to/);
    expect(refused({ to: { ...to, kind: 'collection', id: 'gid://shopify/Collection/1' } })).toMatch(/only be replaced by another product/);
    // Each of what was found is compared: the handle, the ID and the store it was chosen from.
    expect(refused({ from: { ...PRODUCT, handle: 'other' } })).toMatch(/changed since it was found/);
    expect(refused({ from: { ...PRODUCT, id: 'gid://shopify/Product/4445' } })).toMatch(/changed since it was found/);
    expect(refused({ from: { ...PRODUCT, connectionId: 'shop-other' } })).toMatch(/changed since it was found/);
    expect(refused({ place: { owner, nodeId, path: ['props', 'nothing'] } })).toMatch(/changed since it was found/);
    expect(refused({ place: { owner, nodeId: 'gone', path: ['props', 'featured'] } })).toMatch(/does not exist/);
    expect(refused({}, ok(live, { type: 'shopify.disconnect' }))).toMatch(/not connected to a Shopify store/);
    // Nothing else is reachable through it: a place must end at a binding.
    expect(refused({ place: { owner, nodeId, path: ['kind'] } })).toMatch(/changed since it was found/);
  });

  it('are never offered to the AI, in a run with every operation it can have', () => {
    const { state } = demoSite();
    const run = toolsForRun({
      state,
      selection: null,
      capabilities: { toolCalling: 'native', contextWindowTokens: 100000 },
      codeEnabled: true,
      definitionOps: true
    });
    const apply = JSON.stringify(run.tools.find((t) => t.name === 'apply_operations')?.parameters ?? null);
    // The run is offered operations at all, and its site settings among them; never the store's.
    expect(apply).toContain('"site.update"');
    expect(apply).not.toMatch(/shopify\./);
  });

  it('are refused from an AI run by the project, and taken from the editor', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-shopify-'));
    env.userData = mkdtempSync(join(tmpdir(), 'so-userdata-'));
    dirs.push(dir, env.userData);
    const s = await ProjectSession.create(dir, createStarterState('blank', 'Harbour Lane', false));
    open.push(s);
    const connect = { type: 'shopify.connect', connection: DEMO } as unknown as EditOperation;
    const remap = {
      type: 'shopify.remapBinding',
      place: { definitionId: 'x', path: ['p', 'default'] },
      from: PRODUCT,
      to: { ...PRODUCT, id: 'gid://shopify/Product/1' }
    } as unknown as EditOperation;
    const disconnect = { type: 'shopify.disconnect' } as EditOperation;
    const refusedHere = {
      ok: false,
      error: { code: 'SCOPE_MISMATCH', message: 'The site’s Shopify connection can only be changed in Site settings > Shopify.' }
    };
    for (const op of [connect, remap, disconnect])
      expect(await s.apply({ operations: [op] }, { label: 'AI', source: 'ai' }), op.type).toMatchObject(refusedHere);
    // From a run that is under way, whatever it says it is.
    expect(await s.beginRun('run-1')).toBeNull();
    for (const op of [connect, remap, disconnect])
      expect(await s.apply({ operations: [op] }, { label: 'AI', runId: 'run-1' }), op.type).toMatchObject(refusedHere);
    await s.abortRun();
    expect(s.state.site.shopify).toBeUndefined();
    expect((await s.apply({ operations: [connect] }, { label: 'Connect a Shopify store', source: 'user' })).ok).toBe(true);
    expect(s.state.site.shopify).toEqual(DEMO);
  });
});

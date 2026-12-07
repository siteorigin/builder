/**
 * A shop section on a site with no Shopify store (#4224): the editor shows sample products in it, and the website shows
 * visitors none, so Project health says so for each placed section (each one a design holds, too, where the design is
 * placed) until a store is connected, leading to Site settings > Shopify store, and the Publish and Export summaries
 * count it with the rest. A site with a store, or with no shop section, is told nothing.
 */
import { describe, expect, it } from 'vitest';
import type { Diagnostic } from '@shared/api';
import type { ShopifyConnection } from '@shared/shopify/connection';
import type { OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { SHOPIFY_UNCONNECTED, coreValidation, validateState } from '@pipeline/validate';
import { ValidationCache } from '@engine/validation-cache';
import { isShopSection } from '@engine/shop-sections';
import { healthNotes } from '@shared/export-summary';
import { destinationForDiagnostic, destinationLabel } from '../../src/renderer/src/lib/destinations';

const MOCK: ShopifyConnection = { connectionId: 'demo', provider: 'shopify', mode: 'mock', shopDomain: 'mock.shop', apiVersion: '2026-10' };
/** The five sections that read the store themselves, as the Foundation theme names them. */
const SECTIONS = ['shop.product-grid', 'shop.product-card', 'shop.collection-grid', 'shop.search', 'shop.product-details'];

/** The showcase, whose Pricing page places every shop component of the theme (each section, and the blocks in them). */
const showcase = (shopify?: unknown): ProjectState => {
  const s = createStarterState('showcase', 'Shop', false, 'foundation');
  return shopify === undefined ? s : { ...s, site: { ...s.site, shopify } as ProjectState['site'] };
};
const found = (s: ProjectState) => validateState(s).filter((d) => d.code === SHOPIFY_UNCONNECTED);
const defOf = (s: ProjectState, componentId: string) => Object.values(s.components).find((d) => d.componentId === componentId)!;
/** Each placement of a theme component, by its component, as [owner, node]. */
const placements = (s: ProjectState, componentId: string): Array<[OwnerRef, string]> => {
  const id = defOf(s, componentId).id;
  return Object.values(s.pages).flatMap((p) =>
    Object.values(p.nodes)
      .filter((n) => n.kind === 'instance' && n.definitionId === id)
      .map((n): [OwnerRef, string] => [{ kind: 'page', id: p.id }, n.id])
  );
};

describe('a shop section on a site with no store', () => {
  it('is a warning in Project health, once for each placed section and never for a block in one', () => {
    const s = showcase();
    const want = SECTIONS.flatMap((c) => placements(s, c));
    expect(want).toHaveLength(SECTIONS.length);
    const got = found(s);
    expect(got.map((d) => [d.severity, d.owner, d.nodeId])).toEqual(
      expect.arrayContaining(want.map(([owner, nodeId]) => ['warning', owner, nodeId]))
    );
    expect(got).toHaveLength(SECTIONS.length);
    // The blocks (filters, gallery, price, options, Add to cart) read the section around them.
    expect(
      Object.values(s.components)
        .filter(isShopSection)
        .map((d) => d.componentId)
        .sort()
    ).toEqual([...SECTIONS].sort());
    const grid = got.find((d) => d.nodeId === placements(s, 'shop.product-grid')[0][1])!;
    expect(grid.message).toBe(
      'Pricing: the site is not connected to a Shopify store, so visitors will see no products in Product grid. The editor shows sample products there until a store is connected in Site settings > Shopify store.'
    );
  });

  it('goes once a store is connected, and comes back when it is disconnected, through a session’s kept checks', () => {
    const cache = new ValidationCache();
    const none = showcase();
    const shop = (x: ProjectState) => coreValidation(x, cache).core.filter((d) => d.code === SHOPIFY_UNCONNECTED);
    expect(shop(none)).toHaveLength(SECTIONS.length);
    const connected = applyOperations(none, [{ type: 'shopify.connect', connection: { ...MOCK } }]).state;
    // The pages are the very same objects: only the site changed.
    expect(connected.pages).toBe(none.pages);
    expect(shop(connected)).toEqual([]);
    const again = applyOperations(connected, [{ type: 'shopify.disconnect' }]).state;
    expect(shop(again)).toHaveLength(SECTIONS.length);
  });

  it('is said wherever a section is placed: the shared header too', () => {
    const s = showcase();
    const header: OwnerRef = { kind: 'shell', id: 'header' };
    const r = applyOperations(s, [{ type: 'node.insert', owner: header, parentId: null, definitionId: defOf(s, 'shop.search').id }]);
    const nodeId = r.results[0].nodeId as string;
    expect(
      found(r.state)
        .filter((d) => d.owner?.kind === 'shell')
        .map((d) => [d.owner, d.nodeId, d.message.split(':')[0]])
    ).toEqual([[header, nodeId, 'Header']]);
  });

  it('is the one finding of a section whose chosen collection the missing store cannot resolve, until a store is connected', () => {
    const s = structuredClone(showcase());
    const [[owner, nodeId]] = placements(s, 'shop.product-grid');
    const grid = s.pages[owner.id].nodes[nodeId];
    if (grid.kind !== 'instance') throw new Error('The grid is not a placement.');
    // A collection chosen before the store was disconnected; the grid may no longer even read it ("Products I choose").
    grid.props = {
      ...grid.props,
      source: 'manual',
      collection: { kind: 'collection', connectionId: 'demo', id: 'gid://shopify/Collection/616', handle: 'candles' }
    };
    const at = (x: ProjectState) =>
      validateState(x)
        .filter((d) => d.nodeId === nodeId && d.code.startsWith('SHOPIFY_'))
        .map((d) => d.code);
    expect(at(s)).toEqual([SHOPIFY_UNCONNECTED]);
    // Another store: the collection is now what is wrong, said where it is chosen again.
    const other = applyOperations(s, [{ type: 'shopify.connect', connection: { ...MOCK, connectionId: 'other' } }]).state;
    expect(at(other)).toEqual(['SHOPIFY_BINDING_UNRESOLVED']);
    // Nor said anywhere else meanwhile: the grid is the only placement that chose from a store.
    expect(validateState(s).filter((d) => d.code === 'SHOPIFY_BINDING_UNRESOLVED')).toEqual([]);
  });

  it('says a connection a hand edit broke cannot be used', () => {
    const s = showcase({ provider: 'shopify', connectionId: 'x' });
    expect(validateState(s).some((d) => d.code === 'SHOPIFY_CONNECTION_INVALID')).toBe(true);
    const got = found(s);
    expect(got).toHaveLength(SECTIONS.length);
    expect(got[0].message).toMatch(/: the site’s Shopify connection cannot be used, so visitors will see no products in /);
  });

  it('is said of each section a design holds, where the design is placed, and not in the design itself', () => {
    let s = showcase();
    const home: OwnerRef = { kind: 'page', id: s.site.homePageId };
    let r = applyOperations(s, [{ type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' }]);
    const outer = r.results[0].nodeId as string;
    r = applyOperations(r.state, [
      { type: 'node.insert', owner: home, parentId: outer, slot: 'content', definitionId: defOf(s, 'shop.product-grid').id },
      { type: 'node.insert', owner: home, parentId: outer, slot: 'content', definitionId: defOf(s, 'shop.collection-grid').id }
    ]);
    r = applyOperations(r.state, [{ type: 'component.createFromNode', owner: home, nodeId: outer, name: 'Shop strip' }]);
    s = r.state;
    const strip = r.results[0].definitionId as string;
    const placed = Object.values(s.pages[home.id].nodes).find((n) => n.kind === 'instance' && n.definitionId === strip)!;
    const atHome = found(s).filter((d) => d.owner?.kind === 'page' && d.owner.id === home.id);
    expect(atHome.map((d) => d.nodeId)).toEqual([placed.id, placed.id]);
    // Each its own finding, named by the way to it through the design.
    expect(new Set(atHome.map((d) => d.site)).size).toBe(2);
    for (const d of atHome) expect(d.site).toMatch(new RegExp(`^${placed.id}\\|`));
    expect(atHome.map((d) => d.message.replace(/^.*no products in /, '').replace(/\. The editor.*$/, '')).sort()).toEqual([
      'Collection grid in Shop strip',
      'Product grid in Shop strip'
    ]);
    // The design's own tree is judged where it is placed.
    expect(found(s).filter((d) => d.owner?.kind === 'component')).toEqual([]);
    // A section taken out of the design goes from Home's findings, through a session's kept checks: Home is unchanged.
    const cache = new ValidationCache();
    const homeFindings = (x: ProjectState) =>
      coreValidation(x, cache).core.filter((d) => d.code === SHOPIFY_UNCONNECTED && d.owner?.kind === 'page' && d.owner.id === home.id);
    expect(homeFindings(s)).toHaveLength(2);
    const inner = Object.values(s.components[strip].tree!.nodes).find(
      (n) => n.kind === 'instance' && n.definitionId === defOf(s, 'shop.collection-grid').id
    )!;
    const fewer = applyOperations(s, [{ type: 'node.remove', owner: { kind: 'component', id: strip }, nodeId: inner.id }]).state;
    expect(fewer.pages[home.id]).toBe(s.pages[home.id]);
    expect(homeFindings(fewer).map((d) => d.message.replace(/^.*no products in /, '').replace(/\. The editor.*$/, ''))).toEqual([
      'Product grid in Shop strip'
    ]);
  });
});

describe('no warning', () => {
  it('for a site with a store', () => {
    expect(found(showcase(MOCK))).toEqual([]);
  });

  it('for a site with no shop section', () => {
    const s = createStarterState('business', 'Riverside Studio', false);
    expect(s.site.shopify).toBeUndefined();
    expect(found(s)).toEqual([]);
  });
});

describe('the finding', () => {
  const finding = (): Diagnostic => found(showcase())[0];

  it('leads to Site settings > Shopify store', () => {
    const dest = destinationForDiagnostic(showcase(), finding());
    expect(dest).toEqual({ kind: 'siteSection', section: 'site-shopify' });
    expect(destinationLabel(dest!)).toBe('Go to Shopify store');
  });

  it('is counted by the Publish and Export summaries with the other Project health warnings', () => {
    const s = showcase();
    const all = validateState(s);
    const without = all.filter((d) => d.code !== SHOPIFY_UNCONNECTED);
    const counted = healthNotes({ seo: [], diagnostics: all, shown: [] });
    const before = healthNotes({ seo: [], diagnostics: without, shown: [] });
    expect(counted.other - before.other).toBe(SECTIONS.length);
    expect(counted.otherDue - before.otherDue).toBe(SECTIONS.length);
  });
});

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
import { SHOPIFY_UNCONNECTED, coreValidation, shopUnconnectedNote, validateState, websiteShopProblems } from '@pipeline/validate';
import { ValidationCache } from '@engine/validation-cache';
import { isShopSection } from '@engine/shop-sections';
import { healthNotes, publishChecksText } from '@shared/export-summary';
import { destinationForDiagnostic, destinationLabel, noteState } from '../../src/renderer/src/lib/destinations';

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
    // A collection chosen before the store was disconnected, which the grid reads while its source is a collection.
    grid.props = {
      ...grid.props,
      source: 'collection',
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
    expect(counted.warnings - before.warnings).toBe(SECTIONS.length);
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any -- the renderer's readiness is loaded untyped, as other node tests load it, so its DOM types stay out of this project. */
const load = (path: string): Promise<any> => import(/* @vite-ignore */ path);
/* eslint-enable @typescript-eslint/no-explicit-any */

describe('the one note before a publish and after an export (#5881)', () => {
  const pageOf = (s: ProjectState) => placements(s, 'shop.product-grid')[0][0].id;
  const connect = (s: ProjectState) => applyOperations(s, [{ type: 'shopify.connect', connection: { ...MOCK } }]).state;

  it('says it once however many sections there are, leading to the store’s settings', () => {
    const s = showcase();
    expect(websiteShopProblems(s)).toHaveLength(SECTIONS.length);
    expect(shopUnconnectedNote(s)).toEqual({
      message: `The site is not connected to a Shopify store, so visitors will see no products in the ${SECTIONS.length} shop sections on Pricing. The sample products show only in the editor. Connect a store in Site settings › Shopify store.`,
      destination: { kind: 'siteSection', section: 'site-shopify' }
    });
    expect(shopUnconnectedNote(showcase({ provider: 'shopify', connectionId: 'x' }))).toEqual({
      message: expect.stringMatching(/^The site’s Shopify connection cannot be used, so visitors/),
      destination: { kind: 'siteSection', section: 'site-shopify' }
    });
  });

  it('names the first places a large shop is on and counts the rest', () => {
    const base = showcase();
    const search = defOf(base, 'shop.search').id;
    const grown = (n: number) =>
      Array.from({ length: n }, (_, i) => i).reduce(
        (s, i) =>
          applyOperations(s, [
            { type: 'page.create', pageId: `pg_s${i}`, title: `Shelf ${i}`, route: `/shelf-${i}/` },
            { type: 'node.insert', owner: { kind: 'page', id: `pg_s${i}` }, parentId: null, definitionId: search }
          ]).state,
        base
      );
    const where = (n: number) => / shop sections on (.*?)\. The sample/.exec(shopUnconnectedNote(grown(n))!.message)![1];
    expect(where(1)).toBe('Pricing and Shelf 0');
    expect(where(3)).toBe('Pricing, Shelf 0, Shelf 1 and Shelf 2');
    expect(where(4)).toBe('Pricing, Shelf 0, Shelf 1 and 2 more places');
    expect(where(5)).toBe('Pricing, Shelf 0, Shelf 1 and 3 more places');
  });

  it('says one section as one, and counts only those on the website, the shared header’s among them', () => {
    const s = showcase();
    const search = defOf(s, 'shop.search').id;
    const drafted = applyOperations(s, [{ type: 'page.update', pageId: pageOf(s), draft: true }]).state;
    const header: OwnerRef = { kind: 'shell', id: 'header' };
    const one = applyOperations(drafted, [{ type: 'node.insert', owner: header, parentId: null, definitionId: search }]).state;
    expect(shopUnconnectedNote(one)!.message).toMatch(/ no products in the shop section on the shared header\. The sample/);
    const two = applyOperations(one, [
      { type: 'node.insert', owner: { kind: 'page', id: s.site.homePageId }, parentId: null, definitionId: search }
    ]).state;
    const home = s.pages[s.site.homePageId].title;
    expect(shopUnconnectedNote(two)!.message).toContain(` in the 2 shop sections on ${home} and the shared header. `);
  });

  it('says nothing with a store connected, on a site with no shop, for a draft alone, or with the check turned off', () => {
    const s = showcase();
    expect(shopUnconnectedNote(connect(s))).toBeNull();
    expect(shopUnconnectedNote(createStarterState('studio', 'Folio', false))).toBeNull();
    const draft = applyOperations(s, [{ type: 'page.update', pageId: pageOf(s), draft: true }]).state;
    expect(found(draft)).toHaveLength(SECTIONS.length);
    expect(shopUnconnectedNote(draft)).toBeNull();
    const off = { ...s, manifest: { ...s.manifest, healthRules: { [SHOPIFY_UNCONNECTED]: 'off' } } } as ProjectState;
    expect(shopUnconnectedNote(off)).toBeNull();
    // At another level it is still said.
    const info = { ...s, manifest: { ...s.manifest, healthRules: { [SHOPIFY_UNCONNECTED]: 'info' } } } as ProjectState;
    expect(shopUnconnectedNote(info)).not.toBeNull();
  });

  it('is one thing to review, never a stop, and none while the holding page is on', async () => {
    const { contentFacts, publishStops, websiteReadiness } = await load('../../src/renderer/src/lib/publish-readiness');
    const r = websiteReadiness(showcase(), '2026-12-14');
    expect(r.shopNote).toEqual(shopUnconnectedNote(showcase()));
    const facts = contentFacts({ ...r, sourceSyncs: [] }, []);
    expect(facts.shop).toBe(true);
    const stops = publishStops({ readOnly: false, aiBusy: false, heldBack: false, toolsSettingUp: false, ...facts });
    expect(stops.filter((x: { at: string }) => x.at === 'shop')).toEqual([{ at: 'shop', kind: 'review' }]);
    expect(contentFacts({ ...r, held: 'coming-soon', sourceSyncs: [] }, []).shop).toBe(false);
    expect(
      publishChecksText({
        forms: 2,
        sampleContacts: [],
        search: false,
        shop: true,
        notices: 0,
        sourceSyncs: 0,
        tasks: 0,
        problems: 0,
        warnings: 0,
        seo: 0,
        other: 0,
        samples: 0
      }).lead
    ).toBe('Visitors can’t send 2 forms. The shop has no store connected.');
  });

  it('is not counted again with Project health’s warnings, which still count a draft’s', () => {
    const s = showcase();
    const counted = (x: ProjectState) => healthNotes({ seo: [], diagnostics: found(x), shown: websiteShopProblems(x) }).warnings;
    expect(counted(s)).toBe(0);
    const draft = applyOperations(s, [{ type: 'page.update', pageId: pageOf(s), draft: true }]).state;
    expect(counted(draft)).toBe(SECTIONS.length);
  });

  it('is open until a store is connected, and gone once the website shows no shop section', () => {
    const s = showcase();
    const note = shopUnconnectedNote(s)!;
    expect(noteState(s, note, [])).toBe('open');
    expect(noteState(connect(s), note, [])).toBe('fixed');
    const drafted = applyOperations(s, [{ type: 'page.update', pageId: pageOf(s), draft: true }]).state;
    expect(noteState(drafted, note, [])).toBe('gone');
    // With a store too, no products are promised to visitors of a website with no shop.
    expect(noteState(connect(drafted), note, [])).toBe('gone');
    // Another section of Site settings is not the shop's.
    expect(noteState(s, { message: 'x', destination: { kind: 'siteSection', section: 'site-endpoints' } }, [])).toBeNull();
  });
});

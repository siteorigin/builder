/**
 * The site's own sample shop (#5045): the collections and products the editor's shop components show while the site has
 * no store, read and checked as a whole (shared/shop-samples.ts), written into the editor's copy of the shop runtime as
 * the Storefront API gives them (generator/commerce/samples.ts), never into a website, and its pictures used, kept and
 * replaced as any of the project's are.
 */
import { describe, expect, it } from 'vitest';
import type { AssetRecord, ProjectState } from '@shared/types';
import type { ShopifyConnection } from '@shared/shopify/connection';
import { readShopSamples, type ShopSamples } from '@shared/shop-samples';
import { combinationStates, hasChoices, startingOptions, variantOf } from '@shared/shopify/variants';
import { createStarterState } from '@catalogue/starters';
import { applyOperations, assetUsages } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { assetPlaces } from '@engine/asset-places';
import { shopConnectionJs } from '@generator/commerce';
import { siteShopSamples } from '@generator/commerce/samples';
import { RUNTIME_DIR, generateProject } from '@generator/index';

const MOCK: ShopifyConnection = { connectionId: 'demo', provider: 'shopify', mode: 'mock', shopDomain: 'mock.shop', apiVersion: '2026-10' };

const BAKERY: ShopSamples = {
  collections: [
    { handle: 'bread', title: 'Bread', image: { assetId: 'img-bread', alt: 'Loaves' }, products: ['sourdough', 'rye'] },
    { id: 'gid://shopify/Collection/7', handle: 'cakes', title: 'Cakes', image: { assetId: 'img-gone' } }
  ],
  products: [
    {
      handle: 'sourdough',
      title: 'Sourdough loaf',
      description: 'Slow risen.\n\nBaked <daily>.',
      price: '8.5',
      compareAtPrice: '10',
      currencyCode: 'NZD',
      images: [{ assetId: 'img-loaf' }, { url: 'https://example.com/crumb.jpg', width: 400 }],
      options: [
        { name: 'Size', values: ['Small', 'Large'] },
        { name: 'Slicing', values: ['Sliced', 'Whole', 'Halved'] }
      ]
    },
    { id: 'gid://shopify/Product/42', handle: 'rye', title: 'Dark rye', price: '9', available: false }
  ]
};

const picture = (id: string, file: string): AssetRecord =>
  ({
    id,
    name: file,
    file: `static/images/${file}`,
    mime: 'image/webp',
    kind: 'image',
    bytes: 10,
    width: 800,
    height: 600,
    hash: id
  }) as AssetRecord;

/** The showcase (every shop component placed), with no store, a bakery's samples (null: none) and their pictures. */
function bakery(samples: unknown = structuredClone(BAKERY), shopify?: ShopifyConnection): ProjectState {
  const s = createStarterState('showcase', 'Bakery', false, 'foundation');
  s.assets.assets['img-bread'] = picture('img-bread', 'bread.webp');
  s.assets.assets['img-loaf'] = picture('img-loaf', 'loaf.webp');
  s.assets.assets['img-other'] = picture('img-other', 'other.webp');
  if (samples !== null) s.site.shopSamples = samples as ShopSamples;
  if (shopify) s.site.shopify = shopify;
  return s;
}

describe('reading a sample shop', () => {
  it('takes a catalogue of collections and products, each optional', () => {
    expect(readShopSamples(BAKERY)).toEqual({ ok: true, samples: BAKERY });
    expect(readShopSamples({}).ok).toBe(true);
    expect(readShopSamples({ products: [{ handle: 'bun', title: 'Bun', price: '2' }] }).ok).toBe(true);
  });

  it('refuses the whole catalogue, saying what is wrong, when any part of it is', () => {
    const problem = (v: unknown) => {
      const r = readShopSamples(v);
      return r.ok ? null : r.problem;
    };
    const bun = { handle: 'bun', title: 'Bun', price: '2' };
    expect(problem({ products: [bun, { ...bun }] })).toBe('products name the handle "bun" twice');
    expect(problem({ products: [bun], collections: [{ handle: 'buns', title: 'Buns', products: ['scone'] }] })).toBe(
      'collections.0.products name "scone", which is not a product'
    );
    expect(problem({ products: [{ ...bun, price: '2.505' }] })).toContain('products.0.price');
    expect(problem({ products: [{ ...bun, handle: 'Bun Loaf' }] })).toContain('products.0.handle');
    expect(problem({ products: [{ ...bun, id: 'gid://shopify/Collection/1' }] })).toContain('products.0.id');
    expect(problem({ products: [{ ...bun, images: [{ url: 'http://example.com/a.jpg' }] }] })).toContain('products.0.images.0');
    const values = Array.from({ length: 11 }, (_, i) => `v${i}`);
    expect(
      problem({
        products: [
          {
            ...bun,
            options: [
              { name: 'A', values },
              { name: 'B', values }
            ]
          }
        ]
      })
    ).toBe('products.0.options make 121 combinations, more than 100');
    expect(problem({ products: [{ ...bun, options: [{ name: 'A', values: ['x', 'x'] }] }] })).toBe(
      'products.0.options.0.values name "x" twice'
    );
    expect(problem({ products: [bun], extra: true })).not.toBeNull();
    expect(problem([])).not.toBeNull();
  });
});

describe('the sample shop as the shop runtime reads it', () => {
  it('gives each product as Shopify would: its pictures, prices and every combination of its options', () => {
    const shop = siteShopSamples(bakery())!;
    const [loaf, rye] = shop.products!;
    expect(loaf.id).toBe('gid://shopify/Product/site-sourdough');
    expect(loaf.featuredImage).toEqual({ id: null, url: '/images/loaf.webp', altText: 'Sourdough loaf', width: 800, height: 600 });
    expect(loaf.images.nodes.map((i) => i.url)).toEqual(['/images/loaf.webp', 'https://example.com/crumb.jpg']);
    expect(loaf.priceRange.minVariantPrice).toEqual({ amount: '8.5', currencyCode: 'NZD' });
    expect(loaf.compareAtPriceRange.minVariantPrice).toEqual({ amount: '10', currencyCode: 'NZD' });
    // Its words are text, never markup.
    expect(loaf.descriptionHtml).toBe('<p>Slow risen.</p><p>Baked &#60;daily&#62;.</p>');
    expect(loaf.options.map((o) => [o.name, o.optionValues.map((v) => v.name)])).toEqual([
      ['Size', ['Small', 'Large']],
      ['Slicing', ['Sliced', 'Whole', 'Halved']]
    ]);
    expect(loaf.variants.nodes.map((v) => v.title)).toEqual([
      'Small / Sliced',
      'Small / Whole',
      'Small / Halved',
      'Large / Sliced',
      'Large / Whole',
      'Large / Halved'
    ]);
    expect(hasChoices(loaf)).toBe(true);
    const chosen = startingOptions(loaf, { Size: 'Large' });
    expect(chosen).toEqual([
      { name: 'Size', value: 'Large' },
      { name: 'Slicing', value: 'Sliced' }
    ]);
    expect(variantOf(loaf.variants.nodes, chosen)?.title).toBe('Large / Sliced');
    expect(combinationStates(loaf)(chosen)).toBe('available');
    // Its own ID, kept; and sold out in every combination it has.
    expect(rye.id).toBe('gid://shopify/Product/42');
    expect(rye.availableForSale).toBe(false);
  });

  it('gives a product with nothing to choose one variant, which its page buys with no choice made', () => {
    const rye = siteShopSamples(bakery())!.products![1];
    expect(rye.options).toEqual([]);
    expect(rye.variants.nodes).toHaveLength(1);
    expect(rye.variants.nodes[0].selectedOptions).toEqual([]);
    expect(rye.selectedOrFirstAvailableVariant).toBe(rye.variants.nodes[0]);
    expect(hasChoices(rye)).toBe(false);
    const chosen = startingOptions(rye);
    expect(chosen).toEqual([]);
    expect(variantOf(rye.variants.nodes, chosen)).toBe(rye.variants.nodes[0]);
    expect(combinationStates(rye)(chosen)).toBe('sold-out');
  });

  it('gives each collection its cover and its products, in order; a picture the project lacks is none', () => {
    const [bread, cakes] = siteShopSamples(bakery())!.collections!;
    expect(bread).toEqual({
      id: 'gid://shopify/Collection/site-bread',
      handle: 'bread',
      title: 'Bread',
      description: '',
      image: { id: null, url: '/images/bread.webp', altText: 'Loaves', width: 800, height: 600 },
      products: ['gid://shopify/Product/site-sourdough', 'gid://shopify/Product/42']
    });
    expect(cakes).toMatchObject({ id: 'gid://shopify/Collection/7', image: null, products: [] });
  });

  it('is none for a site that supplies none, or a catalogue that cannot be read', () => {
    expect(siteShopSamples(bakery(null))).toBeNull();
    expect(siteShopSamples(bakery({}))).toBeNull();
    expect(siteShopSamples(bakery({ products: [{ handle: 'bun' }] }))).toBeNull();
    // One kind alone: the other is the built-in samples'.
    expect(siteShopSamples(bakery({ products: [{ handle: 'bun', title: 'Bun', price: '2' }] }))).toMatchObject({ collections: null });
  });
});

describe('the sample shop in the editor’s runtime', () => {
  const samplesOf = (js: string) => JSON.parse(/export const samples = (.*);\n/.exec(js)![1]);

  it('is written for a site with no store, in place of the built-in samples, and never into a website', () => {
    const page = samplesOf(shopConnectionJs(bakery(), 'page'));
    expect(page.site.collections.map((c: { title: string }) => c.title)).toEqual(['Bread', 'Cakes']);
    // The built-in ones stay for a kind the site supplies none of.
    expect(page.grid.nodes).toHaveLength(4);
    expect(samplesOf(shopConnectionJs(bakery(), 'alone')).site.products).toHaveLength(2);
    // A connected site reads its store: the samples there are only for when it cannot.
    expect(samplesOf(shopConnectionJs(bakery(undefined, MOCK), 'page')).site).toBeUndefined();
    expect(shopConnectionJs(bakery(), false)).toContain('export const samples = null;');
  });

  it('reaches the editor’s generated site, and no exported one', () => {
    const file = `${RUNTIME_DIR}/shop-connection.js`;
    expect(generateProject(bakery(), { instrument: true }).get(file)).toContain('Sourdough loaf');
    const website = generateProject(bakery());
    for (const [path, source] of website) {
      expect(source, path).not.toContain('Sourdough loaf');
      expect(source, path).not.toContain('shopSamples');
    }
  });
});

describe('the sample shop in the project', () => {
  it('is checked by Project health: one that cannot be read, and a picture the project does not have', () => {
    const codes = (s: ProjectState) => validateState(s).filter((d) => d.code === 'SHOP_SAMPLES_INVALID');
    expect(codes(createStarterState('showcase', 'Bakery', false, 'foundation'))).toEqual([]);
    expect(codes(bakery()).map((d) => d.message)).toEqual([
      'The site’s sample shop shows the image “img-gone”, which is not an image in the project, so the editor shows it with no picture.'
    ]);
    expect(codes(bakery({ products: [{ handle: 'bun', title: 'Bun' }] })).map((d) => d.message)).toEqual([
      'The site’s sample shop cannot be read: products.0.price invalid input: expected string, received undefined. The editor shows its built-in sample products until it is corrected.'
    ]);
  });

  it('uses its pictures: counted and listed, kept from removal, and changed by a whole replacement', () => {
    const s = bakery();
    expect(assetUsages(s)['img-bread']).toBe(1);
    expect(assetPlaces(s, 'img-loaf')).toEqual([{ key: 'shop-samples', where: 'the site', what: 'its sample shop', count: 1 }]);
    expect(() => applyOperations(s, [{ type: 'asset.remove', assetId: 'img-bread' }])).toThrow(/used 1 time/);
    const after = applyOperations(s, [{ type: 'asset.replace', assetId: 'img-bread', withAssetId: 'img-other' }]).state;
    expect(after.site.shopSamples!.collections![0].image).toEqual({ assetId: 'img-other', alt: 'Loaves' });
  });
});

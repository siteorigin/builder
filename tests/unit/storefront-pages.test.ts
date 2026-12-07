/**
 * What the storefront's pages are made from (#3219, src/shared/storefront/): their addresses, the answers a server keeps,
 * the values the templates show, and what each page tells search engines, all from what the store answered.
 */
import { describe, expect, it, vi } from 'vitest';
import type { StorefrontClient } from '@shared/shopify/client';
import type { Collection, Product } from '@shared/shopify/operations';
import { cacheKey, catalogueCache, type CacheScope } from '@shared/storefront/cache';
import {
  catalogueHandles,
  listProps,
  loadProduct,
  loadSearch,
  loadShop,
  productProps,
  storefrontHead,
  storefrontSitemap,
  type StorefrontSite
} from '@shared/storefront/pages';
import { cataloguePath, storefrontPath, storefrontTarget } from '@shared/storefront/routes';
import collectionAnswer from './fixtures/shopify/collection.json';
import productAnswer from './fixtures/shopify/product.multi-variant.json';

const product = productAnswer.data.product as unknown as Product;
const collection = collectionAnswer.data.collection as unknown as Collection;
const SITE: StorefrontSite = {
  name: 'Harbour Lane',
  description: 'A shop by the sea.',
  url: 'https://harbour.example/venue',
  image: 'https://harbour.example/venue/share.png',
  locale: 'en-US',
  noindex: false
};
const WORDS = {
  home: 'Home',
  storeShop: 'Shop',
  storeInStock: 'In stock',
  storeSoldOut: 'Sold out',
  storeFrom: 'From {price}',
  storeWas: 'Was {price}',
  storeEmpty: 'Nothing yet',
  storeNone: 'None match “{query}”',
  storeMore: 'More',
  searchButton: 'Search'
};
const graphOf = (head: { graph: string | null }) => (JSON.parse(head.graph!) as { '@graph': Array<Record<string, any>> })['@graph'];

describe('the storefront’s addresses', () => {
  it('come from a handle escaped once, and from nothing that is not one', () => {
    expect(cataloguePath('product', 'deep-orange')).toBe('/products/deep-orange/');
    expect(cataloguePath('collection', 'candles')).toBe('/collections/candles/');
    expect(cataloguePath('product', 'café')).toBe('/products/caf%C3%A9/');
    for (const bad of ['', 'a/b', '../cart', 'a?b', null, 7]) expect(cataloguePath('product', bad), String(bad)).toBeNull();
  });

  it('are named by a link and read back', () => {
    for (const [target, path] of [
      ['shop', '/shop/'],
      ['search', '/search/'],
      ['cart', '/cart/'],
      ['products/candle', '/products/candle/'],
      ['collections/candles', '/collections/candles/']
    ] as const) {
      expect(storefrontPath(target)).toBe(path);
      expect(storefrontTarget(path)).toBe(target);
    }
    for (const bad of ['about', 'products', 'products/a/b', 'toString', 'pages/x', '']) expect(storefrontPath(bad), bad).toBeNull();
  });
});

describe('the answers a server keeps', () => {
  const scope = (over: Partial<CacheScope> = {}): CacheScope => ({
    shop: 's.myshopify.com',
    apiVersion: '2026-10',
    market: { country: 'US', language: 'EN' },
    operation: 'product',
    variables: { handle: 'a', after: null },
    ...over
  });

  it('are kept apart by shop, API version, country, language, operation and variables, in any key order', () => {
    const others = [
      scope({ shop: 't.myshopify.com' }),
      scope({ apiVersion: '2026-07' }),
      scope({ market: { country: 'GB', language: 'EN' } }),
      scope({ market: { country: 'US', language: 'ES' } }),
      scope({ market: undefined }),
      scope({ operation: 'collection' }),
      scope({ variables: { handle: 'b', after: null } })
    ];
    expect(new Set([scope(), ...others].map(cacheKey)).size).toBe(others.length + 1);
    expect(cacheKey(scope({ variables: { after: null, handle: 'a' } }))).toBe(cacheKey(scope()));
  });

  it('last the time given, and an error is never kept', async () => {
    let now = 0;
    const cache = catalogueCache(30, () => now);
    const ask = vi.fn(async () => 'answer');
    await cache.read(scope(), ask);
    now = 29_999;
    await cache.read(scope(), ask);
    expect(ask).toHaveBeenCalledTimes(1);
    now = 30_000;
    await cache.read(scope(), ask);
    expect(ask).toHaveBeenCalledTimes(2);
    // The time is the one given.
    let later = 0;
    const long = catalogueCache(60, () => later);
    const again = vi.fn(async () => 'answer');
    await long.read(scope(), again);
    later = 59_999;
    await long.read(scope(), again);
    expect(again).toHaveBeenCalledTimes(1);
    await expect(cache.read(scope({ operation: 'shop' }), () => Promise.reject(new Error('down')))).rejects.toThrow('down');
    expect(await cache.read(scope({ operation: 'shop' }), async () => 'up')).toBe('up');
  });

  it('keep none at 0 seconds, and let the oldest go past the limit', async () => {
    const none = catalogueCache(0);
    expect(await none.read(scope(), async () => 1)).toBe(1);
    expect(await none.read(scope(), async () => 2)).toBe(2);
    expect(none.size).toBe(0);
    const two = catalogueCache(30, () => 0, 2);
    for (const handle of ['a', 'b', 'c']) await two.read(scope({ variables: { handle } }), async () => handle);
    expect(two.size).toBe(2);
    expect(await two.read(scope({ variables: { handle: 'a' } }), async () => 'asked again')).toBe('asked again');
  });
});

describe('what a page asks the store', () => {
  it('gives null for an unknown handle, and asks nothing for an empty search', async () => {
    const client = { getProduct: vi.fn(async () => null), search: vi.fn() } as unknown as StorefrontClient;
    expect(await loadProduct(client, 'nope')).toBeNull();
    expect(await loadSearch(client, '   ')).toEqual({ kind: 'search', query: '', results: null });
    expect(client.search).not.toHaveBeenCalled();
  });

  it('asks for the collections with the first products only', async () => {
    const page = { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } };
    const client = { listProducts: vi.fn(async () => page), listCollections: vi.fn(async () => page) } as unknown as StorefrontClient;
    await loadShop(client);
    expect(client.listCollections).toHaveBeenCalledTimes(1);
    await loadShop(client, { after: 'x' });
    expect(client.listCollections).toHaveBeenCalledTimes(1);
    expect(client.listProducts).toHaveBeenLastCalledWith(expect.objectContaining({ after: 'x' }));
  });

  it('lists every handle once, up to the limit, and stops at a cursor that does not move', async () => {
    const pages = [
      { nodes: [{ handle: 'a' }, { handle: 'b' }], pageInfo: { hasNextPage: true, endCursor: '1' } },
      { nodes: [{ handle: 'b' }, { handle: 'c' }], pageInfo: { hasNextPage: true, endCursor: '1' } }
    ];
    const client = {
      listProducts: vi.fn(async ({ after }: { after: string | null }) => pages[after ? 1 : 0]),
      listCollections: vi.fn(async () => pages[1])
    } as unknown as StorefrontClient;
    expect(await catalogueHandles(client, 10)).toEqual({ products: ['a', 'b', 'c'], collections: ['b', 'c'] });
    expect((await catalogueHandles(client, 1)).products).toEqual(['a']);
    // The store's word that a page is the last one ends it, whatever cursor it names.
    const last = vi.fn(async () => ({ nodes: [{ handle: 'z' }], pageInfo: { hasNextPage: false, endCursor: 'more' } }));
    expect((await catalogueHandles({ listProducts: last, listCollections: last } as unknown as StorefrontClient, 10)).products).toEqual([
      'z'
    ]);
    expect(last).toHaveBeenCalledTimes(2);
  });
});

describe('what the templates show', () => {
  it('gives the product template the selected variant’s own price and availability', () => {
    expect(productProps({ kind: 'product', product }, SITE, WORDS)).toMatchObject({
      title: 'Deep Orange Soy Candle',
      price: '$25.00',
      compareAtPrice: '',
      availability: 'In stock',
      soldOut: false,
      trail: [
        { label: 'Home', link: { href: '/' } },
        { label: 'Shop', link: { href: '/shop/' } }
      ]
    });
    expect(
      productProps(
        { kind: 'product', product: { ...product, selectedOrFirstAvailableVariant: null, availableForSale: false } as Product },
        SITE,
        WORDS
      )
    ).toMatchObject({ price: '$25.00', availability: 'Sold out' });
    const variant = {
      ...product.selectedOrFirstAvailableVariant!,
      availableForSale: false,
      price: { amount: '20.0', currencyCode: 'USD' },
      compareAtPrice: { amount: '30.0', currencyCode: 'USD' }
    };
    expect(
      productProps({ kind: 'product', product: { ...product, selectedOrFirstAvailableVariant: variant } as Product }, SITE, WORDS)
    ).toMatchObject({ price: '$20.00', compareAtPrice: 'Was $30.00', availability: 'Sold out', soldOut: true });
  });

  it('gives the collection template each list, with the address of its next products', () => {
    const shown = listProps({ kind: 'collection', collection }, SITE, WORDS);
    expect(shown.products.map((p) => p.link.href)).toEqual(['/products/deep-orange-soy-candle/', '/products/rust-red-campfire-candle/']);
    expect(shown.products[0].price).toBe('From $25.00');
    expect(shown.moreLink!.href).toBe(`/collections/earthen-glow-vessels/?after=${collection.products.pageInfo.endCursor}`);
    const products = collection.products as never;
    expect(listProps({ kind: 'shop', products, collections: [] }, SITE, WORDS)).toMatchObject({
      title: 'Shop',
      products: [{ title: 'Deep Orange Soy Candle' }, {}],
      moreLink: { href: expect.stringMatching(/^\/shop\/\?after=/) }
    });
    expect(listProps({ kind: 'search', query: 'wax', results: collection.products as never }, SITE, WORDS).moreLink!.href).toMatch(
      /^\/search\/\?q=wax&after=/
    );
    const none = { nodes: [], pageInfo: { hasNextPage: false, endCursor: null }, totalCount: 0, productFilters: [] };
    expect(listProps({ kind: 'search', query: '$& x', results: none as never }, SITE, WORDS)).toMatchObject({
      emptyText: 'None match “$& x”',
      moreLink: null
    });
    expect(listProps({ kind: 'search', query: '', results: null }, SITE, WORDS).emptyText).toBe('');
  });
});

describe('what a page tells search engines', () => {
  it('is Shopify’s search title and description, then the product’s, at the site’s own address', () => {
    const head = storefrontHead(
      { kind: 'product', product: { ...product, seo: { title: 'SEO title', description: 'SEO words' } } as Product },
      SITE,
      WORDS
    );
    expect(head).toMatchObject({
      title: 'SEO title · Harbour Lane',
      description: 'SEO words',
      canonical: 'https://harbour.example/venue/products/deep-orange-soy-candle/',
      type: 'product',
      image: product.featuredImage!.url,
      noindex: false
    });
    expect(
      storefrontHead(
        { kind: 'product', product: { ...product, seo: { title: null, description: ' ' }, description: 'Own  words' } as Product },
        SITE,
        WORDS
      )
    ).toMatchObject({ title: 'Deep Orange Soy Candle · Harbour Lane', description: 'Own words' });
    expect(
      storefrontHead(
        { kind: 'collection', collection: { ...collection, seo: { title: 'Candle SEO', description: 'Candle words' } } as Collection },
        SITE,
        WORDS
      )
    ).toMatchObject({ title: 'Candle SEO · Harbour Lane', description: 'Candle words', type: 'website' });
    expect(storefrontHead({ kind: 'shop', products: collection.products as never, collections: [] }, SITE, WORDS)).toMatchObject({
      title: 'Shop · Harbour Lane',
      description: SITE.description,
      image: SITE.image
    });
  });

  it('offers each variant at its own price and availability, and nothing for a product with none', () => {
    const first = product.variants!.nodes[0];
    const sold = {
      ...product,
      variants: { ...product.variants, nodes: [{ ...first, availableForSale: false, price: { amount: '19.5', currencyCode: 'GBP' } }] },
      selectedOrFirstAvailableVariant: null
    } as unknown as Product;
    expect(graphOf(storefrontHead({ kind: 'product', product: sold }, SITE, WORDS))[0].offers).toMatchObject({
      price: '19.5',
      priceCurrency: 'GBP',
      availability: 'https://schema.org/OutOfStock'
    });
    const all = graphOf(storefrontHead({ kind: 'product', product }, SITE, WORDS));
    expect(all[0].offers).toHaveLength(product.variants!.nodes.length);
    expect(all[0].offers.map((o: { price: string }) => o.price)).toEqual(product.variants!.nodes.map((v) => v.price.amount));
    expect(all[1].itemListElement.map((s: { item: string }) => s.item)).toEqual([
      'https://harbour.example/venue/',
      'https://harbour.example/venue/shop/',
      'https://harbour.example/venue/products/deep-orange-soy-candle/'
    ]);
    const apart = {
      ...product,
      selectedOrFirstAvailableVariant: {
        ...product.variants!.nodes[0],
        id: 'gid://shopify/ProductVariant/other',
        price: { amount: '99.0', currencyCode: 'USD' }
      }
    } as unknown as Product;
    expect(
      graphOf(storefrontHead({ kind: 'product', product: apart }, SITE, WORDS))[0].offers.map((o: { price: string }) => o.price)
    ).toContain('99.0');
    const bare = { ...product, variants: { ...product.variants, nodes: [] }, selectedOrFirstAvailableVariant: null } as unknown as Product;
    expect(graphOf(storefrontHead({ kind: 'product', product: bare }, SITE, WORDS))[0]).not.toHaveProperty('offers');
  });

  it('never lets a product’s text end the script it is in', () => {
    const head = storefrontHead(
      { kind: 'product', product: { ...product, title: '</script><script>alert(1)</script>' } as Product },
      SITE,
      WORDS
    );
    expect(head.graph).not.toContain('<');
    expect(graphOf(head)[0].name).toContain('</script>');
  });

  it('keeps a search, a hidden site and a page with no answer out of the index', () => {
    for (const data of [null, { kind: 'search', query: 'x', results: null }] as const)
      expect(storefrontHead(data, SITE, WORDS)).toMatchObject({ noindex: true, graph: null });
    expect(storefrontHead({ kind: 'product', product }, { ...SITE, noindex: true }, WORDS)).toMatchObject({ noindex: true, graph: null });
    expect(storefrontHead({ kind: 'product', product }, { ...SITE, url: null }, WORDS).canonical).toBeNull();
  });

  it('lists the shop, the products and the collections in the sitemap', () => {
    const xml = storefrontSitemap(SITE.url!, { products: ['a', 'bad/handle', 'a'], collections: ['c'] });
    const closed = storefrontSitemap(SITE.url!, { products: ['a'], collections: ['c'] }, { closed: ['/collections/'], ownShop: true });
    expect([...closed.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1])).toEqual([`${SITE.url}/products/a/`]);
    expect([...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1])).toEqual(
      ['/shop/', '/products/a/', '/collections/c/'].map((p) => SITE.url + p)
    );
  });
});

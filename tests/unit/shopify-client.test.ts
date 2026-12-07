/**
 * The Storefront client's contract (#3217), offline: every operation's document checked against Shopify's 2026-10
 * schema, and every request any test here sends checked against it too (its variables coerced to the types the
 * document declares), answers read from frozen Mock.shop fixtures (single- and multi-variant products, sold out, on
 * sale, without images, pages of results, carts, refusals and warnings, GraphQL errors), how each failure is classed
 * and when a request is tried again, cancellation, the three ways of signing in, and a private token kept out of every
 * error, log and inspection.
 *
 * The fixtures were captured from Mock.shop on 2026-12-02, with a few values changed to make the cases a demo store
 * lacks: on page 2 of the products, artisan-night-lamp has no image and handcrafted-ceramic-table-lamp is sold out; in
 * the multi-variant product, Charcoal / Glazed is sold out and Sand / Satin has a compare-at price; the single-variant
 * product has no images; and the collection has a live store's filters (Mock.shop offers none).
 */
import { inspect } from 'node:util';
import { buildSchema, getVariableValues, Kind, parse, validate, type OperationDefinitionNode } from 'graphql';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStorefrontClient, type StorefrontClient } from '@shared/shopify/client';
import { createServerStorefrontClient } from '@shared/shopify/client.server';
import { SHOPIFY_COUNTRIES, SHOPIFY_LANGUAGES, type ShopifyConnection } from '@shared/shopify/connection';
import { isShopifyGid } from '@shared/shopify/gid';
import { formatMoney, isSalePrice } from '@shared/shopify/money';
import { DOCUMENTS, MUTATIONS, operationName, type OperationName } from '@shared/shopify/operations';
import { inBrowser, StorefrontError, storefrontTransport } from '@shared/shopify/transport';
import STOREFRONT_SCHEMA from './fixtures/shopify/storefront-2026-10.graphql?raw';
import cartBuyerIdentity from './fixtures/shopify/cart.buyer-identity.json';
import cartCheckoutUrl from './fixtures/shopify/cart.checkout-url.json';
import cartCreate from './fixtures/shopify/cart.create.json';
import cartDiscountCodes from './fixtures/shopify/cart.discount-codes.json';
import cartGet from './fixtures/shopify/cart.get.json';
import cartLinesAdd from './fixtures/shopify/cart.lines-add.json';
import cartLinesAddUserErrors from './fixtures/shopify/cart.lines-add.user-errors.json';
import cartLinesRemove from './fixtures/shopify/cart.lines-remove.json';
import cartLinesUpdate from './fixtures/shopify/cart.lines-update.json';
import cartNotFound from './fixtures/shopify/cart.not-found.json';
import collection from './fixtures/shopify/collection.json';
import invalidVariable from './fixtures/shopify/graphql-errors.invalid-variable.json';
import throttled from './fixtures/shopify/graphql-errors.throttled.json';
import undefinedField from './fixtures/shopify/graphql-errors.undefined-field.json';
import listCollections from './fixtures/shopify/list-collections.json';
import productsPage1 from './fixtures/shopify/list-products.page-1.json';
import productsPage2 from './fixtures/shopify/list-products.page-2.json';
import localization from './fixtures/shopify/localization.json';
import predictiveSearch from './fixtures/shopify/predictive-search.json';
import multiVariant from './fixtures/shopify/product.multi-variant.json';
import productNotFound from './fixtures/shopify/product.not-found.json';
import singleVariant from './fixtures/shopify/product.single-variant.json';
import search from './fixtures/shopify/search.json';

const LIVE: ShopifyConnection = {
  connectionId: 'store',
  provider: 'shopify',
  mode: 'live',
  shopDomain: 'riverside-studio.myshopify.com',
  apiVersion: '2026-10'
};
const MOCK: ShopifyConnection = {
  connectionId: 'demo',
  provider: 'shopify',
  mode: 'mock',
  shopDomain: 'candles.mock.shop',
  apiVersion: '2026-10'
};
const PUBLIC_TOKEN = '0123456789abcdef0123456789abcdef';
const PRIVATE_TOKEN = 'shpss_SENTINEL_PRIVATE_TOKEN_9f3a';
const BUYER_IP = '203.0.113.77';
const CART_ID = 'gid://shopify/Cart/c1-fixture0001?key=fixturekey0001';

/**
 * Shopify's Storefront API 2026-10 schema, introspected from https://shopify.dev/storefront-graphql-direct-proxy/2026-10
 * on 2026-12-02 and printed without its descriptions. Shopify's schema breaks one of graphql-js 17's rules for schemas
 * (a deprecated field standing for an interface's field that is not), so it is taken as valid: what is checked here is
 * the requests against it.
 */
const schema = buildSchema(STOREFRONT_SCHEMA, { assumeValid: true });

/** What Shopify would refuse in a request: its document against the schema, its variables against the types the document declares. */
function requestProblems(query: string, variables: Record<string, unknown>): string[] {
  let doc;
  try {
    doc = parse(query);
  } catch (e) {
    return [(e as Error).message];
  }
  const errors = validate(schema, doc).map((e) => e.message);
  if (errors.length) return errors;
  const op = doc.definitions.find((d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION)!;
  return getVariableValues(schema, op.variableDefinitions ?? [], variables).errors?.map((e) => e.message) ?? [];
}

interface Sent {
  url: string;
  init: RequestInit;
  headers: Record<string, string>;
  body: { query: string; variables: Record<string, unknown> };
}

/** An answer for one operation: the fake notes it when the request is for another. */
interface Reply {
  op: string;
  answer: Response;
}

type Answer = Response | Reply | ((signal: AbortSignal) => Promise<Response>) | Error;

/** Whatever a fake request did wrong: every test ends with none. */
const problems: string[] = [];

/**
 * A fetch that answers from a queue (the last answer repeats), keeps what it was sent, and notes any request Shopify
 * would refuse and any answered with another operation's fixture.
 */
function fakeFetch(...answers: Answer[]) {
  const sent: Sent[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
    const headers = Object.fromEntries(Object.entries(init.headers as Record<string, string>));
    const body = JSON.parse(String(init.body)) as Sent['body'];
    sent.push({ url: String(url), init, headers, body });
    const op = operationName(body.query);
    for (const p of requestProblems(body.query, body.variables)) problems.push(`${op}: ${p}`);
    const answer = answers.length > 1 ? answers.shift()! : answers[0];
    if (answer instanceof Error) throw answer;
    if (typeof answer === 'function') return answer(init.signal!);
    if ('op' in answer) {
      if (answer.op !== op) problems.push(`${op} was answered with ${answer.op}'s fixture`);
      return answer.answer.clone();
    }
    return answer.clone();
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, sent, calls: () => fetch.mock.calls.length };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
/** A fixture as the answer to `op` only. */
const reply = (op: string, body: unknown): Reply => ({ op, answer: json(body) });
const hang = (signal: AbortSignal) =>
  new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
const noWait = vi.fn(async () => {});
const client = (answers: Answer[], conn: ShopifyConnection = MOCK, opts: Record<string, unknown> = {}) => {
  const f = fakeFetch(...answers);
  return { ...f, c: createStorefrontClient(conn, { fetch: f.fetch, wait: noWait, ...opts }) };
};
const failure = async (p: Promise<unknown>): Promise<StorefrontError> => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(StorefrontError);
    return e as StorefrontError;
  }
  throw new Error('It did not fail.');
};

afterEach(() => {
  noWait.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(problems.splice(0)).toEqual([]);
});

describe('operation documents', () => {
  const NAMES: Record<OperationName, string> = {
    listProducts: 'ListProducts',
    getProduct: 'GetProduct',
    getProductVariant: 'GetProductVariant',
    getProductPurchase: 'GetProductPurchase',
    getProductsById: 'GetProductsById',
    getCollectionsById: 'GetCollectionsById',
    listCollections: 'ListCollections',
    getCollection: 'GetCollection',
    search: 'Search',
    predictiveSearch: 'PredictiveSearch',
    getLocalization: 'GetLocalization',
    getCart: 'GetCart',
    getCheckout: 'GetCheckout',
    createCart: 'CreateCart',
    addLines: 'AddCartLines',
    updateLines: 'UpdateCartLines',
    removeLines: 'RemoveCartLines',
    applyDiscounts: 'ApplyCartDiscountCodes',
    setBuyerIdentity: 'SetCartBuyerIdentity'
  };

  it('covers every client method, each document one Shopify’s 2026-10 schema takes', () => {
    expect(Object.keys(DOCUMENTS).sort()).toEqual(Object.keys(NAMES).sort());
    for (const [name, text] of Object.entries(DOCUMENTS) as Array<[OperationName, string]>) {
      expect(operationName(text), name).toBe(NAMES[name]);
      // Every field, argument, variable and fragment, used and declared alike.
      expect(
        validate(schema, parse(text)).map((e) => e.message),
        name
      ).toEqual([]);
    }
    const client = createStorefrontClient(MOCK, { fetch: fakeFetch(json({})).fetch });
    expect(Object.keys(client).sort()).toEqual(Object.keys(DOCUMENTS).sort());
  });

  it('would refuse a document or variables Shopify refuses', () => {
    const swap = (text: string, from: string, to: string) => {
      expect(text).toContain(from);
      return text.replace(from, to);
    };
    expect(requestProblems(swap(DOCUMENTS.listProducts, '$first: Int!', '$first: String!'), { first: '3' })).not.toEqual([]);
    expect(requestProblems(swap(DOCUMENTS.getProduct, 'availableForSale', 'inStock'), { handle: 'x' })).not.toEqual([]);
    expect(requestProblems(swap(DOCUMENTS.getCart, '$linesAfter', '$linesBefore'), { cartId: CART_ID })).not.toEqual([]);
    expect(
      requestProblems(DOCUMENTS.addLines, { cartId: CART_ID, lines: [{ merchandiseId: 'gid://shopify/ProductVariant/1', quantity: 1.5 }] })
    ).not.toEqual([]);
    expect(requestProblems(DOCUMENTS.listProducts, { first: 3, country: 'Canada' })).not.toEqual([]);
    expect(requestProblems(DOCUMENTS.listProducts, { country: 'CA' })).not.toEqual([]);
    expect(requestProblems(DOCUMENTS.listProducts, { first: 3, country: 'CA', language: 'FR' })).toEqual([]);
  });

  it('notes, in every test, a request Shopify would refuse and a fixture answering another operation', async () => {
    const { fetch } = fakeFetch(reply('GetCart', cartGet));
    await fetch('https://candles.mock.shop/api', {
      method: 'POST',
      headers: {},
      body: JSON.stringify({ query: DOCUMENTS.listProducts, variables: { first: 'three' } })
    });
    const noted = problems.splice(0);
    expect(noted).toHaveLength(2);
    expect(noted[0]).toMatch(/^ListProducts: Variable "\$first"/);
    expect(noted[1]).toBe("ListProducts was answered with GetCart's fixture");
  });

  it('knows the markets Shopify knows', () => {
    const values = (type: string) =>
      (schema.getType(type) as import('graphql').GraphQLEnumType)
        .getValues()
        .map((v) => v.name)
        .sort();
    expect([...SHOPIFY_COUNTRIES].sort()).toEqual(values('CountryCode'));
    expect([...SHOPIFY_LANGUAGES].sort()).toEqual(values('LanguageCode'));
  });

  it('asks catalogue and cart requests in the market, and sends cart changes as mutations', () => {
    for (const [name, text] of Object.entries(DOCUMENTS) as Array<[OperationName, string]>) {
      expect(text.startsWith('mutation '), name).toBe(MUTATIONS.has(name));
      expect(text.includes('@inContext(country: $country, language: $language)'), name).toBe(name !== 'getCheckout');
    }
    expect([...MUTATIONS].sort()).toEqual(['addLines', 'applyDiscounts', 'createCart', 'removeLines', 'setBuyerIdentity', 'updateLines']);
  });
});

describe('what the shop components ask', () => {
  const ID = 'gid://shopify/Product/1';
  const options = [{ name: 'Size', value: 'S' }];

  it('asks for one exact combination, and tells a missing one from a missing product', async () => {
    const { c, sent } = client([
      reply('GetProductVariant', {
        data: { product: { id: ID, variantBySelectedOptions: { id: 'gid://shopify/ProductVariant/9', availableForSale: false } } }
      }),
      reply('GetProductVariant', { data: { product: { id: ID, variantBySelectedOptions: null } } }),
      reply('GetProductVariant', { data: { product: null } })
    ]);
    expect(await c.getProductVariant({ id: ID, selectedOptions: options })).toMatchObject({ availableForSale: false });
    expect(await c.getProductVariant({ id: ID, selectedOptions: options })).toBeNull();
    expect(await c.getProductVariant({ id: ID, selectedOptions: options })).toBe('no-product');
    expect(sent[0].body.variables).toMatchObject({ id: ID, selectedOptions: options });
  });

  it('gives what each ID names in the order asked, null where the store has none, and asks nothing for no IDs', async () => {
    const { c, calls } = client([reply('GetProductsById', { data: { nodes: [{ id: 'gid://shopify/Product/2' }, null, {}] } })]);
    const found = await c.getProductsById(['gid://shopify/Product/1', 'gid://shopify/Product/2', 'gid://shopify/Collection/3']);
    expect(found.map((p) => p?.id ?? null)).toEqual([null, 'gid://shopify/Product/2', null]);
    expect(await c.getCollectionsById([])).toEqual([]);
    expect(calls()).toBe(1);
    await expect(c.getProductsById(Array(251).fill(ID))).rejects.toThrow(RangeError);
  });

  it('reads a product’s first two variants for a Quick add', async () => {
    const bought = {
      id: ID,
      requiresSellingPlan: false,
      variants: {
        nodes: [{ id: 'gid://shopify/ProductVariant/1' }, { id: 'gid://shopify/ProductVariant/2' }],
        pageInfo: { hasNextPage: true, endCursor: 'x' }
      }
    };
    const { c } = client([
      reply('GetProductPurchase', { data: { product: bought } }),
      reply('GetProductPurchase', { data: { product: null } })
    ]);
    expect((await c.getProductPurchase({ id: ID }))?.variants.nodes).toHaveLength(2);
    expect(DOCUMENTS.getProductPurchase).toMatch(/variants\(first: 2\)/);
    expect(await c.getProductPurchase({ id: ID })).toBeNull();
  });
});

describe('requests and answers', () => {
  it('sends one POST of the document to the store’s own address, refusing to follow redirects', async () => {
    const { c, sent } = client([json(productsPage1)]);
    await c.listProducts({ first: 3 });
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('https://candles.mock.shop/api');
    expect(sent[0].init).toMatchObject({ method: 'POST', redirect: 'manual' });
    expect(sent[0].headers).toEqual({ 'Content-Type': 'application/json', Accept: 'application/json' });
    expect(sent[0].body).toEqual({ query: DOCUMENTS.listProducts, variables: { first: 3 } });
    const live = client([json(productsPage1)], LIVE);
    await live.c.listProducts();
    expect(live.sent[0].url).toBe('https://riverside-studio.myshopify.com/api/2026-10/graphql.json');
    expect(live.sent[0].body.variables).toEqual({ first: 20 });
  });

  it('pages through products by cursor, with sold-out, sale and image-less products as Shopify gives them', async () => {
    const { c, sent } = client([reply('ListProducts', productsPage1), reply('ListProducts', productsPage2)]);
    const query = { first: 3, sortKey: 'TITLE', reverse: true, query: 'candle' } as const;
    const first = await c.listProducts(query);
    expect(first.pageInfo).toEqual({ hasNextPage: true, endCursor: 'fixture-products-after-page-1' });
    expect(first.nodes.map((p) => p.handle)).toEqual([
      'deep-orange-soy-candle',
      'rust-red-campfire-candle',
      'scented-candle-in-earthy-brown-container'
    ]);
    expect(first.nodes.every((p) => p.availableForSale && p.featuredImage?.url.startsWith('https://'))).toBe(true);
    const sale = first.nodes[2];
    expect(isSalePrice(sale.priceRange.maxVariantPrice, sale.compareAtPriceRange.maxVariantPrice)).toBe(true);
    expect(isSalePrice(first.nodes[0].priceRange.minVariantPrice, first.nodes[0].compareAtPriceRange.maxVariantPrice)).toBe(false);
    // The next page is the same request from where the last ended.
    const second = await c.listProducts({ ...query, after: first.pageInfo.endCursor });
    expect(sent[0].body.variables).toEqual({ first: 3, sortKey: 'TITLE', reverse: true, query: 'candle' });
    expect(sent[1].body.variables).toEqual({
      first: 3,
      after: 'fixture-products-after-page-1',
      sortKey: 'TITLE',
      reverse: true,
      query: 'candle'
    });
    expect(second.pageInfo.hasNextPage).toBe(false);
    const byHandle = new Map(second.nodes.map((p) => [p.handle, p]));
    expect(byHandle.get('artisan-night-lamp')!.featuredImage).toBeNull();
    expect(byHandle.get('earth-clay-scented-candle')!.featuredImage).not.toBeNull();
    expect(byHandle.get('handcrafted-ceramic-table-lamp')!.availableForSale).toBe(false);
    expect(byHandle.get('artisan-night-lamp')!.availableForSale).toBe(true);
    await expect(c.listProducts({ first: 0 })).rejects.toThrow(RangeError);
    await expect(c.listProducts({ first: 251 })).rejects.toThrow(RangeError);
  });

  it('reads a product with several options, one variant sold out and one on sale', async () => {
    const { c, sent } = client([reply('GetProduct', multiVariant)]);
    const p = (await c.getProduct({ handle: 'deep-orange-soy-candle', selectedOptions: [{ name: 'Vessel Color', value: 'Sand' }] }))!;
    expect(p.featuredImage?.url).toMatch(/^https:\/\//);
    expect(p.images.nodes).toHaveLength(3);
    expect(sent[0].body.variables).toEqual({
      handle: 'deep-orange-soy-candle',
      selectedOptions: [{ name: 'Vessel Color', value: 'Sand' }]
    });
    expect(p.options.map((o) => [o.name, o.optionValues.map((v) => v.name)])).toEqual([
      ['Vessel Color', ['Sand', 'Charcoal']],
      ['Wax Finish', ['Matte', 'Satin', 'Glazed']]
    ]);
    expect(p.variants.nodes).toHaveLength(6);
    const byTitle = new Map(p.variants.nodes.map((v) => [v.title, v]));
    expect(byTitle.get('Charcoal / Glazed')!.availableForSale).toBe(false);
    expect(p.variants.nodes.filter((v) => v.availableForSale)).toHaveLength(5);
    const onSale = byTitle.get('Sand / Satin')!;
    expect(isSalePrice(onSale.price, onSale.compareAtPrice)).toBe(true);
    expect(formatMoney(onSale.price, 'en-US')).toBe('$25.00');
    expect(formatMoney(onSale.compareAtPrice!, 'en-US')).toBe('$30.00');
    expect(p.variants.nodes.filter((v) => isSalePrice(v.price, v.compareAtPrice)).map((v) => v.title)).toEqual(['Sand / Satin']);
    expect(formatMoney(byTitle.get('Charcoal / Matte')!.price, 'en-US')).toBe('$26.25');
    expect(p.selectedOrFirstAvailableVariant!.selectedOptions).toEqual([
      { name: 'Vessel Color', value: 'Sand' },
      { name: 'Wax Finish', value: 'Matte' }
    ]);
    expect(isShopifyGid(p.id, 'Product')).toBe(true);
    expect(p.variants.nodes.every((v) => isShopifyGid(v.id, 'ProductVariant'))).toBe(true);
  });

  it('reads a product with one variant and no image at all, and a product the store does not have', async () => {
    const { c, sent } = client([reply('GetProduct', singleVariant), reply('GetProduct', productNotFound)]);
    const p = (await c.getProduct({ id: 'gid://shopify/Product/7983595290646' }))!;
    expect(sent[0].body.variables).toEqual({ id: 'gid://shopify/Product/7983595290646' });
    expect(p.id).toBe('gid://shopify/Product/7983595290646');
    expect(p.variants.nodes.map((v) => v.title)).toEqual(['Default Title']);
    expect(p.options).toHaveLength(1);
    expect(p.featuredImage).toBeNull();
    expect(p.images.nodes).toEqual([]);
    expect(p.variants.nodes[0].image).toBeNull();
    expect(formatMoney(p.variants.nodes[0].price, 'en-CA')).toBe('$50.00');
    expect(await c.getProduct({ handle: 'no-such-product' })).toBeNull();
    expect(sent[1].body.variables).toEqual({ handle: 'no-such-product' });
    await expect(c.getProduct({} as never)).rejects.toThrow(TypeError);
    expect(sent).toHaveLength(2);
  });

  it('lists collections and reads one with its products and filters', async () => {
    const { c, sent } = client([
      reply('ListCollections', listCollections),
      reply('GetCollection', collection),
      reply('GetCollection', collection)
    ]);
    const list = await c.listCollections({ first: 3, sortKey: 'CREATED_AT' });
    expect(sent[0].body.variables).toEqual({ first: 3, sortKey: 'CREATED_AT' });
    expect(list.nodes.map((x) => x.handle)).toEqual(['earthen-glow-vessels', 'ritual-incense-stations', 'sculptural-stillness']);
    expect(list.pageInfo.hasNextPage).toBe(true);
    const col = (await c.getCollection({ handle: 'earthen-glow-vessels', first: 2, sortKey: 'PRICE' }))!;
    expect(sent[1].body.variables).toEqual({ handle: 'earthen-glow-vessels', first: 2, sortKey: 'PRICE' });
    expect(col.handle).toBe('earthen-glow-vessels');
    // The collection's own page asks for its description's HTML, which its template shows (#3555); its lists never do.
    expect(sent[1].body.query).toMatch(
      /collection\(handle: \$handle, id: \$id\) \{\s*\.\.\.CollectionSummaryFields\s*descriptionHtml\s*seo\b/
    );
    expect(sent[0].body.query).not.toContain('descriptionHtml');
    expect(col.descriptionHtml).toBe(`<p>${col.description}</p>`);
    expect(col.products.nodes).toHaveLength(2);
    expect(col.products.pageInfo.hasNextPage).toBe(true);
    expect(col.products.filters.map((f) => [f.label, f.type, f.values.map((v) => v.label)])).toEqual([
      ['Availability', 'LIST', ['In stock', 'Out of stock']],
      ['Price', 'PRICE_RANGE', ['Price']]
    ]);
    // A filter value's input is Shopify's own filter, sent back as it is.
    const inStock = JSON.parse(col.products.filters[0].values[0].input);
    await c.getCollection({ handle: 'earthen-glow-vessels', first: 2, filters: [inStock] });
    expect(sent[2].body.variables).toEqual({ handle: 'earthen-glow-vessels', first: 2, filters: [{ available: true }] });
  });

  it('searches and suggests', async () => {
    const { c, sent } = client([reply('Search', search), reply('PredictiveSearch', predictiveSearch)]);
    const found = await c.search({ query: 'candle', first: 2, productFilters: [{ price: { min: 10 } }] });
    expect(sent[0].body.variables).toEqual({ query: 'candle', first: 2, productFilters: [{ price: { min: 10 } }] });
    expect(found.totalCount).toBe(6);
    expect(found.nodes).toHaveLength(2);
    expect(found.nodes.every((p) => isShopifyGid(p.id, 'Product'))).toBe(true);
    const suggested = await c.predictiveSearch({ query: 'c', limit: 3 });
    expect(sent[1].body.variables).toEqual({ query: 'c', limit: 3 });
    expect([suggested.products.length, suggested.collections.length, suggested.queries.length]).toEqual([3, 3, 0]);
    expect(suggested.products.every((p) => isShopifyGid(p.id, 'Product') && p.handle.length > 0)).toBe(true);
    expect(suggested.collections.every((x) => isShopifyGid(x.id, 'Collection'))).toBe(true);
    await expect(c.predictiveSearch({ query: 'c', limit: 11 })).rejects.toThrow(RangeError);
  });

  it('reads the store’s countries and languages', async () => {
    const { c } = client([reply('GetLocalization', localization)]);
    const l = await c.getLocalization();
    expect(l.country.isoCode).toBe('US');
    expect(l.language.isoCode).toBe('EN');
    expect(l.availableCountries.map((x) => x.isoCode)).toEqual(['US']);
    expect(l.availableLanguages.map((x) => x.isoCode)).toEqual(['EN']);
  });

  it('asks in the connection’s market, or the one given, and never for the checkout address', async () => {
    const { c, sent } = client(
      [reply('ListProducts', productsPage1), reply('CreateCart', cartCreate), reply('GetCheckout', cartCheckoutUrl)],
      { ...LIVE, market: { country: 'CA', language: 'FR' } }
    );
    await c.listProducts({ first: 1 });
    await c.createCart({ buyerIdentity: { countryCode: 'CA' } });
    await c.getCheckout(CART_ID);
    expect(sent.map((s) => s.body.variables)).toEqual([
      { first: 1, country: 'CA', language: 'FR' },
      { input: { buyerIdentity: { countryCode: 'CA' } }, country: 'CA', language: 'FR' },
      { cartId: CART_ID }
    ]);
    const other = client([reply('GetLocalization', localization)], LIVE, { market: { country: 'GB', language: 'EN' } });
    await other.c.getLocalization();
    expect(other.sent[0].body.variables).toEqual({ country: 'GB', language: 'EN' });
    // A market Shopify would not take is refused before anything is sent.
    for (const market of [
      { country: 'Canada', language: 'EN' },
      { country: 'CA', language: 'french' },
      { country: 'CA' },
      { country: 'UK', language: 'EN' },
      { country: 'XX', language: 'EN' },
      { country: 'CA', language: 'EN_CA' }
    ]) {
      expect(() => createStorefrontClient(LIVE, { fetch: other.fetch, market: market as never }), JSON.stringify(market)).toThrow(
        TypeError
      );
    }
    expect(other.calls()).toBe(1);
  });
});

describe('carts', () => {
  it('creates a cart and changes it by its ID exactly as Shopify gave it, key and all', async () => {
    const LINE = 'gid://shopify/CartLine/251959';
    const { c, sent } = client([
      reply('CreateCart', cartCreate),
      reply('AddCartLines', cartLinesAdd),
      reply('UpdateCartLines', cartLinesUpdate),
      reply('SetCartBuyerIdentity', cartBuyerIdentity),
      reply('GetCart', cartGet),
      reply('RemoveCartLines', cartLinesRemove)
    ]);
    const created = await c.createCart({ lines: [{ merchandiseId: 'gid://shopify/ProductVariant/24460', quantity: 1 }] });
    expect(created.userErrors).toEqual([]);
    expect(created.warnings).toEqual([]);
    const id = created.cart!.id;
    expect(id).toBe(CART_ID);
    expect(created.cart!.cost.totalAmount).toEqual({ amount: '25.0', currencyCode: 'USD' });
    expect(created.cart!.lines.nodes.map((l) => l.id)).toEqual([LINE]);
    const added = await c.addLines(id, [{ merchandiseId: 'gid://shopify/ProductVariant/24460', quantity: 2 }]);
    expect([added.cart!.id, added.cart!.totalQuantity, added.cart!.lines.nodes.map((l) => [l.id, l.quantity])]).toEqual([
      CART_ID,
      3,
      [[LINE, 3]]
    ]);
    const updated = await c.updateLines(id, [{ id: LINE, quantity: 1 }]);
    expect([updated.cart!.totalQuantity, updated.cart!.lines.nodes.map((l) => l.quantity), updated.userErrors]).toEqual([1, [1], []]);
    const identified = await c.setBuyerIdentity(id, { countryCode: 'CA' });
    expect(identified.cart!.buyerIdentity.countryCode).toBe('CA');
    const read = (await c.getCart(id, { linesAfter: 'fixture-cart-lines-end' }))!;
    expect([read.id, read.buyerIdentity.countryCode, read.lines.pageInfo]).toEqual([
      CART_ID,
      'CA',
      { hasNextPage: false, endCursor: 'fixture-cart-lines-end' }
    ]);
    const removed = await c.removeLines(id, [LINE]);
    expect([removed.cart!.totalQuantity, removed.cart!.lines.nodes, removed.userErrors]).toEqual([0, [], []]);
    expect(sent.map((s) => s.body.variables)).toEqual([
      { input: { lines: [{ merchandiseId: 'gid://shopify/ProductVariant/24460', quantity: 1 }] } },
      { cartId: CART_ID, lines: [{ merchandiseId: 'gid://shopify/ProductVariant/24460', quantity: 2 }] },
      { cartId: CART_ID, lines: [{ id: LINE, quantity: 1 }] },
      { cartId: CART_ID, buyerIdentity: { countryCode: 'CA' } },
      { cartId: CART_ID, linesAfter: 'fixture-cart-lines-end' },
      { cartId: CART_ID, lineIds: [LINE] }
    ]);
  });

  it('refuses a quantity Shopify would not take, before sending anything', async () => {
    const { c, calls } = client([reply('AddCartLines', cartLinesAdd)]);
    const line = (quantity: number) => [{ merchandiseId: 'gid://shopify/ProductVariant/24460', quantity }];
    for (const q of [1.5, 0, -1, Number.NaN, 2_147_483_648])
      await expect(c.addLines(CART_ID, line(q)), String(q)).rejects.toThrow(RangeError);
    await expect(c.createCart({ lines: line(2.5) })).rejects.toThrow(RangeError);
    await expect(c.updateLines(CART_ID, [{ id: 'gid://shopify/CartLine/1', quantity: -1 }])).rejects.toThrow(RangeError);
    expect(calls()).toBe(0);
    // An update to 0 takes a line out, and the largest a GraphQL Int holds is still a quantity.
    const { c: d, sent } = client([reply('UpdateCartLines', cartLinesUpdate), reply('AddCartLines', cartLinesAdd)]);
    await d.updateLines(CART_ID, [{ id: 'gid://shopify/CartLine/251959', quantity: 0 }]);
    await d.addLines(CART_ID, line(2_147_483_647));
    expect(sent.map((x) => x.body.variables.lines)).toEqual([[{ id: 'gid://shopify/CartLine/251959', quantity: 0 }], line(2_147_483_647)]);
  });

  it('gives back what Shopify refused and warned of with the cart, rather than failing', async () => {
    const { c } = client([reply('AddCartLines', cartLinesAddUserErrors), reply('ApplyCartDiscountCodes', cartDiscountCodes)]);
    const refused = await c.addLines(CART_ID, [{ merchandiseId: 'gid://shopify/ProductVariant/1' }]);
    expect(refused.userErrors).toEqual([
      {
        code: 'INVALID_MERCHANDISE_LINE',
        field: ['lines', '0', 'merchandiseId'],
        message: 'The merchandise with id gid://shopify/ProductVariant/1 does not exist.'
      }
    ]);
    expect(refused.cart!.totalQuantity).toBe(0);
    const discounted = await c.applyDiscounts(CART_ID, ['NOPE']);
    expect(discounted.cart!.id).toBe(CART_ID);
    expect(discounted.cart!.discountCodes).toEqual([{ code: 'NOPE', applicable: false }]);
    expect(discounted.warnings).toEqual([{ code: 'DISCOUNT_NOT_FOUND', message: 'Enter a valid discount code', target: CART_ID }]);
  });

  it('reads a cart that is gone as null, and the checkout address only as https, with the store’s primary domain', async () => {
    const shop = { primaryDomain: { host: 'candles.hydrogen.mock.shop' } };
    const { c } = client([
      reply('GetCart', cartNotFound),
      reply('GetCheckout', cartCheckoutUrl),
      reply('GetCheckout', cartNotFound),
      reply('GetCheckout', { data: { cart: { checkoutUrl: 'http://candles.hydrogen.mock.shop/checkout' }, shop } }),
      reply('GetCheckout', { data: { cart: { checkoutUrl: 'javascript:alert(1)' }, shop } }),
      reply('GetCheckout', {
        data: { cart: { checkoutUrl: 'https://Shop.Example.com/cart/c/1' }, shop: { primaryDomain: { host: 'Shop.Example.com' } } }
      }),
      reply('GetCheckout', { data: { cart: { checkoutUrl: 'https://shop.example.com/cart/c/1' }, shop: null } })
    ]);
    expect(await c.getCart(CART_ID)).toBeNull();
    expect(await c.getCheckout(CART_ID)).toEqual({
      url: 'https://candles.hydrogen.mock.shop/checkout',
      primaryDomain: 'candles.hydrogen.mock.shop'
    });
    expect(await c.getCheckout(CART_ID)).toBeNull();
    expect((await failure(c.getCheckout(CART_ID))).kind).toBe('invalid-response');
    expect((await failure(c.getCheckout(CART_ID))).kind).toBe('invalid-response');
    // The host is compared in lower case, as a URL reads it.
    expect(await c.getCheckout(CART_ID)).toEqual({ url: 'https://shop.example.com/cart/c/1', primaryDomain: 'shop.example.com' });
    expect(await c.getCheckout(CART_ID)).toEqual({ url: 'https://shop.example.com/cart/c/1', primaryDomain: null });
  });

  it('takes an answer without the field Shopify answers in for an invalid one, never for a cart gone or a change made', async () => {
    const { c, sent } = client([
      reply('GetCart', { data: {} }),
      reply('CreateCart', { data: {} }),
      reply('AddCartLines', { data: { cartLinesAdd: null } }),
      reply('GetCheckout', { data: { shop: null } })
    ]);
    expect((await failure(c.getCart(CART_ID))).kind).toBe('invalid-response');
    expect((await failure(c.createCart({ lines: [{ merchandiseId: 'gid://shopify/ProductVariant/24460', quantity: 1 }] }))).kind).toBe(
      'invalid-response'
    );
    expect((await failure(c.addLines(CART_ID, [{ merchandiseId: 'gid://shopify/ProductVariant/24460', quantity: 1 }]))).kind).toBe(
      'invalid-response'
    );
    expect((await failure(c.getCheckout(CART_ID))).kind).toBe('invalid-response');
    // Each was asked once: none is sent again for it.
    expect(sent.map((s) => operationName(s.body.query))).toEqual(['GetCart', 'CreateCart', 'AddCartLines', 'GetCheckout']);
    // The checkout's question names the store's primary domain, so the address can be checked against it.
    expect(sent[3].body.query).toMatch(/shop\s*\{\s*primaryDomain\s*\{\s*host/);
  });
});

describe('failures', () => {
  it('classes each HTTP failure, and which can pass', async () => {
    const cases: Array<[number, string, boolean]> = [
      [429, 'throttled', true],
      [430, 'security-rejection', false],
      [401, 'unauthorized', false],
      [403, 'unauthorized', false],
      [402, 'shop-unavailable', false],
      [423, 'shop-unavailable', false],
      [404, 'not-found', false],
      [500, 'server', true],
      [502, 'server', true],
      [503, 'server', true],
      [400, 'http', false]
    ];
    for (const [status, kind, retryable] of cases) {
      const { c } = client([new Response('nope', { status })], MOCK, { retries: 0 });
      const e = await failure(c.listProducts());
      expect([e.kind, e.retryable, e.status, e.operation], String(status)).toEqual([kind, retryable, status, 'ListProducts']);
    }
  });

  it('knows a password-protected store’s locked storefront by its HTTP 400 answer, and any other 400 as a failure (#3551)', async () => {
    const LOCKED = { errors: [{ message: 'Online Store channel is locked.', extensions: { code: 'BAD_REQUEST' } }] };
    const locked = client([json(LOCKED, 400), json(LOCKED, 400)], LIVE);
    const e = await failure(locked.c.listProducts());
    expect([e.kind, e.retryable, e.status]).toEqual(['storefront-locked', false, 400]);
    expect(e.message).toMatch(/password-protected/);
    // Never tried again: the store stays locked until it launches.
    expect(locked.calls()).toBe(1);
    // Any other 400, an unreadable one, and Mock.shop's are the plain failure.
    for (const [answer, conn] of [
      [json({ errors: [{ message: 'Bad request', extensions: { code: 'BAD_REQUEST' } }] }, 400), LIVE],
      [new Response('nope', { status: 400 }), LIVE],
      [json({ errors: [{ message: 'Online Store channel is locked. Contact the store owner.' }] }, 400), LIVE],
      [json(LOCKED, 400), MOCK]
    ] as const) {
      const other = await failure(client([answer], conn, { retries: 0 }).c.listProducts());
      expect([other.kind, other.status]).toEqual(['http', 400]);
    }
    // Longer than the little read: the plain failure, whatever its words.
    const long = await failure(
      client([json({ errors: [{ message: 'Online Store channel is locked.' }], padding: 'x'.repeat(5000) }, 400)], LIVE, {
        retries: 0
      }).c.listProducts()
    );
    expect(long.kind).toBe('http');
    // A request with the public token is never turned away for the password page: a 400 then is the plain failure.
    const signed = client([json(LOCKED, 400)], { ...LIVE, publicToken: '0123456789abcdef0123456789abcdef' }, { retries: 0 });
    expect((await failure(signed.c.listProducts())).kind).toBe('http');
    // Known however finely Shopify's answer comes in.
    const bytes = new TextEncoder().encode(JSON.stringify(LOCKED));
    let at = 0;
    const fragmented = new Response(
      new ReadableStream({ pull: (c) => (at < bytes.length ? c.enqueue(bytes.slice(at, ++at)) : c.close()) }),
      { status: 400 }
    );
    expect((await failure(client([fragmented], LIVE, { retries: 0 }).c.listProducts())).kind).toBe('storefront-locked');
    // A body of empty chunks is read a bounded number of times, then let go.
    const empty = new Response(new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(0)) }), { status: 400 });
    expect((await failure(client([empty], LIVE, { retries: 0 }).c.listProducts())).kind).toBe('http');
  });

  it('never lets a 400’s stalled body hold its failure up to the attempt’s deadline', async () => {
    const stalled = () =>
      new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('{"errors":[')) }), { status: 400 });
    const started = Date.now();
    const e = await failure(client([stalled()], LIVE, { retries: 0, timeoutMs: 60_000 }).c.listProducts());
    expect([e.kind, e.status]).toEqual(['http', 400]);
    expect(Date.now() - started).toBeLessThan(5_000);
    // Cut short by the attempt's own deadline, or a cancel, it is the failure its status says at once, never a timeout.
    const shortStart = Date.now();
    const short = await failure(client([stalled()], LIVE, { retries: 0, timeoutMs: 30 }).c.listProducts());
    expect([short.kind, short.status]).toEqual(['http', 400]);
    expect(Date.now() - shortStart).toBeLessThan(500);
    const cancel = new AbortController();
    const canceled = client([stalled()], LIVE, { retries: 0, timeoutMs: 60_000 });
    const pending = failure(canceled.c.listProducts({ signal: cancel.signal }));
    await vi.waitFor(() => expect(canceled.calls()).toBe(1));
    const cancelStart = Date.now();
    cancel.abort();
    expect([(await pending).kind, (await pending).status]).toEqual(['http', 400]);
    expect(Date.now() - cancelStart).toBeLessThan(500);
  });

  it('classes GraphQL errors on HTTP 200', async () => {
    const run = async (body: unknown) => failure(client([json(body)], MOCK, { retries: 0 }).c.listProducts());
    const unknown = await run(undefinedField);
    expect([unknown.kind, unknown.retryable, unknown.status]).toEqual(['graphql', false, 200]);
    expect(unknown.graphqlErrors).toEqual([
      { message: "Field 'nameX' doesn't exist on type 'Shop'", code: 'undefinedField', path: ['query Broken', 'shop', 'nameX'] }
    ]);
    expect(unknown.message).toBe("Shopify ListProducts: Field 'nameX' doesn't exist on type 'Shop'");
    const invalid = await run(invalidVariable);
    expect([invalid.kind, invalid.message]).toEqual([
      'graphql',
      'Shopify ListProducts: Variable $first of type Int! was provided invalid value'
    ]);
    const busy = await run(throttled);
    expect([busy.kind, busy.retryable]).toEqual(['throttled', true]);
    expect((await run({ errors: [{ message: 'Access denied for metafields', extensions: { code: 'ACCESS_DENIED' } }] })).kind).toBe(
      'unauthorized'
    );
    expect((await run({ errors: [{ message: 'Internal error', extensions: { code: 'INTERNAL_SERVER_ERROR' } }] })).kind).toBe('server');
    // Partial data with errors is still a failure: nothing half-read is shown as whole.
    expect((await run({ data: { products: null }, errors: [{ message: 'x' }] })).kind).toBe('graphql');
  });

  it('classes an answer that is not a Storefront answer', async () => {
    for (const body of ['<html>', '[]', '{}', '{"data":null}', '"x"']) {
      const e = await failure(client([new Response(body, { status: 200 })]).c.listProducts());
      expect(e.kind, body).toBe('invalid-response');
    }
  });

  it('never follows a redirect', async () => {
    const redirect = client([new Response(null, { status: 302, headers: { location: 'https://evil.example/api' } })], MOCK, { retries: 0 });
    const e = await failure(redirect.c.listProducts());
    expect([e.kind, e.status]).toEqual(['network', 302]);
    expect(redirect.calls()).toBe(1);
    // A browser's manual redirect: an opaque answer with no status.
    const opaque = {
      type: 'opaqueredirect',
      status: 0,
      ok: false,
      headers: new Headers(),
      text: async () => '',
      clone() {
        return this;
      }
    } as unknown as Response;
    expect((await failure(client([opaque], MOCK, { retries: 0 }).c.listProducts())).kind).toBe('network');
  });

  it('classes a dropped connection, a timeout and a cancellation', async () => {
    expect((await failure(client([new TypeError('fetch failed')], MOCK, { retries: 0 }).c.listProducts())).kind).toBe('network');
    const hang = (signal: AbortSignal) =>
      new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    const slow = await failure(client([hang], MOCK, { retries: 0, timeoutMs: 15 }).c.listProducts());
    expect([slow.kind, slow.retryable]).toEqual(['timeout', true]);
    // A body that stops halfway times out too.
    const stalled = async (signal: AbortSignal) =>
      ({ ok: true, status: 200, type: 'basic', headers: new Headers(), text: () => hang(signal) }) as unknown as Response;
    expect((await failure(client([stalled], MOCK, { retries: 0, timeoutMs: 15 }).c.listProducts())).kind).toBe('timeout');
    const controller = new AbortController();
    const cancelled = client([hang], MOCK);
    const pending = failure(cancelled.c.listProducts({ signal: controller.signal }));
    controller.abort();
    const e = await pending;
    expect([e.kind, e.retryable]).toEqual(['aborted', false]);
    expect(cancelled.calls()).toBe(1);
    const before = client([json(productsPage1)]);
    expect((await failure(before.c.listProducts({ signal: AbortSignal.abort() }))).kind).toBe('aborted');
    expect(before.calls()).toBe(0);
  });

  it('times out a fetch or a body that ignores its signal', async () => {
    const late = async () => new Promise<Response>((resolve) => setTimeout(() => resolve(json(productsPage1)), 200));
    expect((await failure(client([late], MOCK, { retries: 0, timeoutMs: 15 }).c.listProducts())).kind).toBe('timeout');
    const never = async () => new Promise<Response>(() => {});
    expect((await failure(client([never], MOCK, { retries: 0, timeoutMs: 15 }).c.listProducts())).kind).toBe('timeout');
    const deaf = async () =>
      ({ ok: true, status: 200, type: 'basic', headers: new Headers(), text: () => new Promise<string>(() => {}) }) as unknown as Response;
    expect((await failure(client([deaf], MOCK, { retries: 0, timeoutMs: 15 }).c.listProducts())).kind).toBe('timeout');
    // An answer that comes after the attempt ended is let go unread.
    const cancel = vi.fn(async () => {});
    const after = async () =>
      new Promise<Response>((resolve) =>
        setTimeout(
          () =>
            resolve({
              ok: true,
              status: 200,
              type: 'basic',
              headers: new Headers(),
              body: { cancel },
              text: async () => '{}'
            } as unknown as Response),
          40
        )
      );
    expect((await failure(client([after], MOCK, { retries: 0, timeoutMs: 15 }).c.listProducts())).kind).toBe('timeout');
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    // A fetch that cancels the caller as it fails leaves no rejection unhandled (Vitest fails the run on one).
    const controller = new AbortController();
    const quitting = async () => {
      controller.abort();
      throw new TypeError('fetch failed');
    };
    expect((await failure(client([quitting], MOCK, { retries: 0 }).c.listProducts({ signal: controller.signal }))).kind).toBe('aborted');
  });

  it('classes a failure by its status alone, letting its body go unread', async () => {
    const cancel = vi.fn(async () => {});
    const refused =
      (status: number, headers: Record<string, string> = {}) =>
      async (signal: AbortSignal) =>
        ({
          ok: false,
          status,
          type: 'basic',
          headers: new Headers(headers),
          body: { cancel },
          text: () => hang(signal)
        }) as unknown as Response;
    const rejected = client([refused(430)], MOCK, { timeoutMs: 15 });
    expect((await failure(rejected.c.listProducts())).kind).toBe('security-rejection');
    expect(rejected.calls()).toBe(1);
    const busy = client([refused(429, { 'retry-after': '2' }), reply('ListProducts', productsPage1)], MOCK, { timeoutMs: 15 });
    expect((await busy.c.listProducts()).nodes).toHaveLength(3);
    expect(noWait.mock.calls.map((call) => (call as unknown[])[0])).toEqual([2000]);
    expect(cancel).toHaveBeenCalledTimes(2);
  });
});

describe('trying again', () => {
  it('tries a query again after a failure that can pass, a bounded number of times, waiting longer each time', async () => {
    const { c, calls } = client([new Response('', { status: 503 }), new TypeError('fetch failed'), json(productsPage1)]);
    expect((await c.listProducts()).nodes).toHaveLength(3);
    expect(calls()).toBe(3);
    expect(noWait.mock.calls.map((call) => (call as unknown[])[0])).toEqual([250, 500]);
    const always = client([new Response('', { status: 500 })]);
    expect((await failure(always.c.listProducts())).kind).toBe('server');
    expect(always.calls()).toBe(3);
    const capped = client([new Response('', { status: 500 })], MOCK, { retries: 10 });
    await failure(capped.c.listProducts());
    expect(capped.calls()).toBe(4);
    // A number that is not one (a setting read wrong) is the default, never endless.
    for (const retries of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const odd = client([new Response('', { status: 500 })], MOCK, { retries, timeoutMs: Number.NaN });
      await failure(odd.c.listProducts());
      expect(odd.calls(), String(retries)).toBe(3);
    }
  });

  it('waits as long as Retry-After asks, up to a limit', async () => {
    const { c } = client([
      new Response('', { status: 429, headers: { 'retry-after': '2' } }),
      new Response('', { status: 429, headers: { 'retry-after': '120' } }),
      json(productsPage1)
    ]);
    await c.listProducts();
    expect(noWait.mock.calls.map((call) => (call as unknown[])[0])).toEqual([2000, 5000]);
    noWait.mockClear();
    const at = client([
      new Response('', { status: 503, headers: { 'retry-after': new Date(Date.now() + 4000).toUTCString() } }),
      json(productsPage1)
    ]);
    await at.c.listProducts();
    const waited = (noWait.mock.calls[0] as unknown[])[0] as number;
    expect(waited).toBeGreaterThan(2000);
    expect(waited).toBeLessThanOrEqual(4000);
  });

  it('never tries a query again after a failure that cannot pass', async () => {
    for (const answer of [new Response('', { status: 430 }), new Response('', { status: 403 }), json(undefinedField)]) {
      const { c, calls } = client([answer]);
      await failure(c.listProducts());
      expect(calls()).toBe(1);
    }
  });

  it('sends a cart change once, whatever the failure', async () => {
    for (const answer of [new Response('', { status: 503 }), new TypeError('fetch failed'), json(throttled), hang] as Answer[]) {
      const { c, calls } = client([answer], MOCK, { timeoutMs: 15 });
      const e = await failure(c.addLines(CART_ID, [{ merchandiseId: 'gid://shopify/ProductVariant/1' }]));
      expect(e.retryable).toBe(true);
      expect(calls()).toBe(1);
    }
    // Every change, each method.
    const changes: Array<(c: StorefrontClient) => Promise<unknown>> = [
      (c) => c.createCart(),
      (c) => c.addLines(CART_ID, []),
      (c) => c.updateLines(CART_ID, []),
      (c) => c.removeLines(CART_ID, []),
      (c) => c.applyDiscounts(CART_ID, []),
      (c) => c.setBuyerIdentity(CART_ID, {})
    ];
    for (const change of changes) {
      const { c, calls } = client([new Response('', { status: 503 })]);
      await failure(change(c));
      expect(calls(), String(change)).toBe(1);
    }
    expect(noWait).not.toHaveBeenCalled();
  });

  it('stops waiting when cancelled', async () => {
    const controller = new AbortController();
    const wait = vi.fn(
      (_ms: number, signal?: AbortSignal) =>
        new Promise<void>((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason)))
    );
    const f = fakeFetch(new Response('', { status: 503 }));
    const c = createStorefrontClient(MOCK, { fetch: f.fetch, wait });
    const pending = failure(c.listProducts({ signal: controller.signal }));
    await vi.waitFor(() => expect(wait).toHaveBeenCalled());
    controller.abort();
    expect((await pending).kind).toBe('aborted');
    expect(f.calls()).toBe(1);
    // And the wait it does by default.
    const plain = fakeFetch(new Response('', { status: 503 }));
    const stop = new AbortController();
    const waiting = failure(createStorefrontClient(MOCK, { fetch: plain.fetch }).listProducts({ signal: stop.signal }));
    await vi.waitFor(() => expect(plain.calls()).toBe(1));
    stop.abort();
    expect((await waiting).kind).toBe('aborted');
    expect(plain.calls()).toBe(1);
  });
});

describe('signing in', () => {
  it('sends no token without one, the public token when the connection has it', async () => {
    const tokenless = client([json(productsPage1)], LIVE);
    await tokenless.c.listProducts();
    expect(Object.keys(tokenless.sent[0].headers).sort()).toEqual(['Accept', 'Content-Type']);
    const pub = client([json(productsPage1)], { ...LIVE, publicToken: PUBLIC_TOKEN });
    await pub.c.listProducts();
    expect(pub.sent[0].headers['X-Shopify-Storefront-Access-Token']).toBe(PUBLIC_TOKEN);
    expect(pub.sent[0].headers).not.toHaveProperty('Shopify-Storefront-Private-Token');
  });

  it('sends the private token and the buyer’s address from a server', async () => {
    const f = fakeFetch(json(productsPage1));
    const c = createServerStorefrontClient(
      { ...LIVE, publicToken: PUBLIC_TOKEN },
      { fetch: f.fetch, privateToken: PRIVATE_TOKEN, buyerIp: BUYER_IP }
    );
    await c.listProducts();
    expect(f.sent[0].headers).toEqual({
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Shopify-Storefront-Private-Token': PRIVATE_TOKEN,
      'Shopify-Storefront-Buyer-IP': BUYER_IP
    });
    const noIp = fakeFetch(json(productsPage1));
    await createServerStorefrontClient(LIVE, { fetch: noIp.fetch, privateToken: PRIVATE_TOKEN }).listProducts();
    expect(noIp.sent[0].headers).not.toHaveProperty('Shopify-Storefront-Buyer-IP');
    // A link-local address as Node reports a direct connection goes without its interface.
    const local = fakeFetch(json(productsPage1));
    await createServerStorefrontClient(LIVE, { fetch: local.fetch, privateToken: PRIVATE_TOKEN, buyerIp: 'fe80::1%en0' }).listProducts();
    expect(local.sent[0].headers['Shopify-Storefront-Buyer-IP']).toBe('fe80::1');
  });

  it('refuses a private token in a browser, for Mock.shop, or empty, before sending anything', () => {
    const f = fakeFetch(json(productsPage1));
    expect(() => createServerStorefrontClient(MOCK, { fetch: f.fetch, privateToken: PRIVATE_TOKEN })).toThrow(
      /Mock\.shop takes no private token/
    );
    expect(() => createServerStorefrontClient(LIVE, { fetch: f.fetch, privateToken: '' })).toThrow(/empty/);
    // Sent exactly as matched for redaction: nothing a header would trim or refuse.
    for (const privateToken of [` ${PRIVATE_TOKEN}`, `${PRIVATE_TOKEN}\t`, 'two words'])
      expect(() => createServerStorefrontClient(LIVE, { fetch: f.fetch, privateToken }), JSON.stringify(privateToken)).toThrow(
        /not one run/
      );
    for (const buyerIp of ['1.2.3.4\r\nX: y', ` ${BUYER_IP}`, 'localhost', 'dead', '203.0.113.7%en0', 'fe80::1%en0\r\n'])
      expect(
        () => createServerStorefrontClient(LIVE, { fetch: f.fetch, privateToken: PRIVATE_TOKEN, buyerIp }),
        JSON.stringify(buyerIp)
      ).toThrow(/not an IP address/);
    for (const buyerIp of ['2001:db8::7', '::ffff:203.0.113.77', '::1'])
      expect(() => createServerStorefrontClient(LIVE, { fetch: f.fetch, privateToken: PRIVATE_TOKEN, buyerIp }), buyerIp).not.toThrow();
    vi.stubGlobal('document', {});
    try {
      expect(() => createServerStorefrontClient(LIVE, { fetch: f.fetch, privateToken: PRIVATE_TOKEN })).toThrow(/never in a browser/);
      // The public client still works in a browser.
      expect(() => createStorefrontClient({ ...LIVE, publicToken: PUBLIC_TOKEN }, { fetch: f.fetch })).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(f.calls()).toBe(0);
  });

  it('tells a browser page or worker from a server', () => {
    const cases: Array<[Record<string, unknown>, boolean]> = [
      [{}, false],
      [{ document: {} }, true],
      [{ importScripts: () => {} }, true],
      // Deno 1 names its server global window: no browser.
      [{ window: {} }, false],
      [{ document: null }, false]
    ];
    for (const [globals, browser] of cases) {
      for (const [k, v] of Object.entries(globals)) vi.stubGlobal(k, v);
      expect(inBrowser(), JSON.stringify(Object.keys(globals))).toBe(browser);
      vi.unstubAllGlobals();
    }
  });

  it('refuses a connection it cannot use, before sending anything, with either client', () => {
    const f = fakeFetch(json(productsPage1));
    const bad = [
      { ...LIVE, shopDomain: 'evil.example' },
      { ...MOCK, shopDomain: 'other.mock.shop' },
      { ...LIVE, apiVersion: '2025-01' },
      { ...LIVE, mode: 'mock' },
      // A private token pasted where the public one goes, or kept beside it, never goes anywhere.
      { ...LIVE, publicToken: PRIVATE_TOKEN },
      { ...LIVE, privateToken: PRIVATE_TOKEN },
      { ...LIVE, note: 'anything else' }
    ];
    for (const conn of bad) {
      for (const make of [
        () => createStorefrontClient(conn as ShopifyConnection, { fetch: f.fetch }),
        () => createServerStorefrontClient(conn as ShopifyConnection, { fetch: f.fetch, privateToken: 'shpss_server' })
      ]) {
        let thrown: unknown = null;
        try {
          make();
        } catch (e) {
          thrown = e;
        }
        expect(thrown, JSON.stringify(conn)).toBeInstanceOf(TypeError);
        expect((thrown as Error).message).not.toContain(PRIVATE_TOKEN);
      }
    }
    expect(f.calls()).toBe(0);
  });

  it('never sends a private token in the public header, even through the transport itself', () => {
    const f = fakeFetch(json(productsPage1));
    expect(() => storefrontTransport(LIVE, { kind: 'public', token: PRIVATE_TOKEN }, { fetch: f.fetch })).toThrow(
      /private or Admin API token/
    );
    expect(() => storefrontTransport(LIVE, { kind: 'public', token: `shpat_${'0123456789abcdef'.repeat(2)}` }, { fetch: f.fetch })).toThrow(
      /private or Admin API token/
    );
    expect(() => storefrontTransport(LIVE, { kind: 'public', token: 'SHPSS_0123456789ABCDEF' }, { fetch: f.fetch })).toThrow(
      /private or Admin API token/
    );
    expect(() => storefrontTransport(LIVE, { kind: 'public', token: 'public' }, { fetch: f.fetch })).toThrow(/not one Shopify issues/);
    expect(() => storefrontTransport(LIVE, { kind: 'public', token: PUBLIC_TOKEN }, { fetch: f.fetch })).not.toThrow();
    expect(() => storefrontTransport(MOCK, { kind: 'public', token: 'public' }, { fetch: f.fetch })).not.toThrow();
    expect(f.calls()).toBe(0);
  });
});

describe('the private token stays private', () => {
  const server = (...answers: Answer[]) => {
    const f = fakeFetch(...answers);
    return { ...f, c: createServerStorefrontClient(LIVE, { fetch: f.fetch, privateToken: PRIVATE_TOKEN, buyerIp: BUYER_IP, retries: 0 }) };
  };
  const expectClean = (...things: unknown[]) => {
    for (const thing of things) {
      const shown = [String(thing), JSON.stringify(thing) ?? '', inspect(thing, { depth: 10, showHidden: true, getters: true })].join('\n');
      expect(shown).not.toContain(PRIVATE_TOKEN);
      expect(shown).not.toContain(BUYER_IP);
    }
  };

  it('never repeats it from Shopify’s answer in an error', async () => {
    const echoed = {
      errors: [
        {
          message: `Invalid token ${PRIVATE_TOKEN} for buyer ${BUYER_IP}`,
          path: ['products', PRIVATE_TOKEN],
          extensions: { code: 'ACCESS_DENIED', token: PRIVATE_TOKEN }
        }
      ]
    };
    const e = await failure(server(json(echoed)).c.listProducts());
    expect(e.message).toBe('Shopify ListProducts: access denied: Invalid token [redacted] for buyer [redacted]');
    expect(e.graphqlErrors).toEqual([
      { message: 'Invalid token [redacted] for buyer [redacted]', code: 'ACCESS_DENIED', path: ['products', '[redacted]'] }
    ]);
    expect(e.cause).toBeUndefined();
    expectClean(e, e.graphqlErrors, e.stack);
  });

  it('drops an error code that carries it', async () => {
    const TOKEN = 'shpss_SENTINEL_LETTERS_ONLY';
    const f = fakeFetch(
      json({
        errors: [
          { message: 'Refused', extensions: { code: TOKEN } },
          { message: 'Slow down', extensions: { code: `THROTTLED_${TOKEN}` } }
        ]
      })
    );
    const c = createServerStorefrontClient(LIVE, { fetch: f.fetch, privateToken: TOKEN, retries: 0 });
    const e = await failure(c.listProducts());
    expect(e.graphqlErrors.map((g) => g.code)).toEqual([null, null]);
    for (const shown of [JSON.stringify(e.graphqlErrors), inspect(e, { depth: 10, showHidden: true }), e.message])
      expect(shown).not.toContain(TOKEN);
  });

  it('keeps it out of every other failure, the client itself and the logs', async () => {
    const log = ['log', 'info', 'warn', 'error', 'debug'].map((m) => vi.spyOn(console, m as 'log'));
    const failures = [
      await failure(server(new Response(`bad token ${PRIVATE_TOKEN}`, { status: 401 })).c.listProducts()),
      await failure(server(new TypeError(`connect failed ${PRIVATE_TOKEN}`)).c.listProducts()),
      await failure(server(new Response(`<html>${PRIVATE_TOKEN}`, { status: 200 })).c.listProducts()),
      await failure(server(new Response('', { status: 500 })).c.addLines(CART_ID, []))
    ];
    expectClean(...failures);
    const { c } = server(json(productsPage1));
    expectClean(c);
    for (const spy of log) expect(spy).not.toHaveBeenCalled();
  });
});

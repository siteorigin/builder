/**
 * The Storefront client's contract (#3217), offline: every operation's document as checked against Shopify's 2026-10
 * schema, the variables each method sends, answers read from frozen Mock.shop fixtures (single- and multi-variant
 * products, sold out, on sale, without images, pages of results, carts, refusals and warnings, GraphQL errors), how
 * each failure is classed and when a request is tried again, cancellation, the three ways of signing in, and a private
 * token kept out of every error, log and inspection.
 */
import { inspect } from 'node:util';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStorefrontClient, type StorefrontClient } from '@shared/shopify/client';
import { createServerStorefrontClient } from '@shared/shopify/client.server';
import type { ShopifyConnection } from '@shared/shopify/connection';
import { isShopifyGid } from '@shared/shopify/gid';
import { formatMoney, isSalePrice } from '@shared/shopify/money';
import { DOCUMENTS, MUTATIONS, operationName, type OperationName } from '@shared/shopify/operations';
import { StorefrontError } from '@shared/shopify/transport';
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

const LIVE: ShopifyConnection = { connectionId: 'store', provider: 'shopify', mode: 'live', shopDomain: 'riverside-studio.myshopify.com', apiVersion: '2026-10' };
const MOCK: ShopifyConnection = { connectionId: 'demo', provider: 'shopify', mode: 'mock', shopDomain: 'candles.mock.shop', apiVersion: '2026-10' };
const PUBLIC_TOKEN = '0123456789abcdef0123456789abcdef';
const PRIVATE_TOKEN = 'shpss_SENTINEL_PRIVATE_TOKEN_9f3a';
const BUYER_IP = '203.0.113.77';
const CART_ID = 'gid://shopify/Cart/c1-fixture0001?key=fixturekey0001';

interface Sent {
  url: string;
  init: RequestInit;
  headers: Record<string, string>;
  body: { query: string; variables: Record<string, unknown> };
}

type Answer = Response | ((signal: AbortSignal) => Promise<Response>) | Error;

/** A fetch that answers from a queue (the last answer repeats), and keeps what it was sent. */
function fakeFetch(...answers: Answer[]) {
  const sent: Sent[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
    const headers = Object.fromEntries(Object.entries(init.headers as Record<string, string>));
    sent.push({ url: String(url), init, headers, body: JSON.parse(String(init.body)) });
    const answer = answers.length > 1 ? answers.shift()! : answers[0];
    if (answer instanceof Error) throw answer;
    return typeof answer === 'function' ? answer(init.signal!) : answer.clone();
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, sent, calls: () => fetch.mock.calls.length };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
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
});

describe('operation documents', () => {
  /**
   * Each document as it was checked against Shopify's official 2026-10 Storefront schema
   * (https://shopify.dev/storefront-graphql-direct-proxy/2026-10, introspected and validated with graphql-js) and sent
   * to Mock.shop on 2026-12-02. A document that changes must be checked against the schema again before its hash here
   * is updated.
   */
  const VALIDATED: Record<OperationName, string> = {
    listProducts: '0a3514c3e756376a',
    getProduct: '586fe57c9ee12db7',
    listCollections: 'f5513ddd2b096950',
    getCollection: '6575d22e1e04af98',
    search: '36c991589ff92df7',
    predictiveSearch: 'e927e7bc8b75fa95',
    getLocalization: '2b937afa83d75f7b',
    getCart: 'e0d69de5cc649b94',
    getCheckoutUrl: 'ca4418c4bb19c5a6',
    createCart: '18b41665de817cde',
    addLines: 'a1cb88a8602fa9de',
    updateLines: '80bbbd5321a90a51',
    removeLines: '37bcc69f011bea6d',
    applyDiscounts: '546599c5be409f12',
    setBuyerIdentity: 'd6e7332305ea9a42'
  };
  const NAMES: Record<OperationName, string> = {
    listProducts: 'ListProducts',
    getProduct: 'GetProduct',
    listCollections: 'ListCollections',
    getCollection: 'GetCollection',
    search: 'Search',
    predictiveSearch: 'PredictiveSearch',
    getLocalization: 'GetLocalization',
    getCart: 'GetCart',
    getCheckoutUrl: 'GetCheckoutUrl',
    createCart: 'CreateCart',
    addLines: 'AddCartLines',
    updateLines: 'UpdateCartLines',
    removeLines: 'RemoveCartLines',
    applyDiscounts: 'ApplyCartDiscountCodes',
    setBuyerIdentity: 'SetCartBuyerIdentity'
  };

  it('covers every client method, each document as validated', () => {
    const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
    expect(Object.keys(DOCUMENTS).sort()).toEqual(Object.keys(VALIDATED).sort());
    for (const [name, text] of Object.entries(DOCUMENTS) as Array<[OperationName, string]>) {
      expect(operationName(text), name).toBe(NAMES[name]);
      expect(hash(text), `${name} changed: check it against the 2026-10 schema, then update its hash`).toBe(VALIDATED[name]);
    }
    const client = createStorefrontClient(MOCK, { fetch: fakeFetch(json({})).fetch });
    expect(Object.keys(client).sort()).toEqual(Object.keys(DOCUMENTS).sort());
  });

  it('declares exactly the variables it uses, and defines exactly the fragments it spreads', () => {
    for (const [name, text] of Object.entries(DOCUMENTS)) {
      const header = /^(?:query|mutation)\s+\w+(?:\(([^)]*)\))?/.exec(text)!;
      const declared = new Set([...(header[1] ?? '').matchAll(/\$(\w+):/g)].map((m) => m[1]));
      const used = new Set([...text.slice(header[0].length).matchAll(/\$(\w+)/g)].map((m) => m[1]));
      expect([...used].sort(), name).toEqual([...declared].sort());
      const defined = [...text.matchAll(/^fragment (\w+) on \w+/gm)].map((m) => m[1]);
      const spread = new Set([...text.matchAll(/\.\.\.(?!\s*on\b)(\w+)/g)].map((m) => m[1]));
      expect(defined.length, `${name} defines a fragment twice`).toBe(new Set(defined).size);
      expect([...spread].sort(), name).toEqual([...defined].sort());
    }
  });

  it('asks catalogue and cart requests in the market, and sends cart changes as mutations', () => {
    for (const [name, text] of Object.entries(DOCUMENTS) as Array<[OperationName, string]>) {
      expect(text.startsWith('mutation '), name).toBe(MUTATIONS.has(name));
      expect(text.includes('@inContext(country: $country, language: $language)'), name).toBe(name !== 'getCheckoutUrl');
    }
    expect([...MUTATIONS].sort()).toEqual(['addLines', 'applyDiscounts', 'createCart', 'removeLines', 'setBuyerIdentity', 'updateLines']);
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
    const { c, sent } = client([json(productsPage1), json(productsPage2)]);
    const first = await c.listProducts({ first: 3, sortKey: 'TITLE', reverse: true, query: 'candle' });
    expect(first.pageInfo).toEqual({ hasNextPage: true, endCursor: 'fixture-products-after-page-1' });
    expect(first.nodes.map((p) => p.handle)).toEqual(['deep-orange-soy-candle', 'rust-red-campfire-candle', 'scented-candle-in-earthy-brown-container']);
    const sale = first.nodes[2];
    expect(isSalePrice(sale.priceRange.maxVariantPrice, sale.compareAtPriceRange.maxVariantPrice)).toBe(true);
    expect(isSalePrice(first.nodes[0].priceRange.minVariantPrice, first.nodes[0].compareAtPriceRange.maxVariantPrice)).toBe(false);
    const second = await c.listProducts({ first: 3, after: first.pageInfo.endCursor });
    expect(sent[1].body.variables).toEqual({ first: 3, after: 'fixture-products-after-page-1' });
    expect(sent[0].body.variables).toEqual({ first: 3, sortKey: 'TITLE', reverse: true, query: 'candle' });
    expect(second.pageInfo.hasNextPage).toBe(false);
    expect(second.nodes.find((p) => p.handle === 'artisan-night-lamp')!.featuredImage).toBeNull();
    expect(second.nodes.find((p) => p.handle === 'handcrafted-ceramic-table-lamp')!.availableForSale).toBe(false);
    await expect(c.listProducts({ first: 0 })).rejects.toThrow(RangeError);
    await expect(c.listProducts({ first: 251 })).rejects.toThrow(RangeError);
  });

  it('reads a product with several options, one variant sold out and one on sale', async () => {
    const { c, sent } = client([json(multiVariant)]);
    const p = (await c.getProduct({ handle: 'deep-orange-soy-candle', selectedOptions: [{ name: 'Vessel Color', value: 'Sand' }] }))!;
    expect(sent[0].body.variables).toEqual({ handle: 'deep-orange-soy-candle', selectedOptions: [{ name: 'Vessel Color', value: 'Sand' }] });
    expect(p.options.map((o) => [o.name, o.optionValues.map((v) => v.name)])).toEqual([
      ['Vessel Color', ['Sand', 'Charcoal']],
      ['Wax Finish', ['Matte', 'Satin', 'Glazed']]
    ]);
    expect(p.variants.nodes).toHaveLength(6);
    const byTitle = new Map(p.variants.nodes.map((v) => [v.title, v]));
    expect(byTitle.get('Charcoal / Glazed')!.availableForSale).toBe(false);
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
    const { c, sent } = client([json(singleVariant), json(productNotFound)]);
    const p = (await c.getProduct({ id: 'gid://shopify/Product/152' }))!;
    expect(sent[0].body.variables).toEqual({ id: 'gid://shopify/Product/152' });
    expect(p.variants.nodes.map((v) => v.title)).toEqual(['Default Title']);
    expect(p.options).toHaveLength(1);
    expect(p.featuredImage).toBeNull();
    expect(p.images.nodes).toEqual([]);
    expect(p.variants.nodes[0].image).toBeNull();
    expect(formatMoney(p.variants.nodes[0].price, 'en-CA')).toBe('$50.00');
    expect(await c.getProduct({ handle: 'no-such-product' })).toBeNull();
    await expect(c.getProduct({} as never)).rejects.toThrow(TypeError);
    expect(sent).toHaveLength(2);
  });

  it('lists collections and reads one with its products and filters', async () => {
    const { c, sent } = client([json(listCollections), json(collection)]);
    const list = await c.listCollections({ first: 3 });
    expect(list.nodes.map((x) => x.handle)).toEqual(['earthen-glow-vessels', 'ritual-incense-stations', 'sculptural-stillness']);
    expect(list.pageInfo.hasNextPage).toBe(true);
    const filters = [{ available: true }];
    const col = (await c.getCollection({ handle: 'earthen-glow-vessels', first: 2, sortKey: 'PRICE', filters }))!;
    expect(sent[1].body.variables).toEqual({ handle: 'earthen-glow-vessels', first: 2, sortKey: 'PRICE', filters });
    expect(col.products.nodes).toHaveLength(2);
    expect(col.products.pageInfo.hasNextPage).toBe(true);
    expect(Array.isArray(col.products.filters)).toBe(true);
  });

  it('searches and suggests', async () => {
    const { c, sent } = client([json(search), json(predictiveSearch)]);
    const found = await c.search({ query: 'candle', first: 2, productFilters: [{ price: { min: 10 } }] });
    expect(sent[0].body.variables).toEqual({ query: 'candle', first: 2, productFilters: [{ price: { min: 10 } }] });
    expect(found.totalCount).toBe(6);
    expect(found.nodes).toHaveLength(2);
    const suggested = await c.predictiveSearch({ query: 'c', limit: 3 });
    expect(sent[1].body.variables).toEqual({ query: 'c', limit: 3 });
    expect([suggested.products.length, suggested.collections.length, suggested.queries.length]).toEqual([3, 3, 0]);
    await expect(c.predictiveSearch({ query: 'c', limit: 11 })).rejects.toThrow(RangeError);
  });

  it('reads the store’s countries and languages', async () => {
    const { c } = client([json(localization)]);
    const l = await c.getLocalization();
    expect(l.country.isoCode).toBe('US');
    expect(l.language.isoCode).toBe('EN');
  });

  it('asks in the connection’s market, or the one given, and never for the checkout address', async () => {
    const { c, sent } = client([json(productsPage1), json(cartCreate), json(cartCheckoutUrl)], { ...LIVE, market: { country: 'CA', language: 'FR' } });
    await c.listProducts({ first: 1 });
    await c.createCart({ buyerIdentity: { countryCode: 'CA' } });
    await c.getCheckoutUrl(CART_ID);
    expect(sent.map((s) => s.body.variables)).toEqual([
      { first: 1, country: 'CA', language: 'FR' },
      { input: { buyerIdentity: { countryCode: 'CA' } }, country: 'CA', language: 'FR' },
      { cartId: CART_ID }
    ]);
    const other = client([json(localization)], LIVE, { market: { country: 'GB', language: 'EN' } });
    await other.c.getLocalization();
    expect(other.sent[0].body.variables).toEqual({ country: 'GB', language: 'EN' });
  });
});

describe('carts', () => {
  it('creates a cart and changes it by its ID exactly as Shopify gave it, key and all', async () => {
    const { c, sent } = client([json(cartCreate), json(cartLinesAdd), json(cartLinesUpdate), json(cartLinesRemove), json(cartBuyerIdentity), json(cartGet)]);
    const created = await c.createCart({ lines: [{ merchandiseId: 'gid://shopify/ProductVariant/24460', quantity: 1 }] });
    expect(created.userErrors).toEqual([]);
    expect(created.warnings).toEqual([]);
    const id = created.cart!.id;
    expect(id).toBe(CART_ID);
    expect(created.cart!.cost.totalAmount).toEqual({ amount: '25.0', currencyCode: 'USD' });
    const line = created.cart!.lines.nodes[0].id;
    await c.addLines(id, [{ merchandiseId: 'gid://shopify/ProductVariant/24460', quantity: 2 }]);
    await c.updateLines(id, [{ id: line, quantity: 1 }]);
    await c.removeLines(id, [line]);
    await c.setBuyerIdentity(id, { countryCode: 'CA' });
    const read = (await c.getCart(id, { linesAfter: 'fixture-cart-lines-end' }))!;
    expect(sent.map((s) => s.body.variables)).toEqual([
      { input: { lines: [{ merchandiseId: 'gid://shopify/ProductVariant/24460', quantity: 1 }] } },
      { cartId: CART_ID, lines: [{ merchandiseId: 'gid://shopify/ProductVariant/24460', quantity: 2 }] },
      { cartId: CART_ID, lines: [{ id: line, quantity: 1 }] },
      { cartId: CART_ID, lineIds: [line] },
      { cartId: CART_ID, buyerIdentity: { countryCode: 'CA' } },
      { cartId: CART_ID, linesAfter: 'fixture-cart-lines-end' }
    ]);
    expect(sent.map((s) => s.body.query)).toEqual([DOCUMENTS.createCart, DOCUMENTS.addLines, DOCUMENTS.updateLines, DOCUMENTS.removeLines, DOCUMENTS.setBuyerIdentity, DOCUMENTS.getCart]);
    expect(read.buyerIdentity.countryCode).toBe('CA');
  });

  it('gives back what Shopify refused and warned of with the cart, rather than failing', async () => {
    const { c } = client([json(cartLinesAddUserErrors), json(cartDiscountCodes)]);
    const refused = await c.addLines(CART_ID, [{ merchandiseId: 'gid://shopify/ProductVariant/1' }]);
    expect(refused.userErrors).toEqual([{ code: 'INVALID_MERCHANDISE_LINE', field: ['lines', '0', 'merchandiseId'], message: 'The merchandise with id gid://shopify/ProductVariant/1 does not exist.' }]);
    expect(refused.cart!.totalQuantity).toBe(0);
    const discounted = await c.applyDiscounts(CART_ID, ['NOPE']);
    expect(discounted.cart!.discountCodes).toEqual([{ code: 'NOPE', applicable: false }]);
    expect(discounted.warnings).toEqual([{ code: 'DISCOUNT_NOT_FOUND', message: 'Enter a valid discount code', target: CART_ID }]);
  });

  it('reads a cart that is gone as null, and the checkout address only as https', async () => {
    const { c } = client([json(cartNotFound), json(cartCheckoutUrl), json(cartNotFound), json({ data: { cart: { checkoutUrl: 'http://candles.hydrogen.mock.shop/checkout' } } }), json({ data: { cart: { checkoutUrl: 'javascript:alert(1)' } } })]);
    expect(await c.getCart(CART_ID)).toBeNull();
    expect(await c.getCheckoutUrl(CART_ID)).toBe('https://candles.hydrogen.mock.shop/checkout');
    expect(await c.getCheckoutUrl(CART_ID)).toBeNull();
    expect((await failure(c.getCheckoutUrl(CART_ID))).kind).toBe('invalid-response');
    expect((await failure(c.getCheckoutUrl(CART_ID))).kind).toBe('invalid-response');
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

  it('classes GraphQL errors on HTTP 200', async () => {
    const run = async (body: unknown) => failure(client([json(body)], MOCK, { retries: 0 }).c.listProducts());
    const unknown = await run(undefinedField);
    expect([unknown.kind, unknown.retryable, unknown.status]).toEqual(['graphql', false, 200]);
    expect(unknown.graphqlErrors).toEqual([{ message: "Field 'nameX' doesn't exist on type 'Shop'", code: 'undefinedField', path: ['query Broken', 'shop', 'nameX'] }]);
    expect(unknown.message).toBe("Shopify ListProducts: Field 'nameX' doesn't exist on type 'Shop'");
    expect((await run(invalidVariable)).kind).toBe('graphql');
    const busy = await run(throttled);
    expect([busy.kind, busy.retryable]).toEqual(['throttled', true]);
    expect((await run({ errors: [{ message: 'Access denied for metafields', extensions: { code: 'ACCESS_DENIED' } }] })).kind).toBe('unauthorized');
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
    const opaque = { type: 'opaqueredirect', status: 0, ok: false, headers: new Headers(), text: async () => '', clone() { return this; } } as unknown as Response;
    expect((await failure(client([opaque], MOCK, { retries: 0 }).c.listProducts())).kind).toBe('network');
  });

  it('classes a dropped connection, a timeout and a cancellation', async () => {
    expect((await failure(client([new TypeError('fetch failed')], MOCK, { retries: 0 }).c.listProducts())).kind).toBe('network');
    const hang = (signal: AbortSignal) => new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    const slow = await failure(client([hang], MOCK, { retries: 0, timeoutMs: 15 }).c.listProducts());
    expect([slow.kind, slow.retryable]).toEqual(['timeout', true]);
    // A body that stops halfway times out too.
    const stalled = async (signal: AbortSignal) => ({ ok: true, status: 200, type: 'basic', headers: new Headers(), text: () => hang(signal) }) as unknown as Response;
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
  });

  it('waits as long as Retry-After asks, up to a limit', async () => {
    const { c } = client([new Response('', { status: 429, headers: { 'retry-after': '2' } }), new Response('', { status: 429, headers: { 'retry-after': '120' } }), json(productsPage1)]);
    await c.listProducts();
    expect(noWait.mock.calls.map((call) => (call as unknown[])[0])).toEqual([2000, 5000]);
  });

  it('never tries a query again after a failure that cannot pass', async () => {
    for (const answer of [new Response('', { status: 430 }), new Response('', { status: 403 }), json(undefinedField)]) {
      const { c, calls } = client([answer]);
      await failure(c.listProducts());
      expect(calls()).toBe(1);
    }
  });

  it('sends a cart change once, whatever the failure', async () => {
    const hang = (signal: AbortSignal) => new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    for (const answer of [new Response('', { status: 503 }), new TypeError('fetch failed'), json(throttled), hang] as Answer[]) {
      const { c, calls } = client([answer], MOCK, { timeoutMs: 15 });
      const e = await failure(c.addLines(CART_ID, [{ merchandiseId: 'gid://shopify/ProductVariant/1' }]));
      expect(e.retryable).toBe(true);
      expect(calls()).toBe(1);
    }
    expect(noWait).not.toHaveBeenCalled();
  });

  it('stops waiting when cancelled', async () => {
    const controller = new AbortController();
    const wait = vi.fn((_ms: number, signal?: AbortSignal) => new Promise<void>((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason))));
    const f = fakeFetch(new Response('', { status: 503 }));
    const c = createStorefrontClient(MOCK, { fetch: f.fetch, wait });
    const pending = failure(c.listProducts({ signal: controller.signal }));
    await vi.waitFor(() => expect(wait).toHaveBeenCalled());
    controller.abort();
    expect((await pending).kind).toBe('aborted');
    expect(f.calls()).toBe(1);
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
    const c = createServerStorefrontClient({ ...LIVE, publicToken: PUBLIC_TOKEN }, { fetch: f.fetch, privateToken: PRIVATE_TOKEN, buyerIp: BUYER_IP });
    await c.listProducts();
    expect(f.sent[0].headers).toEqual({ 'Content-Type': 'application/json', Accept: 'application/json', 'Shopify-Storefront-Private-Token': PRIVATE_TOKEN, 'Shopify-Storefront-Buyer-IP': BUYER_IP });
    const noIp = fakeFetch(json(productsPage1));
    await createServerStorefrontClient(LIVE, { fetch: noIp.fetch, privateToken: PRIVATE_TOKEN }).listProducts();
    expect(noIp.sent[0].headers).not.toHaveProperty('Shopify-Storefront-Buyer-IP');
  });

  it('refuses a private token in a browser, for Mock.shop, or empty, before sending anything', () => {
    const f = fakeFetch(json(productsPage1));
    expect(() => createServerStorefrontClient(MOCK, { fetch: f.fetch, privateToken: PRIVATE_TOKEN })).toThrow(/Mock\.shop takes no private token/);
    expect(() => createServerStorefrontClient(LIVE, { fetch: f.fetch, privateToken: '' })).toThrow(/empty/);
    expect(() => createServerStorefrontClient(LIVE, { fetch: f.fetch, privateToken: PRIVATE_TOKEN, buyerIp: '1.2.3.4\r\nX: y' })).toThrow(/one line/);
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

  it('refuses a connection it cannot use, before sending anything', () => {
    const f = fakeFetch(json(productsPage1));
    for (const bad of [{ ...LIVE, shopDomain: 'evil.example' }, { ...MOCK, shopDomain: 'other.mock.shop' }, { ...LIVE, apiVersion: '2025-01' }, { ...LIVE, mode: 'mock' }]) {
      expect(() => createStorefrontClient(bad as ShopifyConnection, { fetch: f.fetch }), JSON.stringify(bad)).toThrow(TypeError);
    }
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
    const echoed = { errors: [{ message: `Invalid token ${PRIVATE_TOKEN} for buyer ${BUYER_IP}`, path: ['products', PRIVATE_TOKEN], extensions: { code: 'ACCESS_DENIED', token: PRIVATE_TOKEN } }] };
    const e = await failure(server(json(echoed)).c.listProducts());
    expect(e.message).toBe('Shopify ListProducts: access denied: Invalid token [redacted] for buyer [redacted]');
    expect(e.graphqlErrors).toEqual([{ message: 'Invalid token [redacted] for buyer [redacted]', code: 'ACCESS_DENIED', path: ['products', '[redacted]'] }]);
    expect(e.cause).toBeUndefined();
    expectClean(e, e.graphqlErrors, e.stack);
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

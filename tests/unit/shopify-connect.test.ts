/**
 * Testing a Shopify store from Site settings (#3218), offline: what a test reads (the first products and collections,
 * the store's name and currency) and how each answer Shopify can give comes to one of the connection's states, with
 * what to do about it. Every request is checked against Shopify's 2026-10 schema, the editor's own identity query
 * included. A private token is sent only with the test's own server read, and never comes back in what a test says.
 */
import { describe, expect, it, vi } from 'vitest';
import { draftShopifyConnection, SAMPLE_SIZE, SHOP_IDENTITY_QUERY, testShopifyConnection } from '../../src/main/shopify-connect';
import {
  catalogueCheck,
  CHECKOUT_LOCKED_NOTICE,
  failureCheck,
  isConnectedState,
  isShopifyOp,
  REMEDIES,
  shopifyAdminUrl,
  shopifyDeliveryStop,
  type ShopifyCheck
} from '@shared/shopify-setup';
import type { ShopifyConnection } from '@shared/shopify/connection';
import { hang, json, requestProblems, shopifyFetch, type ShopifySent } from './shopify-fake';
import productsPage1 from './fixtures/shopify/list-products.page-1.json';
import listCollections from './fixtures/shopify/list-collections.json';

const LIVE: ShopifyConnection = {
  connectionId: 'shop-a1',
  provider: 'shopify',
  mode: 'live',
  shopDomain: 'harbour-lane.myshopify.com',
  apiVersion: '2026-10',
  publicToken: '0123456789abcdef0123456789abcdef'
};
const TOKENLESS: ShopifyConnection = {
  connectionId: 'shop-a2',
  provider: 'shopify',
  mode: 'live',
  shopDomain: 'harbour-lane.myshopify.com',
  apiVersion: '2026-10'
};
const CANDLES: ShopifyConnection = {
  connectionId: 'shop-d1',
  provider: 'shopify',
  mode: 'mock',
  shopDomain: 'candles.mock.shop',
  apiVersion: '2026-10'
};
const PRIVATE_TOKEN = 'shpss_SENTINEL_PRIVATE_TOKEN_3218';
const EMPTY = { data: { products: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } };
const NO_COLLECTIONS = { data: { collections: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } };
const IDENTITY = { data: { shop: { name: '  Harbour   Lane  ' }, localization: { country: { currency: { isoCode: 'NZD' } } } } };
/** What a store whose online store still has its password page answers a request without a token, with HTTP 400. */
const LOCKED = { errors: [{ message: 'Online Store channel is locked.', extensions: { code: 'BAD_REQUEST' } }] };
const noWait = async () => {};

/** A store that answers its catalogue and its identity. */
const store = (over: Record<string, unknown> = {}) =>
  shopifyFetch({ ListProducts: productsPage1, ListCollections: listCollections, ShopIdentity: IDENTITY, ...over });

/** The check a test found, after it says it found one. */
async function found(p: ReturnType<typeof testShopifyConnection>): Promise<ShopifyCheck> {
  const r = await p;
  if (!r.ok) throw new Error(`The test did not find a state: ${r.message}`);
  return r.check;
}

describe('the identity query', () => {
  it('is one Shopify takes, with and without a market', () => {
    expect(requestProblems(SHOP_IDENTITY_QUERY, {})).toEqual([]);
    expect(requestProblems(SHOP_IDENTITY_QUERY, { country: 'NZ', language: 'EN' })).toEqual([]);
  });
});

describe('a test of a store', () => {
  it('reads a demo store with no credentials at all: the Candles demo store’s first products and collections', async () => {
    const f = store({
      ShopIdentity: { data: { shop: { name: 'Mock.shop' }, localization: { country: { currency: { isoCode: 'USD' } } } } }
    });
    const check = await found(testShopifyConnection(CANDLES, { fetch: f.fetch, wait: noWait }));
    expect(f.problems).toEqual([]);
    expect(check.state).toBe('connected-demo');
    expect(check.remedies).toEqual([]);
    expect(check.shop!.products.map((p) => p.handle)).toEqual([
      'deep-orange-soy-candle',
      'rust-red-campfire-candle',
      'scented-candle-in-earthy-brown-container'
    ]);
    expect(check.shop!.products[0].price).toEqual({ amount: '25.0', currencyCode: 'USD' });
    expect(check.shop!.collections[0]).toEqual({
      id: 'gid://shopify/Collection/616',
      handle: 'earthen-glow-vessels',
      title: 'Earthen Glow Vessels'
    });
    expect(check.shop!.moreProducts).toBe(true);
    expect(check.shop!.currency).toBe('USD');
    // No token of any kind was sent to the demo store.
    for (const s of f.sent) {
      expect(s.url).toBe('https://candles.mock.shop/api');
      expect(Object.keys(s.headers).filter((h) => /token/i.test(h))).toEqual([]);
    }
    expect(f.sent.find((s) => s.op === 'ListProducts')!.variables.first).toBe(SAMPLE_SIZE);
  });

  it('reads a live store with its public token, and takes its name and currency from Shopify', async () => {
    const f = store();
    const check = await found(testShopifyConnection(LIVE, { fetch: f.fetch, wait: noWait }));
    expect(f.problems).toEqual([]);
    expect(check).toMatchObject({ state: 'connected-live', message: 'Connected to Harbour Lane.', remedies: [] });
    expect(check.shop!.name).toBe('Harbour Lane');
    expect(check.shop!.currency).toBe('NZD');
    // Every read carries the token; only the one question of whether the store is password-protected goes without it.
    const unsigned = f.sent.filter((s) => s.headers['X-Shopify-Storefront-Access-Token'] === undefined);
    expect(unsigned.map((s) => s.op)).toEqual(['ShopIdentity']);
    for (const s of f.sent.filter((s) => !unsigned.includes(s)))
      expect(s.headers['X-Shopify-Storefront-Access-Token']).toBe(LIVE.publicToken);
    expect(Object.keys(unsigned[0].headers).filter((h) => /token/i.test(h))).toEqual([]);
    // A store open to requests without a token has nothing to say of its checkout.
    expect(check.checkoutNotice).toBeUndefined();
    expect(Date.parse(check.checkedAt)).not.toBeNaN();
  });

  it('keeps a working store working when its name and currency can’t be read', async () => {
    const f = store({
      ShopIdentity: json({ errors: [{ message: 'Access denied for shop field.', extensions: { code: 'ACCESS_DENIED' } }] })
    });
    const check = await found(testShopifyConnection(LIVE, { fetch: f.fetch, wait: noWait }));
    expect(check.state).toBe('connected-live');
    // The address stands in for the name, the products' prices for the currency.
    expect(check.shop!.name).toBe('harbour-lane.myshopify.com');
    expect(check.shop!.currency).toBe('USD');
  });

  it('says a store with nothing on its storefront is empty, not broken', async () => {
    const f = store({ ListProducts: EMPTY, ListCollections: NO_COLLECTIONS });
    const check = await found(testShopifyConnection(LIVE, { fetch: f.fetch, wait: noWait }));
    expect(check.state).toBe('empty-catalog');
    expect(check.remedies).toEqual(['headless-channel', 'market']);
    expect(check.shop!.products).toEqual([]);
  });

  it('says a refused public token is bad credentials, and what to check', async () => {
    const f = store({ ListProducts: json({ errors: 'Unauthorized' }, 401), ListCollections: json({ errors: 'Unauthorized' }, 401) });
    const check = await found(testShopifyConnection(LIVE, { fetch: f.fetch, wait: noWait }));
    expect(check).toMatchObject({
      state: 'invalid-credentials',
      message: 'Shopify refused the token.',
      remedies: ['token', 'headless-channel']
    });
    expect(check.shop).toBeUndefined();
  });

  it('says a store that needs a token, tested without one, needs its public token', async () => {
    const f = store({ ListProducts: json({ errors: 'Unauthorized' }, 401), ListCollections: json({ errors: 'Unauthorized' }, 401) });
    const check = await found(testShopifyConnection(TOKENLESS, { fetch: f.fetch, wait: noWait }));
    expect(check).toMatchObject({ state: 'invalid-credentials', remedies: ['token', 'headless-channel'] });
    expect(check.message).toMatch(/needs its public token/);
  });

  it('says a password-protected store tested without a token needs its public token, not to try again (#3551)', async () => {
    const f = store({ ListProducts: json(LOCKED, 400), ListCollections: json(LOCKED, 400) });
    const check = await found(testShopifyConnection(TOKENLESS, { fetch: f.fetch, wait: noWait }));
    expect(check).toMatchObject({
      state: 'invalid-credentials',
      message: 'The store is password-protected: its storefront needs its public token.',
      remedies: ['token', 'headless-channel']
    });
    // Asked once each: a locked storefront stays locked.
    expect(f.ops().filter((o) => o === 'ListProducts')).toHaveLength(1);
  });

  it('passes a password-protected store read with its token, and says its checkout opens the password page (#3551)', async () => {
    const tokenless = (s: ShopifySent) => s.headers['X-Shopify-Storefront-Access-Token'] === undefined;
    const f = store({ ShopIdentity: (s: ShopifySent) => (tokenless(s) ? json(LOCKED, 400) : json(IDENTITY)) });
    const check = await found(testShopifyConnection(LIVE, { fetch: f.fetch, wait: noWait }));
    expect(check).toMatchObject({
      state: 'connected-live',
      message: 'Connected to Harbour Lane.',
      remedies: [],
      checkoutNotice: CHECKOUT_LOCKED_NOTICE
    });
    expect(check.checkoutNotice).toMatch(/password page is on.*Check out opens that page/);
    // Asked once without the token, never again.
    expect(f.sent.filter(tokenless)).toHaveLength(1);

    // An empty storefront is said with the note too.
    const empty = store({
      ListProducts: EMPTY,
      ListCollections: NO_COLLECTIONS,
      ShopIdentity: (s: ShopifySent) => (tokenless(s) ? json(LOCKED, 400) : json(IDENTITY))
    });
    expect(await found(testShopifyConnection(LIVE, { fetch: empty.fetch, wait: noWait }))).toMatchObject({
      state: 'empty-catalog',
      checkoutNotice: CHECKOUT_LOCKED_NOTICE
    });
  });

  it('says nothing of checkout when the tokenless question is refused, fails another way, or never answers', async () => {
    const tokenless = (s: ShopifySent) => s.headers['X-Shopify-Storefront-Access-Token'] === undefined;
    for (const other of [
      json({ errors: 'Unauthorized' }, 401),
      json({ errors: [{ message: 'Bad request', extensions: { code: 'BAD_REQUEST' } }] }, 400),
      json({}, 503)
    ]) {
      const f = store({ ShopIdentity: (s: ShopifySent) => (tokenless(s) ? other.clone() : json(IDENTITY)) });
      const check = await found(testShopifyConnection(LIVE, { fetch: f.fetch, wait: noWait }));
      expect(check.state, String(other.status)).toBe('connected-live');
      expect(check.checkoutNotice, String(other.status)).toBeUndefined();
    }
    // A tokenless question that never answers holds a passing test up a short while at most, whatever the test's own deadline.
    const slow = store({
      ShopIdentity: (s: ShopifySent, signal: AbortSignal | undefined) => (tokenless(s) ? hang(s, signal) : json(IDENTITY))
    });
    const started = Date.now();
    const check = await found(testShopifyConnection(LIVE, { fetch: slow.fetch, wait: noWait }));
    expect(Date.now() - started).toBeLessThan(3_500);
    expect(check.state).toBe('connected-live');
    expect(check.checkoutNotice).toBeUndefined();
  });

  it('never asks a store tested without a token, or a demo store, the tokenless question again', async () => {
    const f = store();
    await found(testShopifyConnection(TOKENLESS, { fetch: f.fetch, wait: noWait }));
    expect(f.ops().filter((o) => o === 'ShopIdentity')).toHaveLength(1);
    // The store read with its token is asked it, once: what the other cases leave out is the probe, not the name.
    const live = store();
    await found(testShopifyConnection(LIVE, { fetch: live.fetch, wait: noWait }));
    expect(live.ops().filter((o) => o === 'ShopIdentity')).toHaveLength(2);
    const demo = store({ ShopIdentity: { data: { shop: { name: 'Mock.shop' }, localization: null } } });
    await found(testShopifyConnection(CANDLES, { fetch: demo.fetch, wait: noWait }));
    expect(demo.ops().filter((o) => o === 'ShopIdentity')).toHaveLength(1);
  });

  it('says there is no store at an address Shopify has none for', async () => {
    const f = store({ ListProducts: json({}, 404), ListCollections: json({}, 404) });
    const check = await found(testShopifyConnection(LIVE, { fetch: f.fetch, wait: noWait }));
    expect(check).toMatchObject({ state: 'invalid-credentials', remedies: ['domain'] });
  });

  it('says a frozen or locked store is degraded, and to check its status', async () => {
    const f = store({ ListProducts: json({}, 402), ListCollections: json({}, 402) });
    expect(await found(testShopifyConnection(LIVE, { fetch: f.fetch, wait: noWait }))).toMatchObject({
      state: 'degraded',
      remedies: ['store-status']
    });
  });

  it('says Shopify failing for now is degraded, and to try again, after trying once more itself', async () => {
    const f = store({ ListProducts: json({}, 503), ListCollections: listCollections });
    const check = await found(testShopifyConnection(LIVE, { fetch: f.fetch, wait: noWait }));
    expect(check).toMatchObject({ state: 'degraded', remedies: ['retry'] });
    expect(f.ops().filter((o) => o === 'ListProducts')).toHaveLength(2);
  });

  it('says no answer at all is being offline', async () => {
    const f = store({ ListProducts: new TypeError('fetch failed'), ListCollections: new TypeError('fetch failed') });
    expect(await found(testShopifyConnection(LIVE, { fetch: f.fetch, wait: noWait }))).toMatchObject({
      state: 'offline',
      remedies: ['network']
    });
    const slow = store({ ListProducts: hang, ListCollections: hang });
    expect(await found(testShopifyConnection(LIVE, { fetch: slow.fetch, wait: noWait, timeoutMs: 20 }))).toMatchObject({
      state: 'offline'
    });
  });

  it('is stopped by its signal, and says so rather than a state', async () => {
    const f = store({ ListProducts: hang, ListCollections: hang });
    const abort = new AbortController();
    const running = testShopifyConnection(LIVE, { fetch: f.fetch, wait: noWait, signal: abort.signal });
    await vi.waitFor(() => expect(f.sent.length).toBeGreaterThan(0));
    abort.abort();
    expect(await running).toEqual({ ok: false, message: 'The test was stopped.', canceled: true });
  });

  it('is stopped while it is asking the store’s name, with the catalogue already read', async () => {
    const f = store({ ShopIdentity: hang });
    const abort = new AbortController();
    const running = testShopifyConnection(LIVE, { fetch: f.fetch, wait: noWait, signal: abort.signal });
    await vi.waitFor(() => expect(f.sent.some((s) => s.op === 'ShopIdentity')).toBe(true));
    abort.abort();
    expect(await running).toEqual({ ok: false, message: 'The test was stopped.', canceled: true });
  });

  it('tests a private token with a server read of its own, and never says it back', async () => {
    const f = store();
    const check = await found(testShopifyConnection(LIVE, { fetch: f.fetch, wait: noWait, privateToken: PRIVATE_TOKEN }));
    expect(check.state).toBe('connected-live');
    const signed = f.sent.filter((s) => s.headers['Shopify-Storefront-Private-Token'] === PRIVATE_TOKEN);
    expect(signed.map((s) => s.op)).toEqual(['ListProducts']);
    expect(signed[0].variables.first).toBe(1);
    // Only the server read carries it; and nothing the test says holds it.
    expect(f.sent.filter((s) => s.headers['Shopify-Storefront-Private-Token'] !== undefined)).toHaveLength(1);
    expect(JSON.stringify(check)).not.toContain(PRIVATE_TOKEN);

    const refused = store({
      ListProducts: (s: { headers: Record<string, string> }) =>
        s.headers['Shopify-Storefront-Private-Token'] ? json({ errors: 'Unauthorized' }, 401) : json(productsPage1)
    });
    const bad = await found(testShopifyConnection(LIVE, { fetch: refused.fetch, wait: noWait, privateToken: PRIVATE_TOKEN }));
    expect(bad).toMatchObject({ state: 'invalid-credentials', remedies: ['private-token', 'headless-channel'] });
    expect(JSON.stringify(bad)).not.toContain(PRIVATE_TOKEN);
  });

  it('refuses a private token for a demo store, and a connection that can’t be used, before asking Shopify anything', async () => {
    const f = store();
    expect(await testShopifyConnection(CANDLES, { fetch: f.fetch, privateToken: PRIVATE_TOKEN })).toEqual({
      ok: false,
      message: 'A demo store takes no private token.'
    });
    const broken = await testShopifyConnection({ ...LIVE, shopDomain: 'evil.example' }, { fetch: f.fetch });
    expect(broken.ok).toBe(false);
    expect(f.sent).toEqual([]);
  });
});

describe('the states', () => {
  it('come from every failure a request can have, a canceled one aside', () => {
    expect(failureCheck('aborted', 'live')).toBeNull();
    for (const kind of ['throttled', 'security-rejection', 'server', 'http', 'graphql', 'invalid-response', 'unknown'] as const)
      expect(failureCheck(kind, 'live')?.state, kind).toBe('degraded');
    // A password-protected store's storefront needs its public token: never a retry (#3551).
    expect(failureCheck('storefront-locked', 'live')).toMatchObject({
      state: 'invalid-credentials',
      remedies: ['token', 'headless-channel']
    });
    for (const kind of ['timeout', 'network'] as const) expect(failureCheck(kind, 'mock')?.state).toBe('offline');
    // A demo store takes no credentials, so none of its refusals is the author's credentials.
    expect(failureCheck('unauthorized', 'mock')?.state).toBe('degraded');
    expect(failureCheck('not-found', 'mock')?.state).toBe('degraded');
  });

  it('have a remedy that says what to do for each, and only a catalogue read is connected', () => {
    for (const text of Object.values(REMEDIES)) expect(text.length).toBeGreaterThan(20);
    const shop = {
      name: 'Candles',
      currency: 'USD',
      products: [],
      collections: [{ id: 'gid://shopify/Collection/1', handle: 'a', title: 'A' }],
      moreProducts: false,
      moreCollections: false
    };
    expect(catalogueCheck('mock', shop).state).toBe('connected-demo');
    expect(catalogueCheck('mock', { ...shop, collections: [] })).toMatchObject({ state: 'empty-catalog', remedies: ['retry'] });
    expect((['connected-demo', 'connected-live'] as const).every(isConnectedState)).toBe(true);
    expect(
      (['disconnected', 'validating', 'degraded', 'invalid-credentials', 'empty-catalog', 'offline'] as const).some(isConnectedState)
    ).toBe(false);
  });
});

describe('a draft from the editor', () => {
  const ids = (...made: string[]) => {
    const left = [...made];
    return () => left.shift() ?? 'shop-spare';
  };
  const SAVED: ShopifyConnection = { ...LIVE, market: { country: 'NZ', language: 'EN' } } as ShopifyConnection;

  it('keeps the connection ID, the saved public token and the market for the same store, and replaces a token pasted', () => {
    expect(
      draftShopifyConnection(SAVED, { mode: 'live', shopDomain: ' Harbour-Lane.myshopify.com ', publicToken: '' }, ids('shop-new1'))
    ).toEqual({ connection: SAVED });
    expect(
      draftShopifyConnection(
        SAVED,
        { mode: 'live', shopDomain: 'harbour-lane.myshopify.com', publicToken: 'ffffffffffffffffffffffffffffffff' },
        ids('shop-new1')
      )
    ).toEqual({ connection: { ...SAVED, publicToken: 'ffffffffffffffffffffffffffffffff' } });
  });

  it('gives another store, or the same address in another mode, a new connection ID and no token of the old one’s', () => {
    const other = draftShopifyConnection(SAVED, { mode: 'live', shopDomain: 'riverside.myshopify.com' }, ids('shop-new1'));
    expect(other).toEqual({
      connection: {
        connectionId: 'shop-new1',
        provider: 'shopify',
        mode: 'live',
        shopDomain: 'riverside.myshopify.com',
        apiVersion: '2026-10',
        market: SAVED.market
      }
    });
    expect(draftShopifyConnection(CANDLES, { mode: 'mock', shopDomain: 'coffee.mock.shop' }, ids('shop-new2'))).toMatchObject({
      connection: { connectionId: 'shop-new2', shopDomain: 'coffee.mock.shop' }
    });
    expect(draftShopifyConnection(CANDLES, { mode: 'mock', shopDomain: 'candles.mock.shop' }, ids('shop-new3'))).toMatchObject({
      connection: { connectionId: CANDLES.connectionId }
    });
    // Without a saved store, a new one; with the default ID maker, a different one each time.
    expect(draftShopifyConnection(undefined, { mode: 'mock', shopDomain: 'candles.mock.shop' }, ids('shop-new4'))).toMatchObject({
      connection: { connectionId: 'shop-new4' }
    });
    const a = draftShopifyConnection(undefined, { mode: 'mock', shopDomain: 'candles.mock.shop' });
    const b = draftShopifyConnection(undefined, { mode: 'mock', shopDomain: 'candles.mock.shop' });
    expect('connection' in a && 'connection' in b && a.connection.connectionId !== b.connection.connectionId).toBe(true);
  });

  it('never keeps a saved ID a connection can’t have, so a store edited by hand can be connected again', () => {
    const broken = { ...SAVED, connectionId: 'Not An ID' } as ShopifyConnection;
    expect(draftShopifyConnection(broken, { mode: 'live', shopDomain: 'harbour-lane.myshopify.com' }, ids('shop-new5'))).toMatchObject({
      connection: { connectionId: 'shop-new5', publicToken: LIVE.publicToken }
    });
  });

  it('sends the author to the tokens where Shopify admin shows them', () => {
    const path = 'Shopify admin > Sales channels > Headless > your storefront > Storefront API > Manage > Credentials';
    expect(REMEDIES.token).toContain(`public access token from ${path}`);
    expect(REMEDIES['private-token']).toContain(`private access token from ${path}`);
    expect(draftShopifyConnection(SAVED, { mode: 'live', shopDomain: 'harbour-lane.myshopify.com', publicToken: 'short' })).toEqual({
      message: expect.stringContaining(path)
    });
  });

  it('refuses what is not a store: a token for a demo, a private token, a bad address or mode', () => {
    for (const [draft, message] of [
      [{ mode: 'mock', shopDomain: 'candles.mock.shop', publicToken: 'ffffffffffffffffffffffffffffffff' }, /takes no token/],
      [{ mode: 'mock', shopDomain: 'evil.mock.shop' }, /one of the demo stores/],
      [{ mode: 'live', shopDomain: 'candles.mock.shop' }, /permanent address/],
      [{ mode: 'live', shopDomain: 'harbour-lane.example' }, /permanent address/],
      [{ mode: 'live', shopDomain: 'harbour-lane.myshopify.com', publicToken: PRIVATE_TOKEN }, /private or Admin API token/],
      [{ mode: 'live', shopDomain: 'harbour-lane.myshopify.com', publicToken: 'short' }, /not a Storefront API public access token/],
      [{ mode: 'admin' }, /Choose a demo store/],
      [null, /Choose a demo store/]
    ] as const)
      expect(draftShopifyConnection(SAVED, draft), JSON.stringify(draft)).toEqual({ message: expect.stringMatching(message) });
  });
});

describe('around the connection', () => {
  it('links a live store’s admin, and no demo store’s', () => {
    expect(shopifyAdminUrl(LIVE)).toBe('https://admin.shopify.com/store/harbour-lane');
    expect(shopifyAdminUrl(CANDLES)).toBeNull();
    expect(shopifyAdminUrl(undefined)).toBeNull();
  });

  it('knows the editor’s own Shopify edits from every other', () => {
    expect(['shopify.connect', 'shopify.disconnect', 'shopify.remapBinding'].every((type) => isShopifyOp({ type } as never))).toBe(true);
    expect(isShopifyOp({ type: 'site.update' })).toBe(false);
  });

  it('stops a demo store’s website from going out until a demo of that very connection is allowed', () => {
    expect(shopifyDeliveryStop(undefined, null)).toBeNull();
    expect(shopifyDeliveryStop(LIVE, null)).toBeNull();
    expect(shopifyDeliveryStop(CANDLES, null)).toMatch(/Mock\.shop demo store/);
    expect(shopifyDeliveryStop(CANDLES, 'shop-d1')).toBeNull();
    // Allowed for another connection (the demo before a switch) is not allowed for this one.
    expect(shopifyDeliveryStop(CANDLES, 'shop-d0')).toMatch(/Allow publishing a demo website/);
  });
});

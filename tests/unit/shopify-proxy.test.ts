/**
 * The website's Shopify endpoints (#3218), offline: /api/shopify/products, /product and /cart as
 * shared/shopify/proxy.server.ts answers them, against a fake Storefront API whose every request is checked against
 * Shopify's 2026-10 schema. What a visitor can ask is fixed and checked; the store is the site's alone, and answered
 * only while the server's SHOPIFY_STORE_DOMAIN names it; the private token signs a live store's requests in and is
 * never in an answer; a cart's ID and its lines' IDs (which hold its key) stay in an HttpOnly cookie and on the server,
 * out of every answer and every word of Shopify's passed on; a change Shopify refuses keeps the visitor's cart; a demo
 * store's cart has no checkout, and a live store's only an https one. And what a browser keeps of one store's is never read for another
 * (shared/shopify/storage.ts).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { shopifyProxy, type ShopifyProxyEvent } from '@shared/shopify/proxy.server';
import { forgetOtherStores, SHOPIFY_STORAGE_PREFIX, shopifyStorageKey } from '@shared/shopify/storage';
import type { ShopifyConnection } from '@shared/shopify/connection';
import { json, shopifyFetch, type ShopifySent } from './shopify-fake';
import productsPage1 from './fixtures/shopify/list-products.page-1.json';
import singleVariant from './fixtures/shopify/product.single-variant.json';
import productNotFound from './fixtures/shopify/product.not-found.json';
import cartGet from './fixtures/shopify/cart.get.json';
import cartCreate from './fixtures/shopify/cart.create.json';
import cartLinesAdd from './fixtures/shopify/cart.lines-add.json';
import cartLinesUpdate from './fixtures/shopify/cart.lines-update.json';
import cartLinesRemove from './fixtures/shopify/cart.lines-remove.json';
import cartNotFound from './fixtures/shopify/cart.not-found.json';
import cartLinesAddUserErrors from './fixtures/shopify/cart.lines-add.user-errors.json';

const LIVE: ShopifyConnection = {
  connectionId: 'shop-live1',
  provider: 'shopify',
  mode: 'live',
  shopDomain: 'harbour-lane.myshopify.com',
  apiVersion: '2026-10',
  publicToken: '0123456789abcdef0123456789abcdef'
};
const DEMO: ShopifyConnection = {
  connectionId: 'shop-demo1',
  provider: 'shopify',
  mode: 'mock',
  shopDomain: 'candles.mock.shop',
  apiVersion: '2026-10'
};
const PRIVATE_TOKEN = 'shpss_SENTINEL_PRIVATE_TOKEN_proxy';
const CART_ID = 'gid://shopify/Cart/c1-fixture0001?key=fixturekey0001';
const VARIANT = 'gid://shopify/ProductVariant/24460';
const SITE = 'https://harbour-lane.example';

afterEach(() => vi.unstubAllGlobals());

/** The fake Storefront API, as the handlers' fetch. */
function storefront(answers: Parameters<typeof shopifyFetch>[0]) {
  const f = shopifyFetch(answers);
  vi.stubGlobal('fetch', f.fetch);
  return f;
}

const get = (path: string, init: RequestInit = {}): ShopifyProxyEvent => {
  const url = new URL(path, SITE);
  return { request: new Request(url, init), url, getClientAddress: () => '203.0.113.9' };
};
const post = (body: unknown, headers: Record<string, string> = {}): ShopifyProxyEvent => {
  const url = new URL('/api/shopify/cart', SITE);
  return {
    request: new Request(url, {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'content-type': 'application/json', origin: SITE, ...headers }
    }),
    url,
    getClientAddress: () => '203.0.113.9'
  };
};
const withCart = (cookie = CART_ID) => ({ cookie: `other=1; so_shopify_cart_shop_live1=${encodeURIComponent(cookie)}` });
const body = async (r: Response) => JSON.parse(await r.text());
/** An answer's text, checked for any cart or line ID (each holds the cart's key), then read. */
const keyless = async (r: Response) => {
  const text = await r.text();
  expect(text).not.toContain('fixturekey0001');
  expect(text).not.toMatch(/gid:\/\/shopify\/(Cart|CartLine)\//);
  return JSON.parse(text);
};
/** A fixture changed by `edit`. */
const altered = <T>(fixture: T, edit: (copy: T) => void): T => {
  const copy = structuredClone(fixture);
  edit(copy);
  return copy;
};

describe('the products and product endpoints', () => {
  it('answer a page of the store’s products, signing in with the public token without a private one', async () => {
    const f = storefront({ ListProducts: productsPage1 });
    const r = await shopifyProxy(LIVE, { domain: 'harbour-lane.myshopify.com' }).products(get('/api/shopify/products?first=3&after=abc'));
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect((await body(r)).nodes.map((p: { handle: string }) => p.handle)).toEqual([
      'deep-orange-soy-candle',
      'rust-red-campfire-candle',
      'scented-candle-in-earthy-brown-container'
    ]);
    expect(f.problems).toEqual([]);
    expect(f.sent[0].variables).toMatchObject({ first: 3, after: 'abc' });
    expect(f.sent[0].headers['X-Shopify-Storefront-Access-Token']).toBe(LIVE.publicToken);
  });

  it('sign a live store’s requests in with the server’s private token, for the visitor’s address, and never answer with it', async () => {
    const f = storefront({ ListProducts: productsPage1 });
    const r = await shopifyProxy(LIVE, { domain: 'harbour-lane.myshopify.com', privateToken: PRIVATE_TOKEN }).products(
      get('/api/shopify/products')
    );
    expect(f.sent[0].headers['Shopify-Storefront-Private-Token']).toBe(PRIVATE_TOKEN);
    expect(f.sent[0].headers['Shopify-Storefront-Buyer-IP']).toBe('203.0.113.9');
    expect(f.sent[0].variables.first).toBe(20);
    expect(await r.text()).not.toContain(PRIVATE_TOKEN);
  });

  it('answer only while the server names the site’s store', async () => {
    const f = storefront({ ListProducts: productsPage1 });
    for (const domain of [undefined, '', 'candles.mock.shop', 'other.myshopify.com']) {
      const r = await shopifyProxy(LIVE, { domain, privateToken: PRIVATE_TOKEN }).products(get('/api/shopify/products'));
      expect(r.status, String(domain)).toBe(503);
    }
    expect((await shopifyProxy(LIVE, { domain: ' Harbour-Lane.myshopify.com ' }).products(get('/api/shopify/products'))).status).toBe(200);
    expect(f.sent).toHaveLength(1);
  });

  it('ask the site’s store as a browser would when the server names no store and has no private token (#3222)', async () => {
    const f = storefront({ ListProducts: productsPage1 });
    for (const domain of [undefined, '', '  '])
      expect((await shopifyProxy(LIVE, { domain }).products(get('/api/shopify/products'))).status, String(domain)).toBe(200);
    expect((await shopifyProxy(LIVE, { domain: undefined, privateToken: '  ' }).products(get('/api/shopify/products'))).status).toBe(200);
    expect(f.sent.every((s) => !('Shopify-Storefront-Private-Token' in s.headers))).toBe(true);
    // The site's own store, with its public token: never another.
    expect(
      f.sent.every(
        (s) =>
          s.url === `https://${LIVE.shopDomain}/api/2026-10/graphql.json` &&
          s.headers['X-Shopify-Storefront-Access-Token'] === LIVE.publicToken
      )
    ).toBe(true);
    // A demo store, which needs no token, is asked with none.
    const demo = storefront({ ListProducts: productsPage1 });
    expect((await shopifyProxy(DEMO, { domain: undefined }).products(get('/api/shopify/products'))).status).toBe(200);
    expect(demo.sent.map((s) => [s.url, Object.keys(s.headers).filter((h) => /token/i.test(h))])).toEqual([
      ['https://candles.mock.shop/api', []]
    ]);
    // Another store named, or a private token with no store named, still answers nothing.
    for (const env of [
      { domain: 'other.myshopify.com' },
      { domain: 'candles.mock.shop' },
      { domain: undefined, privateToken: PRIVATE_TOKEN }
    ])
      expect((await shopifyProxy(LIVE, env).products(get('/api/shopify/products'))).status, JSON.stringify(env)).toBe(503);
    expect(f.sent).toHaveLength(4);
  });

  it('refuse a page they can’t ask Shopify for', async () => {
    const f = storefront({ ListProducts: productsPage1 });
    const products = shopifyProxy(LIVE, { domain: LIVE.shopDomain }).products;
    for (const q of ['first=0', 'first=51', 'first=2.5', 'first=x', 'after=', `after=${'a'.repeat(513)}`])
      expect((await products(get(`/api/shopify/products?${q}`))).status, q).toBe(400);
    expect(f.sent).toEqual([]);
  });

  it('answer one product by its handle or its ID, and 404 for one the store has not', async () => {
    const f = storefront({ GetProduct: (s: ShopifySent) => json(s.variables.handle === 'gone' ? productNotFound : singleVariant) });
    const product = shopifyProxy(LIVE, { domain: LIVE.shopDomain }).product;
    expect((await product(get('/api/shopify/product?handle=deep-orange-soy-candle'))).status).toBe(200);
    expect((await product(get('/api/shopify/product?id=gid%3A%2F%2Fshopify%2FProduct%2F4444'))).status).toBe(200);
    expect((await product(get('/api/shopify/product?handle=gone'))).status).toBe(404);
    expect(f.sent.map((s) => s.variables.handle ?? s.variables.id)).toEqual([
      'deep-orange-soy-candle',
      'gid://shopify/Product/4444',
      'gone'
    ]);
    for (const q of [
      '',
      'handle=a&id=gid%3A%2F%2Fshopify%2FProduct%2F1',
      'handle=Not%20A%20Handle',
      'id=gid%3A%2F%2Fshopify%2FCollection%2F1',
      'id=4444'
    ])
      expect((await product(get(`/api/shopify/product?${q}`))).status, q).toBe(400);
    expect(f.problems).toEqual([]);
  });

  it('say a store’s failure in fixed words, never Shopify’s own', async () => {
    storefront({ ListProducts: json({ errors: [{ message: 'Throttled' }] }, 429), '*': json({}, 401) });
    const proxy = shopifyProxy(LIVE, { domain: LIVE.shopDomain });
    const busy = await proxy.products(get('/api/shopify/products'));
    expect([busy.status, (await body(busy)).error]).toEqual([429, 'The store is busy. Try again in a moment.']);
    const refused = await proxy.product(get('/api/shopify/product?handle=a'));
    expect(refused.status).toBe(503);
    storefront({ '*': new TypeError('fetch failed') });
    expect((await proxy.products(get('/api/shopify/products'))).status).toBe(502);
  });
});

describe('the cart endpoint', () => {
  it('starts a cart with the first line added, keeping its ID in an HttpOnly cookie and out of the answer', async () => {
    const f = storefront({ CreateCart: cartCreate });
    const r = await shopifyProxy(LIVE, { domain: LIVE.shopDomain }).cart(
      post({ action: 'add', lines: [{ merchandiseId: VARIANT, quantity: 1 }] })
    );
    expect(r.status).toBe(200);
    const cookie = r.headers.get('set-cookie')!;
    expect(cookie).toContain(`so_shopify_cart_shop_live1=${encodeURIComponent(CART_ID)}`);
    // No Path: kept for the cart endpoint's own folder, wherever the site is mounted.
    expect(cookie).toMatch(/=[^;]+; HttpOnly; SameSite=Lax; Max-Age=1209600; Secure$/);
    expect(cookie).not.toMatch(/Path=/i);
    const text = await r.text();
    expect(text).not.toContain('fixturekey0001');
    expect(text).not.toContain('CartLine/');
    const out = JSON.parse(text);
    expect(out.cart.totalQuantity).toBe(1);
    expect(out.cart.lines[0]).toMatchObject({ merchandiseId: VARIANT, quantity: 1 });
    expect(out.cart.checkoutUrl).toBe('https://candles.hydrogen.mock.shop/checkout');
    expect(f.sent.map((s) => s.op)).toEqual(['CreateCart']);
    expect(f.problems).toEqual([]);
  });

  it('adds to, reads, changes and empties the visitor’s own cart, its lines named by their variant', async () => {
    const f = storefront({
      AddCartLines: cartLinesAdd,
      GetCart: cartGet,
      UpdateCartLines: cartLinesUpdate,
      RemoveCartLines: cartLinesRemove
    });
    const cart = shopifyProxy(LIVE, { domain: LIVE.shopDomain }).cart;
    const added = await keyless(await cart(post({ action: 'add', lines: [{ merchandiseId: VARIANT, quantity: 2 }] }, withCart())));
    expect(added.cart.totalQuantity).toBe(3);
    expect(Object.keys(added.cart).sort()).toEqual(['checkoutUrl', 'cost', 'discountCodes', 'lines', 'totalQuantity']);
    expect(Object.keys(added.cart.lines[0]).sort()).toEqual(['cost', 'merchandise', 'merchandiseId', 'quantity']);
    expect((await keyless(await cart(post({ action: 'get' }, withCart())))).cart.lines).toHaveLength(1);
    const updated = await keyless(await cart(post({ action: 'update', lines: [{ merchandiseId: VARIANT, quantity: 1 }] }, withCart())));
    expect(updated.cart.lines.map((l: { merchandiseId: string; quantity: number }) => [l.merchandiseId, l.quantity])).toEqual([
      [VARIANT, 1]
    ]);
    const removed = await keyless(await cart(post({ action: 'remove', merchandiseIds: [VARIANT] }, withCart())));
    expect([removed.cart.totalQuantity, removed.cart.lines]).toEqual([0, []]);
    // Shopify's warning names the cart in its target: only its code and words are passed on.
    expect(removed.warnings).toEqual([{ code: 'DISCOUNT_NOT_FOUND', message: 'Enter a valid discount code' }]);
    expect(f.sent.map((s) => s.op)).toEqual(['AddCartLines', 'GetCart', 'GetCart', 'UpdateCartLines', 'GetCart', 'RemoveCartLines']);
    // The line's ID came from the cart on the server, never from the request.
    expect(f.sent[3].variables.lines).toEqual([{ id: 'gid://shopify/CartLine/251959', quantity: 1 }]);
    expect(f.sent[5].variables.lineIds).toEqual(['gid://shopify/CartLine/251959']);
    for (const s of f.sent) if (s.variables.cartId !== undefined) expect(s.variables.cartId).toBe(CART_ID);
    expect(f.problems).toEqual([]);
  });

  it('starts again when the store no longer has the visitor’s cart', async () => {
    const lost = {
      data: {
        cartLinesAdd: {
          cart: null,
          userErrors: [{ field: ['cartId'], message: 'The specified cart does not exist.', code: 'INVALID' }],
          warnings: []
        }
      }
    };
    const f = storefront({ AddCartLines: lost, CreateCart: cartCreate, GetCart: cartNotFound });
    const cart = shopifyProxy(LIVE, { domain: LIVE.shopDomain }).cart;
    const r = await cart(post({ action: 'add', lines: [{ merchandiseId: VARIANT }] }, withCart('gid://shopify/Cart/gone?key=old')));
    expect((await body(r)).cart.totalQuantity).toBe(1);
    // Looked up first: only a cart the store says it no longer has is let go.
    expect(f.sent.map((s) => s.op)).toEqual(['AddCartLines', 'GetCart', 'CreateCart']);
    // One it can't find to read says there is none, and the cookie goes.
    const read = await cart(post({ action: 'get' }, withCart('gid://shopify/Cart/gone?key=old')));
    expect((await body(read)).cart).toBeNull();
    expect(read.headers.get('set-cookie')).toMatch(/Max-Age=0/);
  });

  it('keeps the visitor’s cart when Shopify refuses a change, and passes on its words without any cart or line ID', async () => {
    const refused = {
      data: {
        cartLinesAdd: {
          cart: null,
          userErrors: [
            {
              field: ['lines', '0'],
              message:
                'Line gid://shopify/CartLine/251959?cart=c1-fixture0001 can’t be added to gid://shopify/Cart/c1-fixture0001?key=fixturekey0001.',
              code: 'INVALID'
            }
          ],
          warnings: []
        }
      }
    };
    const f = storefront({
      AddCartLines: refused,
      GetCart: cartGet,
      UpdateCartLines: {
        data: {
          cartLinesUpdate: { cart: null, userErrors: [{ field: ['lines'], message: 'Not enough stock.', code: 'INVALID' }], warnings: [] }
        }
      }
    });
    const cart = shopifyProxy(LIVE, { domain: LIVE.shopDomain }).cart;
    const r = await cart(post({ action: 'add', lines: [{ merchandiseId: VARIANT }] }, withCart()));
    const out = await keyless(r);
    expect(out.cart.totalQuantity).toBe(cartGet.data.cart.totalQuantity);
    expect(out.userErrors).toEqual([{ code: 'INVALID', message: 'Line (the cart) can’t be added to (the cart)' }]);
    expect(r.headers.get('set-cookie')).not.toMatch(/Max-Age=0/);
    expect(f.sent.map((s) => s.op)).toEqual(['AddCartLines', 'GetCart']);
    // A change refused: the cart as it was, and its cookie kept.
    const u = await cart(post({ action: 'update', lines: [{ merchandiseId: VARIANT, quantity: 5 }] }, withCart()));
    const changed = await keyless(u);
    expect(changed.cart.lines).toHaveLength(cartGet.data.cart.lines.nodes.length);
    expect(changed.userErrors).toEqual([{ code: 'INVALID', message: 'Not enough stock.' }]);
    expect(u.headers.get('set-cookie') ?? '').not.toMatch(/Max-Age=0/);
    // A remove refused: the cart as it was, and its cookie kept.
    storefront({
      GetCart: cartGet,
      RemoveCartLines: {
        data: {
          cartLinesRemove: {
            cart: null,
            userErrors: [
              {
                field: ['lineIds'],
                message: 'Line gid%3A%2F%2Fshopify%2FCartLine%2F251959%3Fcart%3Dc1-fixture0001 is locked; key=fixturekey0001.',
                code: 'INVALID'
              }
            ],
            warnings: []
          }
        }
      }
    });
    const gone = await cart(post({ action: 'remove', merchandiseIds: [VARIANT] }, withCart()));
    const kept = await keyless(gone);
    expect(kept.cart.lines).toHaveLength(cartGet.data.cart.lines.nodes.length);
    expect(kept.userErrors[0].message).not.toMatch(/fixture|251959/);
    expect(gone.headers.get('set-cookie') ?? '').not.toMatch(/Max-Age=0/);
    // A key in an encoded address goes, up to the next parameter; names that only end in "key" stay.
    storefront({
      GetCart: cartGet,
      RemoveCartLines: {
        data: {
          cartLinesRemove: {
            cart: null,
            userErrors: [
              {
                field: ['lineIds'],
                message: 'See checkout%3Fkey%3Dfixturekey0002%26shipping-key%3Denabled; shipping-key=express.',
                code: 'INVALID'
              }
            ],
            warnings: []
          }
        }
      }
    });
    expect((await keyless(await cart(post({ action: 'remove', merchandiseIds: [VARIANT] }, withCart())))).userErrors[0].message).toBe(
      'See checkout%3Fkey%3D…%26shipping-key%3Denabled; shipping-key=express.'
    );
    // An error about a variant (no key in it) is passed on as Shopify said it.
    storefront({ AddCartLines: cartLinesAddUserErrors });
    expect(
      (await keyless(await cart(post({ action: 'add', lines: [{ merchandiseId: VARIANT }] }, withCart())))).userErrors[0].message
    ).toBe('The merchandise with id gid://shopify/ProductVariant/1 does not exist.');
  });

  it('reads and changes every line of a cart past its first page of 50', async () => {
    const line = cartGet.data.cart.lines.nodes[0];
    const later = 'gid://shopify/ProductVariant/99999';
    const first = altered(
      cartGet,
      (c) => void (c.data.cart.lines.pageInfo = { hasNextPage: true, endCursor: 'page-1-end' } as typeof c.data.cart.lines.pageInfo)
    );
    const second = altered(cartGet, (c) => {
      c.data.cart.lines.nodes = [
        { ...line, id: 'gid://shopify/CartLine/777?cart=c1-fixture0001', merchandise: { ...line.merchandise, id: later } }
      ];
      c.data.cart.lines.pageInfo = { hasNextPage: false, endCursor: 'page-2-end' } as typeof c.data.cart.lines.pageInfo;
    });
    const f = storefront({
      GetCart: (s: ShopifySent) => json(s.variables.linesAfter === 'page-1-end' ? second : first),
      RemoveCartLines: cartLinesRemove
    });
    const cart = shopifyProxy(LIVE, { domain: LIVE.shopDomain }).cart;
    const read = await keyless(await cart(post({ action: 'get' }, withCart())));
    expect(read.cart.lines.map((l: { merchandiseId: string }) => l.merchandiseId)).toEqual([line.merchandise.id, later]);
    expect((await cart(post({ action: 'remove', merchandiseIds: [later] }, withCart()))).status).toBe(200);
    expect(f.sent.find((s) => s.op === 'RemoveCartLines')!.variables.lineIds).toEqual(['gid://shopify/CartLine/777?cart=c1-fixture0001']);
    // A change refused, on a cart cut off at ten pages: the cart as it was, read once, not paged again for the answer.
    const refused = storefront({
      GetCart: first,
      RemoveCartLines: {
        data: { cartLinesRemove: { cart: null, userErrors: [{ field: ['lineIds'], message: 'Locked.', code: 'INVALID' }], warnings: [] } }
      }
    });
    expect((await cart(post({ action: 'remove', merchandiseIds: [line.merchandise.id] }, withCart()))).status).toBe(200);
    expect(refused.sent.filter((s) => s.op === 'GetCart')).toHaveLength(10);
    // A later page that can't be read, before anything changed: a failure, never a line the cart is said not to have.
    storefront({
      GetCart: (s: ShopifySent) =>
        s.variables.linesAfter === 'page-1-end' ? json({ errors: [{ message: 'Internal error' }] }, 500) : json(first)
    });
    const lost = await cart(post({ action: 'update', lines: [{ merchandiseId: later, quantity: 3 }] }, withCart()));
    expect(lost.status).toBe(502);
    expect((await cart(post({ action: 'get' }, withCart()))).status).toBe(502);
    // Gone between two pages: not its first page taken for the whole of it.
    storefront({ GetCart: (s: ShopifySent) => json(s.variables.linesAfter === 'page-1-end' ? { data: { cart: null } } : first) });
    expect((await cart(post({ action: 'get' }, withCart()))).status).toBe(502);
    // A cart whose pages never end is read no further than ten of them.
    const endless = storefront({ GetCart: first });
    await cart(post({ action: 'get' }, withCart()));
    expect(endless.sent.filter((s) => s.op === 'GetCart')).toHaveLength(10);
  });

  it('answers a change that was made as made, though a later page of the cart can’t be read', async () => {
    const added = altered(
      cartLinesAdd,
      (c) =>
        void (c.data.cartLinesAdd.cart!.lines.pageInfo = {
          hasNextPage: true,
          endCursor: 'page-1-end'
        } as typeof c.data.cartLinesAdd.cart.lines.pageInfo)
    );
    const f = storefront({ AddCartLines: added, GetCart: json({ errors: [{ message: 'Internal error' }] }, 500) });
    const r = await shopifyProxy(LIVE, { domain: LIVE.shopDomain }).cart(
      post({ action: 'add', lines: [{ merchandiseId: VARIANT, quantity: 2 }] }, withCart())
    );
    expect(r.status).toBe(200);
    // The second page was asked for (with the client's own retries), and only it.
    expect([...new Set(f.sent.filter((s) => s.op === 'GetCart').map((s) => s.variables.linesAfter))]).toEqual(['page-1-end']);
    expect((await keyless(r)).cart.totalQuantity).toBe(cartLinesAdd.data.cartLinesAdd.cart.totalQuantity);
    expect(r.headers.get('set-cookie')).toMatch(/Max-Age=1209600/);
  });

  it('gives a live store’s checkout only as an https address', async () => {
    for (const [checkoutUrl, expected] of [
      ['http://harbour-lane.myshopify.com/checkout', null],
      ['javascript:alert(1)', null],
      ['https://user:pw@harbour-lane.myshopify.com/checkout', null],
      ['https://harbour-lane.myshopify.com/cart/c/1', 'https://harbour-lane.myshopify.com/cart/c/1']
    ] as const) {
      storefront({ CreateCart: altered(cartCreate, (c) => void (c.data.cartCreate.cart!.checkoutUrl = checkoutUrl)) });
      const r = await shopifyProxy(LIVE, { domain: LIVE.shopDomain }).cart(post({ action: 'add', lines: [{ merchandiseId: VARIANT }] }));
      expect((await body(r)).cart.checkoutUrl, checkoutUrl).toBe(expected);
    }
  });

  it('gives a demo store’s cart no checkout', async () => {
    storefront({ CreateCart: cartCreate });
    const r = await shopifyProxy(DEMO, { domain: 'candles.mock.shop', privateToken: PRIVATE_TOKEN }).cart(
      post({ action: 'add', lines: [{ merchandiseId: VARIANT }] })
    );
    expect((await body(r)).cart.checkoutUrl).toBeNull();
  });

  it('refuses what is not a request of this site’s own pages, before asking the store', async () => {
    const f = storefront({ '*': cartGet });
    const cart = shopifyProxy(LIVE, { domain: LIVE.shopDomain }).cart;
    const url = new URL('/api/shopify/cart', SITE);
    expect(
      (
        await cart({
          request: new Request(url, { method: 'POST', body: '{"action":"get"}', headers: { 'content-type': 'text/plain' } }),
          url
        })
      ).status
    ).toBe(415);
    expect((await cart(post({ action: 'get' }, { origin: 'https://evil.example' }))).status).toBe(403);
    expect((await cart(post('x'.repeat(17 * 1024)))).status).toBe(413);
    // A length said to be over it is refused unread, and a body with no length said is read no further than it.
    expect((await cart(post({ action: 'get' }, { 'content-length': String(17 * 1024) }))).status).toBe(413);
    const streamed = (size: number) => {
      const url = new URL('/api/shopify/cart', SITE);
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(`{"action":"get","pad":"${'x'.repeat(size)}`));
          c.enqueue(new TextEncoder().encode('"}'));
          c.close();
        }
      });
      return {
        request: new Request(url, {
          method: 'POST',
          body,
          headers: { 'content-type': 'application/json', origin: SITE },
          duplex: 'half'
        } as RequestInit),
        url
      };
    };
    expect((await cart(streamed(17 * 1024))).status).toBe(413);
    expect((await cart(streamed(100))).status).toBe(200);
    // Read a piece at a time, and let go of once past the limit: never read to its end.
    let pulls = 0;
    let canceled = false;
    const piecemeal = new ReadableStream<Uint8Array>(
      {
        pull(c) {
          // 200 KiB in all: a reader that took the whole body before counting would take every piece.
          if (++pulls > 200) return c.close();
          c.enqueue(new TextEncoder().encode(pulls === 1 ? '{"action":"get","pad":"' : 'x'.repeat(1024)));
        },
        cancel() {
          canceled = true;
        }
      },
      { highWaterMark: 0 }
    );
    const huge = new URL('/api/shopify/cart', SITE);
    expect(
      (
        await cart({
          request: new Request(huge, {
            method: 'POST',
            body: piecemeal,
            headers: { 'content-type': 'application/json', origin: SITE },
            duplex: 'half'
          } as RequestInit),
          url: huge
        })
      ).status
    ).toBe(413);
    expect(pulls).toBeLessThan(20);
    await vi.waitFor(() => expect(canceled).toBe(true));
    // The limit is in bytes: 6,000 three-byte letters are 18,000 bytes, though 6,000 characters.
    expect((await cart(post(JSON.stringify({ action: 'get', pad: '€'.repeat(6000) })))).status).toBe(413);
    // JSON is application/json, with or without parameters, and nothing that only starts like it.
    expect((await cart(post({ action: 'get' }, { 'content-type': 'application/jsonp' }))).status).toBe(415);
    expect((await body(await cart(post({ action: 'get' }, { 'content-type': 'Application/JSON; charset=utf-8' })))).cart).toBeNull();
    expect((await cart(post('[1]'))).status).toBe(400);
    expect((await cart(post('{'))).status).toBe(400);
    expect((await cart(post({ action: 'checkout' }))).status).toBe(400);
    expect((await cart(post({ action: 'update', lines: [{ merchandiseId: VARIANT, quantity: 1 }] }))).status).toBe(409);
    for (const lines of [
      [],
      [{ merchandiseId: 'gid://shopify/Product/1' }],
      [{ merchandiseId: VARIANT, quantity: 0 }],
      [{ merchandiseId: VARIANT, quantity: 1000 }],
      Array.from({ length: 51 }, () => ({ merchandiseId: VARIANT })),
      'x'
    ])
      expect((await cart(post({ action: 'add', lines }))).status, JSON.stringify(lines).slice(0, 40)).toBe(400);
    // A cookie that is not a cart's ID is not one.
    expect((await body(await cart(post({ action: 'get' }, withCart('not a cart'))))).cart).toBeNull();
    expect(f.sent).toEqual([]);
  });

  it('refuses a line the visitor’s cart does not have', async () => {
    storefront({ GetCart: cartGet });
    const r = await shopifyProxy(LIVE, { domain: LIVE.shopDomain }).cart(
      post({ action: 'remove', merchandiseIds: ['gid://shopify/ProductVariant/1'] }, withCart())
    );
    expect(r.status).toBe(404);
  });

  it('lets go of another store’s cart cookie with the first answer that sees it', async () => {
    storefront({ GetCart: cartGet });
    const r = await shopifyProxy(LIVE, { domain: LIVE.shopDomain }).cart(
      post(
        { action: 'get' },
        {
          cookie: `so_shopify_cart_shop_demo1=${encodeURIComponent('gid://shopify/Cart/demo?key=k')}; so_shopify_cart_shop_live1=${encodeURIComponent(CART_ID)}; theme=dark`
        }
      )
    );
    const cookies = r.headers.getSetCookie();
    expect(cookies.find((c) => c.startsWith('so_shopify_cart_shop_live1='))).toMatch(/Max-Age=1209600/);
    expect(cookies.find((c) => c.startsWith('so_shopify_cart_shop_demo1='))).toBe(
      'so_shopify_cart_shop_demo1=; HttpOnly; SameSite=Lax; Max-Age=0; Secure'
    );
    expect(cookies.some((c) => c.startsWith('theme='))).toBe(false);
  });

  it('keeps one store’s cart cookie apart from another’s, and is plain on a site without HTTPS', async () => {
    storefront({ CreateCart: cartCreate });
    const url = new URL('/api/shopify/cart', 'http://localhost:5173');
    const r = await shopifyProxy(DEMO, { domain: 'candles.mock.shop' }).cart({
      request: new Request(url, {
        method: 'POST',
        body: JSON.stringify({ action: 'add', lines: [{ merchandiseId: VARIANT }] }),
        headers: { 'content-type': 'application/json' }
      }),
      url
    });
    const cookie = r.headers.get('set-cookie')!;
    expect(cookie.startsWith('so_shopify_cart_shop_demo1=')).toBe(true);
    expect(cookie).not.toContain('Secure');
  });
});

describe('what a browser keeps of a store', () => {
  /** A Storage of the browser's, in memory. */
  function storage(keys: string[]) {
    const items = new Map(keys.map((k) => [k, '1']));
    return {
      items,
      get length() {
        return items.size;
      },
      key: (i: number) => [...items.keys()][i] ?? null,
      removeItem: (k: string) => void items.delete(k)
    };
  }

  it('is kept under the store’s connection and address, and another store’s is forgotten', () => {
    const live = shopifyStorageKey(LIVE, 'cart');
    const demo = shopifyStorageKey(DEMO, 'cart');
    expect(live).toBe('siteorigin:shopify:shop-live1@harbour-lane.myshopify.com:cart');
    expect(live).not.toBe(demo);
    // The same store reconnected under a new connection is another store's for what was kept.
    expect(shopifyStorageKey({ ...LIVE, connectionId: 'shop-live2' }, 'cart')).not.toBe(live);
    const s = storage([
      live,
      demo,
      shopifyStorageKey({ ...LIVE, connectionId: 'shop-live0' }, 'catalogue'),
      'theme',
      `${SHOPIFY_STORAGE_PREFIX}junk`
    ]);
    expect(forgetOtherStores(s, LIVE)).toBe(3);
    expect([...s.items.keys()]).toEqual([live, 'theme']);
    expect(forgetOtherStores(s, LIVE)).toBe(0);
  });
});

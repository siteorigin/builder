/**
 * A site's Shopify connection (#3217): which store addresses it accepts (a live store's permanent myshopify.com
 * address, or one of Mock.shop's demo stores) and the Storefront address each is reached at, what it refuses (any other
 * host, an IP address, a path, port or credentials, a private token), bindings to products and collections by opaque
 * GID, the exact money helpers, and what becomes of a connection a hand edit broke: the project does not open with it,
 * and its diagnostics warn of one in any state that holds it.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { validateState } from '@pipeline/validate';
import {
  MOCK_SHOP_STORES,
  SHOPIFY_API_VERSION,
  isShopifyConnection,
  parseShopDomain,
  shopDomainMode,
  shopifyBindingProblem,
  shopifyConnectionProblem,
  storefrontEndpoint,
  type ShopifyConnection
} from '@shared/shopify/connection';
import { isShopifyGid, shopifyGidType } from '@shared/shopify/gid';
import { addMoney, compareMoney, formatMoney, isSalePrice, multiplyMoney } from '@shared/shopify/money';
import type { ProjectState } from '@shared/types';

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false } }));
const { ProjectFormatError, readState, stateToDocs } = await import('../../src/main/project/documents');

const live: ShopifyConnection = {
  connectionId: 'store',
  provider: 'shopify',
  mode: 'live',
  shopDomain: 'riverside-studio.myshopify.com',
  apiVersion: '2026-10',
  publicToken: '0123456789abcdef0123456789abcdef',
  market: { country: 'US', language: 'EN' }
};
const mock: ShopifyConnection = {
  connectionId: 'demo',
  provider: 'shopify',
  mode: 'mock',
  shopDomain: 'candles.mock.shop',
  apiVersion: '2026-10'
};
const withSite = (patch: Record<string, unknown>): ProjectState => {
  const s = createStarterState('blank', 'Riverside Studio', false);
  return { ...s, site: { ...s.site, ...patch } } as ProjectState;
};

describe('store addresses', () => {
  it('pins the API version and reaches each kind of store at its own address', () => {
    expect(SHOPIFY_API_VERSION).toBe('2026-10');
    expect(storefrontEndpoint(live)).toBe('https://riverside-studio.myshopify.com/api/2026-10/graphql.json');
    expect(storefrontEndpoint(mock)).toBe('https://candles.mock.shop/api');
    expect(storefrontEndpoint({ ...mock, shopDomain: 'mock.shop' })).toBe('https://mock.shop/api');
  });

  it('accepts a single-label myshopify.com store and every allowlisted Mock.shop store', () => {
    for (const d of ['a.myshopify.com', 'riverside-studio.myshopify.com', '0shop9.myshopify.com', `${'a'.repeat(63)}.myshopify.com`])
      expect(shopDomainMode(d), d).toBe('live');
    for (const { domain } of MOCK_SHOP_STORES) expect(shopDomainMode(domain), domain).toBe('mock');
    expect(MOCK_SHOP_STORES.map((s) => s.domain)).toEqual(['mock.shop', 'candles.mock.shop', 'coffee.mock.shop', 'pets.mock.shop']);
  });

  it('refuses lookalikes, other hosts, IP addresses and anything but a bare lowercase host', () => {
    const refused = [
      'myshopify.com',
      '.myshopify.com',
      'a.b.myshopify.com',
      '-shop.myshopify.com',
      'shop-.myshopify.com',
      `${'a'.repeat(64)}.myshopify.com`,
      'xn--shp-ula.myshopify.com',
      'Shop.myshopify.com',
      'shop.myshopify.com.',
      'shop.myshopify.com.evil.com',
      'shop.myshopify.co',
      'shopmyshopify.com',
      'evil.com#.myshopify.com',
      'evil.com/.myshopify.com',
      'evil.com?.myshopify.com',
      'user@shop.myshopify.com',
      'shop.myshopify.com:443',
      'shop.myshopify.com/admin',
      'https://shop.myshopify.com',
      ' shop.myshopify.com',
      'mock.shop.evil.com',
      'evilmock.shop',
      'other.mock.shop',
      'a.candles.mock.shop',
      'MOCK.SHOP',
      '127.0.0.1',
      '10.0.0.1',
      '[::1]',
      '::1',
      'localhost',
      'shopify.com',
      '',
      'a'.repeat(300)
    ];
    for (const d of refused) expect(shopDomainMode(d), d).toBeNull();
    expect(shopDomainMode(42)).toBeNull();
    expect(shopDomainMode(undefined)).toBeNull();
  });

  it('reads a typed or pasted address into the bare form, and refuses one that says anything more', () => {
    expect(parseShopDomain('Riverside-Studio.myshopify.com')).toBe('riverside-studio.myshopify.com');
    expect(parseShopDomain('  https://riverside-studio.myshopify.com/ ')).toBe('riverside-studio.myshopify.com');
    expect(parseShopDomain('HTTPS://Candles.Mock.Shop')).toBe('candles.mock.shop');
    const refused = [
      'http://shop.myshopify.com',
      'https://shop.myshopify.com:443',
      'https://shop.myshopify.com/admin',
      'https://@shop.myshopify.com',
      'https://user:pass@shop.myshopify.com',
      'https://shop.myshopify.com?x=1',
      'https://shop.myshopify.com#x',
      'shop%2Emyshopify.com',
      'shop.myshopify.com%2F',
      'ｓｈｏｐ.myshopify.com',
      'shop.myshopify.com.evil.com',
      'evil.com\\.myshopify.com',
      'ftp://shop.myshopify.com',
      '//shop.myshopify.com',
      'https://127.0.0.1',
      'https://[::1]/api',
      'other.mock.shop',
      // The Kelvin sign lowercases to a k: a look-alike is refused, not folded into a real address.
      '\u212Aiosk.myshopify.com',
      ''
    ];
    for (const input of refused) expect(parseShopDomain(input), input).toBeNull();
    expect(parseShopDomain(null)).toBeNull();
  });
});

describe('connections', () => {
  it('accepts a live store with a public token and market, and a demo store with none or Mock.shop’s own', () => {
    expect(shopifyConnectionProblem(live)).toBeNull();
    expect(shopifyConnectionProblem(mock)).toBeNull();
    expect(shopifyConnectionProblem({ ...mock, publicToken: 'public' })).toBeNull();
    expect(shopifyConnectionProblem({ ...live, publicToken: undefined, market: undefined })).toBeNull();
    expect(isShopifyConnection(live)).toBe(true);
  });

  it('refuses a connection that cannot be used, and says why', () => {
    const cases: Array<[unknown, RegExp]> = [
      [null, /not a set of settings/],
      [[live], /not a set of settings/],
      [{ ...live, connectionId: 'Store!' }, /ID/],
      [{ ...live, provider: 'woocommerce' }, /not a Shopify connection/],
      [{ ...live, mode: 'test' }, /neither mock nor live/],
      [{ ...live, shopDomain: 'evil.com' }, /permanent myshopify\.com address/],
      [{ ...mock, shopDomain: 'evil.com' }, /Mock\.shop’s demo stores/],
      [{ ...live, shopDomain: 'mock.shop' }, /live connection to a Mock\.shop demo store/],
      [{ ...mock, shopDomain: 'shop.myshopify.com' }, /demo connection to a live store/],
      [{ ...live, apiVersion: '2025-01' }, /API version/],
      [{ ...mock, apiVersion: 'unstable' }, /API version/],
      [{ ...live, publicToken: 'not a token' }, /not a Storefront API public token/],
      [{ ...live, publicToken: 'public' }, /Mock\.shop’s, not the store’s/],
      [{ ...live, publicToken: `shpat_${'0123456789abcdef'.repeat(2)}` }, /private or Admin API token/],
      [{ ...live, market: { country: 'usa', language: 'EN' } }, /country/],
      [{ ...live, market: { country: 'US', language: 'english' } }, /language/],
      [{ ...live, market: { country: 'US', language: 'EN', currency: 'USD' } }, /market has a setting/],
      [{ ...live, extra: true }, /a setting a Shopify connection does not have/]
    ];
    for (const [conn, why] of cases) expect(shopifyConnectionProblem(conn), JSON.stringify(conn)).toMatch(why);
    expect(storefrontEndpoint({ ...live, apiVersion: '2025-01' as never })).toBeNull();
    expect(storefrontEndpoint({ ...mock, apiVersion: '2025-01' as never })).toBeNull();
    expect(storefrontEndpoint({ ...live, mode: 'mock' })).toBeNull();
  });

  it('refuses a private token in the project without repeating it', () => {
    const secret = 'shpss_SENTINEL_PRIVATE_TOKEN_0001';
    for (const key of ['privateToken', 'storefrontPrivateToken', 'secret', 'adminToken']) {
      const problem = shopifyConnectionProblem({ ...live, [key]: secret })!;
      expect(problem).toMatch(/private setting/);
      expect(problem).not.toContain(secret);
      expect(problem).not.toContain(key);
    }
    expect(shopifyConnectionProblem({ ...live, [secret]: true })).not.toContain(secret);
  });
});

describe('bindings and IDs', () => {
  it('binds a product or collection by connection, opaque GID and handle', () => {
    expect(
      shopifyBindingProblem({
        kind: 'product',
        connectionId: 'store',
        id: 'gid://shopify/Product/8123456789',
        handle: 'deep-orange-soy-candle'
      })
    ).toBeNull();
    expect(
      shopifyBindingProblem({
        kind: 'collection',
        connectionId: 'store',
        id: 'gid://shopify/Collection/42',
        handle: 'earthen-glow-vessels'
      })
    ).toBeNull();
    expect(shopifyBindingProblem({ kind: 'product', connectionId: 'store', id: 'gid://shopify/Product/1', handle: 'ろうそく' })).toBeNull();
  });

  it('refuses a binding whose ID is not one of its kind, or that names no store or handle', () => {
    const ok = { kind: 'product', connectionId: 'store', id: 'gid://shopify/Product/1', handle: 'candle' };
    expect(shopifyBindingProblem({ ...ok, id: 'gid://shopify/Product/' })).toMatch(/Shopify product ID/);
    expect(shopifyBindingProblem({ ...ok, id: 'gid://shopify/Collection/1' })).toMatch(/Shopify product ID/);
    expect(shopifyBindingProblem({ ...ok, id: 8123456789 })).toMatch(/Shopify product ID/);
    expect(shopifyBindingProblem({ ...ok, id: 'gid://shopify/Product/1 2' })).toMatch(/Shopify product ID/);
    expect(shopifyBindingProblem({ ...ok, kind: 'variant' })).toMatch(/neither a product nor a collection/);
    expect(shopifyBindingProblem({ ...ok, connectionId: '' })).toMatch(/no store connection/);
    expect(shopifyBindingProblem({ ...ok, handle: 'Not A Handle' })).toMatch(/handle/);
    expect(shopifyBindingProblem({ ...ok, title: 'x' })).toMatch(/a binding does not have/);
  });

  it('keeps a GID opaque: a cart’s key and a line’s cart pass whole', () => {
    const cart = 'gid://shopify/Cart/c1-fixture0001?key=fixturekey0001';
    expect(isShopifyGid(cart, 'Cart')).toBe(true);
    expect(shopifyGidType(cart)).toBe('Cart');
    expect(isShopifyGid('gid://shopify/CartLine/0b3b1a1c-1?cart=c1-fixture0001', 'CartLine')).toBe(true);
    expect(isShopifyGid('gid://shopify/ProductVariant/24460', 'Product')).toBe(false);
    for (const bad of [
      '',
      'gid://shopify/',
      'gid://shopify/Product',
      'gid://other/Product/1',
      'https://shop/Product/1',
      'gid://shopify/Product/1\n',
      42,
      null
    ])
      expect(isShopifyGid(bad), String(bad)).toBe(false);
    expect(shopifyGidType('nope')).toBeNull();
  });
});

describe('money', () => {
  it('formats a MoneyV2 in its own currency from its decimal text', () => {
    expect(formatMoney({ amount: '25.0', currencyCode: 'USD' }, 'en-US')).toBe('$25.00');
    expect(formatMoney({ amount: '1234.5', currencyCode: 'EUR' }, 'de-DE')).toBe('1.234,50 €');
    expect(formatMoney({ amount: '1500', currencyCode: 'JPY' }, 'ja-JP')).toBe('￥1,500');
    expect(formatMoney({ amount: '50.0', currencyCode: 'CAD' }, 'en-CA')).toBe('$50.00');
    // Digits a binary float would lose are kept.
    expect(formatMoney({ amount: '90071992547409.93', currencyCode: 'USD' }, 'en-US')).toBe('$90,071,992,547,409.93');
    expect(() => formatMoney({ amount: '1e3', currencyCode: 'USD' })).toThrow(RangeError);
    expect(() => formatMoney({ amount: '1', currencyCode: 'usd' })).toThrow(RangeError);
  });

  it('adds, multiplies and compares exactly, in one currency only', () => {
    expect(addMoney({ amount: '0.1', currencyCode: 'USD' }, { amount: '0.2', currencyCode: 'USD' })).toEqual({
      amount: '0.3',
      currencyCode: 'USD'
    });
    expect(
      addMoney({ amount: '19.99', currencyCode: 'USD' }, { amount: '0.01', currencyCode: 'USD' }, { amount: '5', currencyCode: 'USD' })
    ).toEqual({ amount: '25.00', currencyCode: 'USD' });
    expect(addMoney({ amount: '-1.5', currencyCode: 'USD' }, { amount: '0.25', currencyCode: 'USD' })).toEqual({
      amount: '-1.25',
      currencyCode: 'USD'
    });
    expect(multiplyMoney({ amount: '26.25', currencyCode: 'USD' }, 3)).toEqual({ amount: '78.75', currencyCode: 'USD' });
    expect(multiplyMoney({ amount: '0.1', currencyCode: 'USD' }, 3)).toEqual({ amount: '0.3', currencyCode: 'USD' });
    expect(compareMoney({ amount: '30.0', currencyCode: 'USD' }, { amount: '25', currencyCode: 'USD' })).toBe(1);
    expect(compareMoney({ amount: '25.00', currencyCode: 'USD' }, { amount: '25', currencyCode: 'USD' })).toBe(0);
    expect(() => addMoney({ amount: '1', currencyCode: 'USD' }, { amount: '1', currencyCode: 'CAD' })).toThrow(/Cannot combine/);
    expect(() => compareMoney({ amount: '1', currencyCode: 'USD' }, { amount: '1', currencyCode: 'CAD' })).toThrow(/Cannot combine/);
    expect(() => multiplyMoney({ amount: '1', currencyCode: 'USD' }, 1.5)).toThrow(RangeError);
    expect(() => addMoney()).toThrow(RangeError);
    // A result is always one formatMoney reads: past its range, the sum or product itself is refused.
    const largest = { amount: '999999999999999.99', currencyCode: 'USD' };
    expect(formatMoney(largest, 'en-US')).toBe('$999,999,999,999,999.99');
    expect(() => multiplyMoney(largest, 2)).toThrow(/too large/);
    expect(() => addMoney(largest, { amount: '0.01', currencyCode: 'USD' })).toThrow(/too large/);
    expect(formatMoney(addMoney(largest, { amount: '-0.99', currencyCode: 'USD' }), 'en-US')).toBe('$999,999,999,999,999.00');
  });

  it('calls a price a sale only against a strictly higher compare-at price in the same currency', () => {
    const price = { amount: '25.0', currencyCode: 'USD' };
    expect(isSalePrice(price, { amount: '30.0', currencyCode: 'USD' })).toBe(true);
    expect(isSalePrice(price, { amount: '25.00', currencyCode: 'USD' })).toBe(false);
    expect(isSalePrice(price, { amount: '20.0', currencyCode: 'USD' })).toBe(false);
    expect(isSalePrice(price, { amount: '300.0', currencyCode: 'JPY' })).toBe(false);
    expect(isSalePrice(price, null)).toBe(false);
    expect(isSalePrice(null, price)).toBe(false);
  });
});

describe('the project’s diagnostics', () => {
  it('say nothing of a usable connection, or of none', () => {
    const codes = (s: ProjectState) => validateState(s).filter((d) => d.code === 'SHOPIFY_CONNECTION_INVALID');
    expect(codes(withSite({}))).toEqual([]);
    expect(codes(withSite({ shopify: live }))).toEqual([]);
    expect(codes(withSite({ shopify: mock }))).toEqual([]);
  });

  it('warn of a connection a hand edit broke, at its field, without repeating what it holds', () => {
    const secret = 'shpss_SENTINEL_PRIVATE_TOKEN_0002';
    for (const bad of [{ ...live, shopDomain: 'evil.example' }, { ...live, privateToken: secret }, 'x', null]) {
      const found = validateState(withSite({ shopify: bad })).filter((d) => d.code === 'SHOPIFY_CONNECTION_INVALID');
      expect(
        found.map((d) => [d.severity, d.site]),
        JSON.stringify(bad)
      ).toEqual([['warning', 'shopify']]);
      expect(found[0].message).toMatch(/built without its Shopify library/);
      expect(found[0].message).not.toContain(secret);
      expect(found[0].message).not.toContain('evil.example');
    }
  });
});

describe('a stored connection', () => {
  const dirs: string[] = [];
  afterAll(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
  /** The project's documents on disk, its site.json holding `shopify`, read back as the app opens it. */
  const open = async (shopify: unknown) => {
    const dir = mkdtempSync(join(tmpdir(), 'so-shopify-connection-'));
    dirs.push(dir);
    for (const [path, text] of stateToDocs(createStarterState('blank', 'Riverside Studio', false))) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), path === 'siteorigin/site.json' ? JSON.stringify({ ...JSON.parse(text), shopify }) : text);
    }
    return readState(dir);
  };

  it('is read with the project when it can be used', async () => {
    expect((await open(live)).site.shopify).toEqual(live);
    expect((await open(mock)).site.shopify).toEqual(mock);
  });

  it('stops the project opening when a hand edit broke it, without repeating what it holds', async () => {
    const secret = 'shpss_SENTINEL_PRIVATE_TOKEN_0003';
    for (const bad of [
      { ...live, privateToken: secret },
      { ...live, publicToken: secret },
      { ...live, apiVersion: '2026-1' },
      { ...live, shopDomain: 'evil.example' },
      'x'
    ]) {
      const read = await open(bad).catch((e: Error) => e);
      expect(read, JSON.stringify(bad)).toBeInstanceOf(ProjectFormatError);
      expect((read as Error).message).toMatch(
        /^siteorigin\/site\.json cannot be used: its Shopify connection is not one the website can use, as /
      );
      expect((read as Error).message).not.toContain(secret);
      expect((read as Error).message).not.toContain('evil.example');
    }
  });
});

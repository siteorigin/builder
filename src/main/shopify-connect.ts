/**
 * Testing a Shopify store for the editor (#3218): the main process asks the store for its name, currency and the first
 * of its products and collections, through the website's own Storefront library (shared/shopify/), and says what it
 * found (shared/shopify-setup.ts). The catalogue is what decides the state: it is what the website reads, and what
 * Shopify lets a request read with no token. The store's name and currency are asked apart, and their failure never
 * makes a working store look broken: the address stands in for the name, and the products' prices give the currency.
 *
 * A private token is only ever used here, in the main process, and never returned: a test with one reads a product
 * with it too, so a wrong one is found before it is saved. Nothing here depends on Electron, so it is unit tested with
 * a fetch of its own.
 */
import { createStorefrontClient } from '@shared/shopify/client';
import { createServerStorefrontClient } from '@shared/shopify/client.server';
import { randomBytes } from 'node:crypto';
import {
  isConnectionId,
  MOCK_SHOP_STORES,
  parseShopDomain,
  publicTokenProblem,
  SHOPIFY_API_VERSION,
  shopDomainMode,
  shopifyConnectionProblem,
  type ShopifyConnection
} from '@shared/shopify/connection';
import { StorefrontError, storefrontTransport, type StorefrontAuth, type StorefrontTransportOptions } from '@shared/shopify/transport';
import {
  catalogueCheck,
  CHECKOUT_LOCKED_NOTICE,
  failureCheck,
  type ShopifyDraft,
  type ShopifyShop,
  type ShopifyTestOutcome,
  SHOPIFY_TOKENS_PATH
} from '@shared/shopify-setup';

/** How many products and collections a test reads, to show. */
export const SAMPLE_SIZE = 6;

/**
 * The editor's own question for the store's name and the currency it prices in: not one the website asks, so it is
 * not in the website's library. Validated against Shopify's schema in tests/unit/shopify-connect.test.ts.
 */
export const SHOP_IDENTITY_QUERY = `query ShopIdentity($country: CountryCode, $language: LanguageCode) @inContext(country: $country, language: $language) {
  shop {
    name
  }
  localization {
    country {
      currency {
        isoCode
      }
    }
  }
}`;

export interface ShopifyTestOptions {
  /** The store's private Storefront token, to test too: never returned, logged or kept here. */
  privateToken?: string;
  fetch?: typeof globalThis.fetch;
  signal?: AbortSignal;
  /** How long one request may take. Default 10 seconds. */
  timeoutMs?: number;
  /** How a retry waits (tests: no wait). */
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** What a test came to: what it found, or why the connection could not be tested at all. */
export type ShopifyTestResult = ShopifyTestOutcome;

const now = () => new Date().toISOString();

/** The name a demo store goes by, or the store's address. */
const fallbackName = (connection: ShopifyConnection) =>
  connection.mode === 'mock'
    ? `${MOCK_SHOP_STORES.find((s) => s.domain === connection.shopDomain)?.name ?? 'Mock.shop'} (Mock.shop)`
    : connection.shopDomain;

/** One line of text from Shopify, short. */
const line = (v: unknown, max = 120): string | null =>
  typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, max) : null;

/**
 * Test `connection` as the website would use it: its catalogue read with its public token (or none), and with
 * `privateToken` too when one is given. Never throws: a connection that cannot be used, or a private token Shopify
 * would never take, is said as a message.
 */
export async function testShopifyConnection(connection: ShopifyConnection, opts: ShopifyTestOptions = {}): Promise<ShopifyTestResult> {
  const problem = shopifyConnectionProblem(connection);
  if (problem) return { ok: false, message: `This connection cannot be used: ${problem}` };
  if (opts.privateToken !== undefined && connection.mode === 'mock') return { ok: false, message: 'A demo store takes no private token.' };
  const transportOptions = { fetch: opts.fetch, timeoutMs: opts.timeoutMs, wait: opts.wait, retries: 1 };
  const signal = opts.signal;
  const publicToken = !!connection.publicToken;
  const failed = (e: unknown, privateToo = false): ShopifyTestResult => {
    if (signal?.aborted) return { ok: false, message: 'The test was stopped.', canceled: true };
    if (e instanceof TypeError) return { ok: false, message: e.message };
    const kind = e instanceof StorefrontError ? e.kind : 'unknown';
    const found = failureCheck(kind, connection.mode, { publicToken: publicToken && !privateToo, private: privateToo });
    return found ? { ok: true, check: { ...found, checkedAt: now() } } : { ok: false, message: 'The test was stopped.', canceled: true };
  };

  let shop: ShopifyShop;
  try {
    const client = createStorefrontClient(connection, transportOptions);
    const [products, collections] = await Promise.all([
      client.listProducts({ first: SAMPLE_SIZE, signal }),
      client.listCollections({ first: SAMPLE_SIZE, signal })
    ]);
    shop = {
      name: fallbackName(connection),
      currency: products.nodes.find((p) => p.priceRange?.minVariantPrice?.currencyCode)?.priceRange.minVariantPrice.currencyCode ?? null,
      products: products.nodes.map((p) => ({
        id: p.id,
        handle: p.handle,
        title: line(p.title) ?? p.handle,
        price: p.priceRange?.minVariantPrice ?? null,
        imageUrl: p.featuredImage?.url ?? null
      })),
      collections: collections.nodes.map((c) => ({ id: c.id, handle: c.handle, title: line(c.title) ?? c.handle })),
      moreProducts: products.pageInfo.hasNextPage,
      moreCollections: collections.pageInfo.hasNextPage
    };
  } catch (e) {
    return failed(e);
  }

  // The private token reads a product too: the website's server endpoints sign in with it.
  if (opts.privateToken !== undefined) {
    try {
      await createServerStorefrontClient(connection, { ...transportOptions, privateToken: opts.privateToken }).listProducts({
        first: 1,
        signal
      });
    } catch (e) {
      return failed(e, true);
    }
  }

  // A live store read with its public token is asked once without it too, at the same time as its name: a store that
  // still has its password page turns that away, and its checkout opens the same page until it launches (#3551).
  const locked =
    connection.mode === 'live' && connection.publicToken
      ? passwordProtected(connection, { ...transportOptions, timeoutMs: Math.min(PROBE_TIMEOUT, opts.timeoutMs ?? PROBE_TIMEOUT) }, signal)
      : Promise.resolve(false);

  // The store's own name and currency, when Shopify says them: a store that answered the catalogue is working either way.
  try {
    const auth: StorefrontAuth = connection.publicToken ? { kind: 'public', token: connection.publicToken } : { kind: 'tokenless' };
    const market = connection.market ? { country: connection.market.country, language: connection.market.language } : {};
    const data = await storefrontTransport(connection, auth, { ...transportOptions, retries: 0 })<{
      shop?: { name?: unknown };
      localization?: { country?: { currency?: { isoCode?: unknown } } };
    }>({ document: SHOP_IDENTITY_QUERY, variables: market, mutation: false, signal });
    shop.name = line(data?.shop?.name) ?? shop.name;
    const currency = data?.localization?.country?.currency?.isoCode;
    if (typeof currency === 'string' && /^[A-Z]{3}$/.test(currency)) shop.currency = currency;
  } catch {
    if (signal?.aborted) return { ok: false, message: 'The test was stopped.', canceled: true };
  }
  const notice = await locked;
  if (signal?.aborted) return { ok: false, message: 'The test was stopped.', canceled: true };
  return {
    ok: true,
    check: { ...catalogueCheck(connection.mode, shop), ...(notice ? { checkoutNotice: CHECKOUT_LOCKED_NOTICE } : {}), checkedAt: now() }
  };
}

/** How long the tokenless question of a store read with its token may take: it only adds a note. */
const PROBE_TIMEOUT = 2_000;

/**
 * Whether a live store answers a request without a token "Online Store channel is locked.": its online store still has
 * its password page. Anything else (an answer, a refusal, no answer) says nothing of it. Never throws.
 */
async function passwordProtected(
  connection: ShopifyConnection,
  options: StorefrontTransportOptions,
  signal?: AbortSignal
): Promise<boolean> {
  try {
    await storefrontTransport(
      connection,
      { kind: 'tokenless' },
      { ...options, retries: 0 }
    )({ document: SHOP_IDENTITY_QUERY, variables: {}, mutation: false, signal });
    return false;
  } catch (e) {
    return e instanceof StorefrontError && e.kind === 'storefront-locked';
  }
}

/**
 * The connection a draft from the editor makes, beside `now` (the site's connection, if any), or why it cannot make
 * one. The same store (address and mode) keeps its connection ID, so what components chose from it stays theirs, and
 * with no public token pasted keeps the one it has; any other store takes a new ID, so nothing a component chose
 * before is taken for this one's. A saved ID that is not one a connection can have is never kept. The market prices
 * are asked in stays the site's, whichever store it sells from.
 */
export function draftShopifyConnection(
  now: ShopifyConnection | undefined,
  draft: unknown,
  newId: () => string = () => `shop-${randomBytes(5).toString('hex')}`
): { connection: ShopifyConnection } | { message: string } {
  const d = (draft && typeof draft === 'object' ? draft : {}) as Partial<Record<keyof ShopifyDraft, unknown>>;
  if (d.mode !== 'mock' && d.mode !== 'live') return { message: 'Choose a demo store, or your own store.' };
  const domain =
    d.mode === 'mock'
      ? MOCK_SHOP_STORES.some((m) => m.domain === d.shopDomain)
        ? (d.shopDomain as string)
        : null
      : parseShopDomain(d.shopDomain);
  if (!domain || shopDomainMode(domain) !== d.mode)
    return {
      message:
        d.mode === 'mock'
          ? 'Choose one of the demo stores.'
          : 'Enter the store’s permanent address, as your-store.myshopify.com (Shopify admin > Settings > Domains).'
    };
  const token = typeof d.publicToken === 'string' ? d.publicToken.trim() : '';
  if (d.mode === 'mock' && token) return { message: 'A demo store takes no token.' };
  if (token) {
    const wrong = publicTokenProblem(token, d.mode);
    if (wrong === 'private')
      return {
        message:
          'That is a private or Admin API token, which must never be in the project. Paste the Headless storefront’s public access token here; a private token goes with the server endpoints.'
      };
    if (wrong)
      return { message: `That is not a Storefront API public access token (32 letters and digits): copy it from ${SHOPIFY_TOKENS_PATH}.` };
  }
  const same = !!now && now.mode === d.mode && now.shopDomain === domain;
  const publicToken = token || (same && typeof now!.publicToken === 'string' ? now!.publicToken : '');
  const connection: ShopifyConnection = {
    connectionId: same && isConnectionId(now!.connectionId) ? now!.connectionId : newId(),
    provider: 'shopify',
    mode: d.mode,
    shopDomain: domain,
    apiVersion: SHOPIFY_API_VERSION,
    ...(publicToken ? { publicToken } : {}),
    ...(now?.market ? { market: now.market } : {})
  };
  const problem = shopifyConnectionProblem(connection);
  return problem ? { message: `This store cannot be used: ${problem}` } : { connection };
}

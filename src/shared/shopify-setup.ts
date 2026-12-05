/**
 * Connecting a site to a Shopify store from the editor (#3218): what a test of a store found, as the Shopify section of
 * Site settings shows it. The test itself runs in the main process (main/shopify-connect.ts), which alone sees a private
 * token; what comes back here is only what is safe to show: the state it found, what to do about it, and the store's
 * name, currency and a few of its products and collections. Shared by the editor and the main process; it touches
 * neither the disk nor the network. It is the editor's alone: the website's own library is src/shared/shopify/.
 */
import type { MoneyV2 } from './shopify/money';
import type { ShopifyConnection, ShopifyMode } from './shopify/connection';
import type { StorefrontErrorKind } from './shopify/transport';
import type { EditOperation } from './ops';

/**
 * Whether an operation changes the site's Shopify connection or what its components bind to: the editor's alone, sent
 * only by Site settings > Shopify through the main process, which tests the store first (never by the AI, a live
 * session's guest, or the editor's generic edits).
 */
export const isShopifyOp = (op: Pick<EditOperation, 'type'>): boolean => op.type === 'shopify.connect' || op.type === 'shopify.disconnect' || op.type === 'shopify.remapBinding';

/**
 * Where a site's Shopify connection stands. `validating` while a test runs; `connected-demo` and `connected-live` once
 * a test read a catalogue; `empty-catalog` when the store answered with no products and no collections (its
 * credentials are fine); `invalid-credentials` when Shopify refused the token, or has no store at the address;
 * `offline` when Shopify could not be reached; `degraded` when it answered but could not serve now.
 */
export type ShopifyConnectionState = 'disconnected' | 'validating' | 'connected-demo' | 'connected-live' | 'degraded' | 'invalid-credentials' | 'empty-catalog' | 'offline';

/** What the author can do about a state: each says itself in REMEDIES. */
export type ShopifyRemedy = 'domain' | 'token' | 'private-token' | 'headless-channel' | 'market' | 'network' | 'store-status' | 'retry';

/** Where Shopify admin shows a Headless storefront's tokens, public and private alike. */
export const SHOPIFY_TOKENS_PATH = 'Shopify admin > Sales channels > Headless > your storefront > Storefront API > Manage > Credentials';

/** What each remedy tells the author. */
export const REMEDIES: Record<ShopifyRemedy, string> = {
  domain: 'Check the store’s address: use its permanent your-store.myshopify.com address (Shopify admin > Settings > Domains), not a custom domain.',
  token: `Check the public token: copy the Storefront API public access token from ${SHOPIFY_TOKENS_PATH}, or leave it empty to connect without one.`,
  'private-token': `Check the private token: copy the private access token from ${SHOPIFY_TOKENS_PATH}, or leave it empty.`,
  'headless-channel': 'Publish products and collections to the Headless sales channel: a storefront only sees what is published to its channel.',
  market: 'Check that the store sells in the market the site asks for (Shopify admin > Settings > Markets).',
  network: 'Check this computer’s internet connection, then test the connection again.',
  'store-status': 'The store is paused, frozen or locked: check its plan and status in Shopify admin.',
  retry: 'Shopify could not answer just now: test the connection again in a moment.'
};

/** A product a test read, as the Shopify section shows it. */
export interface ShopifySampleProduct {
  id: string;
  handle: string;
  title: string;
  price: MoneyV2 | null;
  imageUrl: string | null;
}

/** A collection a test read. */
export interface ShopifySampleCollection {
  id: string;
  handle: string;
  title: string;
}

/** The store as a test read it: its name and currency, and the first of its products and collections. */
export interface ShopifyShop {
  /** Its name, or its address when Shopify did not say its name. */
  name: string;
  /** The currency prices are shown in (ISO 4217), when known. */
  currency: string | null;
  products: ShopifySampleProduct[];
  collections: ShopifySampleCollection[];
  /** Whether it has more products, or collections, than those read. */
  moreProducts: boolean;
  moreCollections: boolean;
}

/** What a test of a store found. Never a token. */
export interface ShopifyCheck {
  state: Exclude<ShopifyConnectionState, 'disconnected' | 'validating'>;
  /** What it found, in a sentence. */
  message: string;
  /** What to do about it, most likely first. */
  remedies: ShopifyRemedy[];
  /** The store, when its catalogue could be read. */
  shop?: ShopifyShop;
  /**
   * Said of a store that passed but still has its password page (Shopify answered a request without a token "Online
   * Store channel is locked."): its checkout opens that page until the store launches.
   */
  checkoutNotice?: string;
  /** When it was tested (ISO 8601). */
  checkedAt: string;
}

/** What a passed test says of a store whose online store still has its password page. */
export const CHECKOUT_LOCKED_NOTICE = 'This store still has its password page: until it launches, Check out opens that page, and visitors need the store password to buy.';

/** Whether a state is a working connection the site can sell from: one that read the store's catalogue. */
export const isConnectedState = (state: ShopifyConnectionState): boolean => state === 'connected-demo' || state === 'connected-live';

/**
 * The state a failed test comes to, from the failure's kind (shopify/transport.ts), with what to do about it: a refused
 * token and no store at the address are bad credentials, no answer is being offline, and anything else Shopify answered
 * is the store or Shopify failing for now. `private` says a private token was sent too. Null for a test called off.
 */
export function failureCheck(kind: StorefrontErrorKind | 'unknown', mode: ShopifyMode, opts: { private?: boolean; publicToken?: boolean } = {}): Omit<ShopifyCheck, 'checkedAt'> | null {
  switch (kind) {
    case 'aborted':
      return null;
    case 'timeout':
    case 'network':
      return { state: 'offline', message: 'Shopify could not be reached.', remedies: ['network'] };
    case 'unauthorized': {
      // Mock.shop takes no token, so a refusal there is Shopify failing, not the author's credentials.
      if (mode === 'mock') return { state: 'degraded', message: 'The demo store refused the request.', remedies: ['retry'] };
      const remedies: ShopifyRemedy[] = [];
      if (opts.publicToken) remedies.push('token');
      if (opts.private) remedies.push('private-token');
      remedies.push('headless-channel');
      return { state: 'invalid-credentials', message: opts.publicToken || opts.private ? 'Shopify refused the token.' : 'Shopify refused the request without a token: this store needs its public token.', remedies: opts.publicToken || opts.private ? remedies : ['token', 'headless-channel'] };
    }
    case 'storefront-locked':
      // Only a request without a token meets the password page: the store's public token gets past it.
      if (opts.publicToken || opts.private) return { state: 'invalid-credentials', message: 'The store is password-protected, and Shopify turned away its storefront request.', remedies: ['token'] };
      return { state: 'invalid-credentials', message: 'The store is password-protected: its storefront needs its public token.', remedies: ['token', 'headless-channel'] };
    case 'not-found':
      return mode === 'mock' ? { state: 'degraded', message: 'The demo store did not answer.', remedies: ['retry'] } : { state: 'invalid-credentials', message: 'Shopify has no store at this address.', remedies: ['domain'] };
    case 'shop-unavailable':
      return { state: 'degraded', message: 'The store cannot serve its storefront now.', remedies: ['store-status'] };
    case 'throttled':
      return { state: 'degraded', message: 'Shopify is limiting requests for now.', remedies: ['retry'] };
    case 'security-rejection':
      return { state: 'degraded', message: 'Shopify turned the request away as possibly automated.', remedies: ['retry'] };
    case 'server':
      return { state: 'degraded', message: 'Shopify had a problem answering.', remedies: ['retry'] };
    default:
      return { state: 'degraded', message: 'Shopify’s answer could not be read.', remedies: ['retry'] };
  }
}

/**
 * The state a test that read the catalogue comes to: connected (demo or live) when the store has products or
 * collections, else an empty catalogue, which is not a credentials problem: the store answered, with nothing published
 * to its storefront.
 */
export function catalogueCheck(mode: ShopifyMode, shop: ShopifyShop): Omit<ShopifyCheck, 'checkedAt'> {
  if (!shop.products.length && !shop.collections.length)
    return {
      state: 'empty-catalog',
      message: 'The store answered, but its storefront has no products or collections.',
      remedies: mode === 'live' ? ['headless-channel', 'market'] : ['retry'],
      shop
    };
  return { state: mode === 'mock' ? 'connected-demo' : 'connected-live', message: mode === 'mock' ? `Connected to the ${shop.name} demo store.` : `Connected to ${shop.name}.`, remedies: [], shop };
}

// ---------------------------------------------------------------------------
// The server endpoints Site settings > Shopify installs in a site with a server
// ---------------------------------------------------------------------------

/** The server's environment variables the endpoints read: the store's address, and its private token when it has one. */
export const SHOPIFY_DOMAIN_ENV = 'SHOPIFY_STORE_DOMAIN';
export const SHOPIFY_PRIVATE_TOKEN_ENV = 'SHOPIFY_STOREFRONT_PRIVATE_TOKEN';
export const SHOPIFY_ENV_NAMES: readonly string[] = [SHOPIFY_DOMAIN_ENV, SHOPIFY_PRIVATE_TOKEN_ENV];

/** Each endpoint: its route, the handler of shared/shopify/proxy.server.ts it hands to, and the method it answers. */
export const SHOPIFY_ENDPOINTS = [
  { route: '/api/shopify/products', handler: 'products', method: 'GET', does: 'a page of the store’s products (?first=20&after=<cursor>)' },
  { route: '/api/shopify/product', handler: 'product', method: 'GET', does: 'one product, by ?handle= or ?id=' },
  { route: '/api/shopify/cart', handler: 'cart', method: 'POST', does: 'the visitor’s cart: { "action": "get" | "add" | "update" | "remove", … }' }
] as const;

/** Where an endpoint's file is. */
export const shopifyEndpointFile = (route: string): string => `src/routes${route}/+server.ts`;

/** The text an endpoint is installed with. Its own file, the site's: one changed since is never replaced or removed. */
export function shopifyEndpointText(endpoint: (typeof SHOPIFY_ENDPOINTS)[number]): string {
  return `import { ${SHOPIFY_DOMAIN_ENV}, ${SHOPIFY_PRIVATE_TOKEN_ENV} } from '$app/env/private';
import { SHOPIFY_CONNECTION } from '#lib/siteorigin/shopify-store';
import { shopifyProxy } from '#lib/siteorigin/shopify/proxy.server';

// ${endpoint.method} ${endpoint.route}: ${endpoint.does}.
// Installed by Site settings > Shopify. It asks the store the site is connected to, signing in with the store's private
// token from the server's environment (${SHOPIFY_PRIVATE_TOKEN_ENV}) when it is set, and answers only while
// ${SHOPIFY_DOMAIN_ENV} names that store. See src/lib/siteorigin/shopify/proxy.server.ts.
export const prerender = false;

export const ${endpoint.method} = shopifyProxy(SHOPIFY_CONNECTION, { domain: ${SHOPIFY_DOMAIN_ENV}, privateToken: ${SHOPIFY_PRIVATE_TOKEN_ENV} }).${endpoint.handler};
`;
}

/** Where each endpoint stands on disk: installed as it was written, changed since, or not there. */
export interface ShopifyEndpointsState {
  installed: string[];
  changed: string[];
  missing: string[];
  /** Whether `.env` gives each variable a value here. Never the value. */
  local: Record<string, boolean>;
  /** The store `.env` names for the endpoints (an address, never a secret), or null. */
  domain: string | null;
  /** Whether both variables the endpoints read are declared: an install that stopped partway may have declared one. */
  declared: boolean;
}

/** What installing the endpoints, or taking them away, came to. */
export type ShopifyEndpointsResult = { ok: true; files: string[]; message?: string } | { ok: false; message: string };

// ---------------------------------------------------------------------------
// Delivering the website of a site connected to a demo store
// ---------------------------------------------------------------------------

/**
 * Why the website of a site connected to `connection` cannot be delivered (exported, published, pushed) now, or null:
 * a Mock.shop demo store's products are samples and its checkout is not real, so its website goes out only once the
 * author has chosen to deliver a demo of that very connection (`demoFor`, its connection ID), and every page of it then
 * says it is a demo (generator, SHOPIFY_DEMO_NOTE).
 */
export function shopifyDeliveryStop(connection: { mode?: unknown; connectionId?: unknown } | undefined, demoFor: string | null): string | null {
  if (!connection || connection.mode !== 'mock') return null;
  if (demoFor !== null && demoFor === connection.connectionId) return null;
  return 'This site sells from a Mock.shop demo store, whose products are samples and whose checkout is not real, so its website is not delivered as a shop. Connect your Shopify store in Site settings > Shopify, or turn on Allow publishing a demo website there to deliver one labeled as a demo.';
}

// ---------------------------------------------------------------------------
// What the editor asks the main process, and what it answers
// ---------------------------------------------------------------------------

/** A store as the author chose it in Site settings > Shopify: a demo store, or a live store's address and public token. */
export interface ShopifyDraft {
  mode: ShopifyMode;
  /** For a live store, as the author typed or pasted it; for a demo store, one of MOCK_SHOP_STORES. */
  shopDomain: string;
  /** A live store's public Storefront token; empty or absent: none. */
  publicToken?: string;
}

/** What a test came to: what it found, or why the store could not be tested at all. Never a token. */
/** A Shopify action that did not happen: why, what a test found when one ran, and whether Stop ended it. */
export type ShopifyFailure = { ok: false; message: string; check?: ShopifyCheck; canceled?: boolean };

export type ShopifyTestOutcome = { ok: true; check: ShopifyCheck } | ShopifyFailure;

/** What Site settings > Shopify shows beside the connection, from the main process. */
export interface ShopifyStatus {
  /** The endpoints on disk, while the site runs as a server in Developer mode; null otherwise. */
  endpoints: ShopifyEndpointsState | null;
  /** Whether the author allowed a demo website of the connection as it is now, in this opening of the project. */
  demoAllowed: boolean;
}

/** What a save, a disconnection or a choice made again came to. */
export type ShopifyChange = { ok: true; revision: number; message?: string } | ShopifyFailure;

/**
 * What a save came to: the connection saved and what its test found. A draft for the same store with no public token
 * pasted keeps the token the site has.
 */
export type ShopifySaved = { ok: true; revision: number; check: ShopifyCheck; connection: ShopifyConnection; message?: string } | ShopifyFailure;

/** What installing the endpoints, or replacing their private token, came to: what a test with the token found. */
export type ShopifyEndpointsChange = { ok: true; files?: string[]; check?: ShopifyCheck } | ShopifyFailure;

/** One product or collection of the store, to choose in place of one a component names from another store. */
export interface ShopifyChoice {
  id: string;
  handle: string;
  title: string;
}

/** The link to a live store's admin, or null for a demo store or an address that is not a store's. */
export function shopifyAdminUrl(connection: Pick<ShopifyConnection, 'mode' | 'shopDomain'> | undefined): string | null {
  if (!connection || connection.mode !== 'live' || !connection.shopDomain.endsWith('.myshopify.com')) return null;
  return `https://admin.shopify.com/store/${connection.shopDomain.slice(0, -'.myshopify.com'.length)}`;
}

/** Where a new Shopify store is made. */
export const SHOPIFY_CREATE_STORE_URL = 'https://www.shopify.com/free-trial';

// ---------------------------------------------------------------------------
// The assistant's Shopify tools (#3222)
// ---------------------------------------------------------------------------

/**
 * The one batch an assistant's Shopify tool may write, given by the tool once the main process tested the demo store
 * or read the product or collection from the connected store: never by the model. `connect`: the one Mock.shop demo
 * connection tested, over the connection the site had then (`base`, its ID; null for none). `bind`: the one binding
 * looked up, put in one placement's property.
 */
export type ShopifyWriteGrant = { kind: 'connect'; connection: ShopifyConnection; base: string | null } | { kind: 'bind'; binding: { kind: 'product' | 'collection'; connectionId: string; id: string; handle: string } };

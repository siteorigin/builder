/**
 * The Storefront API client for a server that holds the store's private token (#3217): a SvelteKit server route or
 * loader of the website, or the editor's own process. SvelteKit never lets a `.server` module into a browser's code,
 * and the client refuses to start in one anyway, so the token stays on the server. Pass it from the server's
 * environment (SHOPIFY_STOREFRONT_PRIVATE_TOKEN), never from the project, and with each buyer's request pass the
 * buyer's IP address as the server itself saw it (never as the buyer's own request claims it), which Shopify uses to
 * tell buyers from bots.
 *
 * This file is copied into the website as it is (src/lib/siteorigin/shopify/), so it imports nothing outside its folder.
 */
import type { ShopifyConnection } from './connection';
import { storefrontClient, type StorefrontClient, type StorefrontClientOptions } from './client';
import { storefrontTransport } from './transport';

export interface ServerStorefrontClientOptions extends StorefrontClientOptions {
  /** The store's private Storefront token. */
  privateToken: string;
  /** The buyer's IP address, as the server saw the request that this one serves. */
  buyerIp?: string;
}

/**
 * A client that signs in with a live store's private token. Throws in a browser, for a Mock.shop connection (which
 * takes no private token) and for a connection that cannot be used.
 */
export function createServerStorefrontClient(connection: ShopifyConnection, options: ServerStorefrontClientOptions): StorefrontClient {
  const { privateToken, buyerIp, ...rest } = options;
  return storefrontClient(
    storefrontTransport(connection, { kind: 'private', token: privateToken, buyerIp }, rest),
    rest.market ?? connection.market
  );
}

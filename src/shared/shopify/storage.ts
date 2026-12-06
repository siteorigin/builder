/**
 * What the website keeps of a store's in a visitor's browser (#3218): a cart, answers kept to show again. Each is kept
 * under a key naming the store's connection and address, so what was kept for one store is never read for another:
 * once a site's demo store is switched for its live store (which always gets a new connection ID), a cart started in
 * the demo is never taken for one of the live store's. `forgetOtherStores` clears what other stores left behind.
 *
 * This file is copied into the website as it is (src/lib/siteorigin/shopify/), so it imports nothing outside its folder.
 */
import type { ShopifyConnection } from './connection';

/** The start of every key the website keeps a store's things under. */
export const SHOPIFY_STORAGE_PREFIX = 'siteorigin:shopify:';

/** The part of a key that names one store: its connection ID and address. */
export const shopifyStorageScope = (connection: Pick<ShopifyConnection, 'connectionId' | 'shopDomain'>): string =>
  `${SHOPIFY_STORAGE_PREFIX}${connection.connectionId}@${connection.shopDomain}:`;

/** The key `name` (`cart`, `catalogue`) is kept under for `connection`'s store. */
export const shopifyStorageKey = (connection: Pick<ShopifyConnection, 'connectionId' | 'shopDomain'>, name: string): string =>
  `${shopifyStorageScope(connection)}${name}`;

/** The storage a browser offers (localStorage, sessionStorage), as far as this reads it. */
export type KeyedStorage = Pick<Storage, 'length' | 'key' | 'removeItem'>;

/**
 * Remove what any other store left in `storage`: every key the website keeps a store's things under that does not name
 * `connection`'s store. Nothing else is touched. Says how many keys went.
 */
export function forgetOtherStores(storage: KeyedStorage, connection: Pick<ShopifyConnection, 'connectionId' | 'shopDomain'>): number {
  const own = shopifyStorageScope(connection);
  const other: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key !== null && key.startsWith(SHOPIFY_STORAGE_PREFIX) && !key.startsWith(own)) other.push(key);
  }
  for (const key of other) storage.removeItem(key);
  return other.length;
}

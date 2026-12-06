/**
 * Shopify's global IDs (`gid://shopify/Product/8123456789`). They are opaque: kept, compared and sent back exactly as
 * Shopify gave them, never read as numbers or rebuilt from parts. A cart's ID carries its secret key after a `?`
 * (`gid://shopify/Cart/Z2NwLXVz…?key=…`), and a cart line's names its cart the same way, so nothing here drops the part
 * after the type and resource.
 *
 * This file is copied into the website as it is (src/lib/siteorigin/shopify/), so it imports nothing outside its folder.
 */

/** The types of resource the website's Storefront requests name by ID. */
export type ShopifyGidType =
  'Product' | 'ProductVariant' | 'Collection' | 'Cart' | 'CartLine' | 'ProductImage' | 'MediaImage' | 'Page' | 'Article';

const GID = /^gid:\/\/shopify\/([A-Za-z][A-Za-z0-9]{0,63})\/([^\s/][^\s]*)$/;
const MAX_GID = 1024;

/** Whether `value` is a Shopify global ID, and, given a type, one of that type. */
export function isShopifyGid(value: unknown, type?: ShopifyGidType): value is string {
  if (typeof value !== 'string' || value.length > MAX_GID || /[\u0000-\u001f\u007f]/.test(value)) return false;
  const m = GID.exec(value);
  return !!m && (type === undefined || m[1] === type);
}

/** A global ID's resource type (`Product`), or null when it is not one. */
export function shopifyGidType(value: unknown): string | null {
  return isShopifyGid(value) ? GID.exec(value)![1] : null;
}

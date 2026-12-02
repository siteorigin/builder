/**
 * The addresses of the storefront (#3219): where a product, a collection and the shop's own pages are in the website.
 * The generator writes a route for each (src/generator/storefront.ts), and the same functions name them in the pages'
 * links, canonical addresses, breadcrumbs and sitemap, so they never disagree.
 *
 * This file is copied into the website as it is (src/lib/siteorigin/storefront/), beside the Shopify library it imports.
 */
import { isShopifyHandle } from '../shopify/connection';

/** The shop's own pages, by name: a page the author made at one of these addresses takes its place. */
export const STOREFRONT_PAGES = Object.freeze({ shop: '/shop/', search: '/search/', cart: '/cart/' });
export type StorefrontPage = keyof typeof STOREFRONT_PAGES;

/** The kinds of catalogue page, each with one template and one address pattern. */
export type CatalogueKind = 'product' | 'collection';

/** The first part of each kind's address. */
export const CATALOGUE_FOLDERS: Readonly<Record<CatalogueKind, string>> = Object.freeze({ product: 'products', collection: 'collections' });

/** A product's or collection's address in the website, its handle escaped once; null for what is no handle. */
export function cataloguePath(kind: CatalogueKind, handle: unknown): string | null {
  return isShopifyHandle(handle) ? `/${CATALOGUE_FOLDERS[kind]}/${encodeURIComponent(handle)}/` : null;
}

/** What a link to an address of the storefront keeps (see storefrontPath), or null for an address that is none. */
export function storefrontTarget(path: string): string | null {
  const at = path.replace(/^\/+|\/+$/g, '');
  return storefrontPath(at) ? at : null;
}

/**
 * The storefront address `target` names, as a link keeps it (LinkValue of type `storefront`): `shop`, `search` or
 * `cart`, or `products/{handle}` or `collections/{handle}`. Null for anything else.
 */
export function storefrontPath(target: unknown): string | null {
  if (typeof target !== 'string') return null;
  if (Object.hasOwn(STOREFRONT_PAGES, target)) return STOREFRONT_PAGES[target as StorefrontPage];
  const [folder, handle, ...more] = target.split('/');
  if (more.length) return null;
  const kind = (Object.keys(CATALOGUE_FOLDERS) as CatalogueKind[]).find((k) => CATALOGUE_FOLDERS[k] === folder);
  return kind ? cataloguePath(kind, handle) : null;
}

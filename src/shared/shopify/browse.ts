/**
 * How a visitor is browsing a collection: its sort, the filters chosen and how many products are shown, and how the
 * page's address keeps it, so coming back from a product (or opening a copied address) shows the same list (#3220).
 * Filters are Shopify's own (`FilterValue.input`), counted and applied by Shopify over the whole collection, never
 * worked out from the products already read.
 *
 * This file is copied into the website as it is (src/lib/siteorigin/shopify/), so it imports nothing outside its folder.
 */
import type { CollectionProductSortKey, ProductFilter } from './operations';

/** The orders a visitor can choose. */
export const PRODUCT_SORTS = ['featured', 'best-selling', 'newest', 'price-up', 'price-down', 'title-up', 'title-down'] as const;
export type ProductSort = (typeof PRODUCT_SORTS)[number];

/** How Shopify is asked for each. */
export const COLLECTION_SORTS: Readonly<Record<ProductSort, { sortKey: CollectionProductSortKey; reverse: boolean }>> = Object.freeze({
  featured: { sortKey: 'COLLECTION_DEFAULT', reverse: false },
  'best-selling': { sortKey: 'BEST_SELLING', reverse: false },
  newest: { sortKey: 'CREATED', reverse: true },
  'price-up': { sortKey: 'PRICE', reverse: false },
  'price-down': { sortKey: 'PRICE', reverse: true },
  'title-up': { sortKey: 'TITLE', reverse: false },
  'title-down': { sortKey: 'TITLE', reverse: true }
});

export const isProductSort = (v: unknown): v is ProductSort => typeof v === 'string' && (PRODUCT_SORTS as readonly string[]).includes(v);

/** A visitor's view of a collection. `filters` holds each chosen filter's input, as JSON text; `shown` how many products are asked for at once. */
export interface BrowseView {
  sort: ProductSort;
  filters: string[];
  shown: number;
}

/** The most products one request reads, and so the most an address brings back at once. */
export const MAX_SHOWN = 250;
const MAX_FILTERS = 25;
const MAX_FILTER_TEXT = 500;
/** What a filter can name (Shopify's ProductFilter input): an address holding anything else is ignored, not sent. */
const FILTER_KEYS = new Set(['available', 'category', 'price', 'productMetafield', 'productType', 'productVendor', 'tag', 'taxonomyMetafield', 'variantMetafield', 'variantOption']);

/** A filter's input as Shopify takes it, or null when the text is not one. */
export function readFilter(text: unknown): ProductFilter | null {
  if (typeof text !== 'string' || text.length > MAX_FILTER_TEXT) return null;
  try {
    const v: unknown = JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const keys = Object.keys(v);
    return keys.length === 1 && FILTER_KEYS.has(keys[0]) ? (v as ProductFilter) : null;
  } catch {
    return null;
  }
}

/** A price filter's input for bounds as typed (either may be empty), or null when they are no range. */
export function priceFilter(min: string, max: string): string | null {
  const read = (s: string) => (/^\d{1,9}(?:\.\d{1,2})?$/.test(s.trim()) ? Number(s.trim()) : s.trim() === '' ? undefined : NaN);
  const [a, b] = [read(min), read(max)];
  if (Number.isNaN(a) || Number.isNaN(b) || (a === undefined && b === undefined) || (a !== undefined && b !== undefined && a > b)) return null;
  return JSON.stringify({ price: { ...(a === undefined ? {} : { min: a }), ...(b === undefined ? {} : { max: b }) } });
}

/** Whether a chosen filter is a price range, of which there is one at a time. */
export const isPriceFilter = (text: string): boolean => {
  const f = readFilter(text);
  return !!f && Object.hasOwn(f, 'price');
};

/** The view an address holds for the collection `key` names (its handle), each part left at `start`'s when it holds none it can use. */
export function readView(params: URLSearchParams, key: string, start: BrowseView): BrowseView {
  const sort = params.get(`${key}.sort`);
  const shown = Number(params.get(`${key}.show`));
  const filters = [...new Set(params.getAll(`${key}.filter`))].filter((f) => readFilter(f)).slice(0, MAX_FILTERS);
  return {
    sort: isProductSort(sort) ? sort : start.sort,
    filters,
    shown: Number.isInteger(shown) && shown > start.shown ? Math.min(shown, MAX_SHOWN) : start.shown
  };
}

/** `url` with the view written into it, what is as `start` left out, and every other part of the address as it was. */
export function writeView(url: URL, key: string, view: BrowseView, start: BrowseView): URL {
  const out = new URL(url);
  for (const name of ['sort', 'show', 'filter']) out.searchParams.delete(`${key}.${name}`);
  if (view.sort !== start.sort) out.searchParams.set(`${key}.sort`, view.sort);
  if (view.shown > start.shown) out.searchParams.set(`${key}.show`, String(Math.min(view.shown, MAX_SHOWN)));
  for (const f of view.filters) out.searchParams.append(`${key}.filter`, f);
  return out;
}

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

/** The most products an address brings back at once, in requests of at most 250. */
export const MAX_SHOWN = 1000;
/** The most filters a view holds: chosen, written into the address and read from it alike. */
export const MAX_FILTERS = 25;
const MAX_FILTER_TEXT = 500;
/** Text of a filter's own. */
const words = (v: unknown): boolean => typeof v === 'string' && v.length > 0 && v.length <= 255;
/** An object with these keys and no others, each text. */
const texts =
  (...keys: string[]) =>
  (v: unknown): boolean =>
    !!v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Object.keys(v).length === keys.length &&
    keys.every((k) => Object.hasOwn(v, k) && words((v as Record<string, unknown>)[k]));
const amount = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v >= 0;
/** What a filter can be (Shopify's ProductFilter input), by its one key: an address holding anything else is ignored, not sent. */
const FILTERS: Readonly<Record<string, (v: unknown) => boolean>> = {
  available: (v) => typeof v === 'boolean',
  category: texts('id'),
  price: (v) =>
    !!v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Object.keys(v).length > 0 &&
    Object.entries(v).every(([k, n]) => (k === 'min' || k === 'max') && amount(n)),
  productMetafield: texts('namespace', 'key', 'value'),
  productType: words,
  productVendor: words,
  tag: words,
  taxonomyMetafield: texts('namespace', 'key', 'value'),
  variantMetafield: texts('namespace', 'key', 'value'),
  variantOption: texts('name', 'value')
};

/** A filter's input as Shopify takes it, or null when the text is not one. */
export function readFilter(text: unknown): ProductFilter | null {
  if (typeof text !== 'string' || text.length > MAX_FILTER_TEXT) return null;
  try {
    const v: unknown = JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const [key, ...others] = Object.keys(v);
    return key !== undefined && !others.length && Object.hasOwn(FILTERS, key) && FILTERS[key]((v as Record<string, unknown>)[key])
      ? (v as ProductFilter)
      : null;
  } catch {
    return null;
  }
}

/** A price filter's input for bounds as typed (either may be empty), or null when they are no range. */
export function priceFilter(min: string, max: string): string | null {
  const read = (s: string) => (/^\d{1,9}(?:\.\d{1,2})?$/.test(s.trim()) ? Number(s.trim()) : s.trim() === '' ? undefined : NaN);
  const [a, b] = [read(min), read(max)];
  if (Number.isNaN(a) || Number.isNaN(b) || (a === undefined && b === undefined) || (a !== undefined && b !== undefined && a > b))
    return null;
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

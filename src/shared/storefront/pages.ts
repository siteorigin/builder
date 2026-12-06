/**
 * What the storefront's pages hold and say (#3219): the catalogue answer each is made from, the values its template
 * shows, and what it tells search engines and link previews. A server's page and a static website's read the same
 * functions, so a price, a title and the structured data never disagree, whichever made the page.
 *
 * Everything here comes from what Shopify answered: a price is the variant's own, and a product with no variant in the
 * answer has no offer, rather than a made-up one.
 *
 * This file is copied into the website as it is (src/lib/siteorigin/storefront/), beside the Shopify library it imports.
 */
import type { StorefrontClient } from '../shopify/client';
import { compareMoney, formatMoney, isMoney, isSalePrice, type MoneyV2 } from '../shopify/money';
import type {
  Collection,
  CollectionSummary,
  Page,
  Product,
  ProductSummary,
  ProductVariant,
  SearchResults,
  ShopifyImage
} from '../shopify/operations';
import { crawlerPathMatches } from './crawler-paths';
import { shownDescription } from './description';
import { cataloguePath, STOREFRONT_PAGES, storefrontPath } from './routes';

/** What a storefront page is made from, as its `data.storefront`: only what visitors may see. */
export type StorefrontData =
  | { kind: 'product'; product: Product }
  | { kind: 'collection'; collection: Collection }
  | { kind: 'shop'; products: Page<ProductSummary>; collections: CollectionSummary[] }
  | { kind: 'search'; query: string; results: SearchResults | null };

/** The products a list shows at once. */
export const PAGE_PRODUCTS = 24;
const PAGE_COLLECTIONS = 24;

export interface ListRequest {
  after?: string | null;
  signal?: AbortSignal;
}

/** A product's page, or null when the store has none published by that handle. */
export async function loadProduct(client: StorefrontClient, handle: string, { signal }: ListRequest = {}): Promise<StorefrontData | null> {
  const product = await client.getProduct({ handle, signal });
  return product && { kind: 'product', product };
}

/** A collection's page with one page of its products, or null when the store has none published by that handle. */
export async function loadCollection(
  client: StorefrontClient,
  handle: string,
  { after, signal }: ListRequest = {}
): Promise<StorefrontData | null> {
  const collection = await client.getCollection({ handle, first: PAGE_PRODUCTS, after, signal });
  return collection && { kind: 'collection', collection };
}

/** The shop's own page: the store's products, with its collections above the first of them. */
export async function loadShop(client: StorefrontClient, { after, signal }: ListRequest = {}): Promise<StorefrontData> {
  const [products, collections] = await Promise.all([
    client.listProducts({ first: PAGE_PRODUCTS, after, signal }),
    after ? null : client.listCollections({ first: PAGE_COLLECTIONS, signal })
  ]);
  return { kind: 'shop', products, collections: collections?.nodes ?? [] };
}

/** The products matching `query`, as the visitor typed it; none are asked for while it is empty. */
export async function loadSearch(client: StorefrontClient, query: string, { after, signal }: ListRequest = {}): Promise<StorefrontData> {
  const words = query.trim().slice(0, 200);
  return {
    kind: 'search',
    query: words,
    results: words ? await client.search({ query: words, first: PAGE_PRODUCTS, after, signal }) : null
  };
}

/** The site as the storefront's pages speak of it. */
export interface StorefrontSite {
  name: string;
  description: string;
  /** The public address, its sub-path included, with no slash at its end; null while the site has none. */
  url: string | null;
  /** The site's sharing image's public address, for a page without a picture of its own. */
  image: string | null;
  /** The BCP 47 tag prices are written in, the same on the server as in the browser. */
  locale: string;
  noindex: boolean;
}

/** The words the pages say on their own, in the page's language (runtime/visitor-text.js). */
export interface StorefrontWords {
  home: string;
  storeShop: string;
  storeInStock: string;
  storeSoldOut: string;
  storeFrom: string;
  storeWas: string;
  storeEmpty: string;
  storeMore: string;
  searchButton: string;
}

export interface ShownImage {
  src: string;
  alt: string;
  width?: number;
  height?: number;
}

/** An image as the website's Image shows it, or null for none. */
export function shownImage(image: ShopifyImage | null | undefined, alt: string): ShownImage | null {
  if (!image?.url || !/^https:\/\//i.test(image.url)) return null;
  return {
    src: image.url,
    alt: image.altText?.trim() || alt,
    ...(image.width && image.height ? { width: image.width, height: image.height } : {})
  };
}

const price = (money: MoneyV2 | null | undefined, locale: string) => (isMoney(money) ? formatMoney(money, locale) : '');

/** A product as a list shows it, its ID naming its row. */
export function productRow(product: ProductSummary, site: Pick<StorefrontSite, 'locale'>, words: StorefrontWords) {
  const { minVariantPrice: low, maxVariantPrice: high } = product.priceRange;
  const varies = isMoney(low) && isMoney(high) && low.currencyCode === high.currencyCode && compareMoney(low, high) !== 0;
  const from = price(low, site.locale);
  return {
    id: product.id,
    title: product.title,
    image: shownImage(product.featuredImage, product.title),
    price: varies ? words.storeFrom.replace('{price}', () => from) : from,
    availability: product.availableForSale ? words.storeInStock : words.storeSoldOut,
    soldOut: !product.availableForSale,
    link: { href: cataloguePath('product', product.handle) ?? STOREFRONT_PAGES.shop }
  };
}

/** The steps from Home to a product or collection, as its breadcrumb and its structured data both name them. */
export function storefrontTrail(data: StorefrontData, words: StorefrontWords): Array<{ name: string; path: string }> {
  const steps = [
    { name: words.home, path: '/' },
    { name: words.storeShop, path: STOREFRONT_PAGES.shop }
  ];
  if (data.kind === 'search') steps.push({ name: words.searchButton, path: STOREFRONT_PAGES.search });
  if (data.kind === 'product') steps.push({ name: data.product.title, path: cataloguePath('product', data.product.handle)! });
  if (data.kind === 'collection') steps.push({ name: data.collection.title, path: cataloguePath('collection', data.collection.handle)! });
  return steps;
}

/** The breadcrumb's links: every step but the page itself. */
const crumbs = (data: StorefrontData, words: StorefrontWords) =>
  storefrontTrail(data, words)
    .slice(0, -1)
    .map((step, i) => ({ id: `step-${i}`, label: step.name, link: { href: step.path } }));

/** What the Product template's properties show of a product: its selected variant's price and availability, and its description as the merchant wrote it. */
export function productProps(data: Extract<StorefrontData, { kind: 'product' }>, site: StorefrontSite, words: StorefrontWords) {
  const { product } = data;
  const variant = product.selectedOrFirstAvailableVariant;
  const now = variant?.price ?? product.priceRange.minVariantPrice;
  const available = variant ? variant.availableForSale : product.availableForSale;
  return {
    trail: crumbs(data, words),
    title: product.title,
    vendor: product.vendor ?? '',
    image: shownImage(variant?.image ?? product.featuredImage, product.title),
    price: price(now, site.locale),
    compareAtPrice: isSalePrice(now, variant?.compareAtPrice)
      ? words.storeWas.replace('{price}', () => price(variant!.compareAtPrice, site.locale))
      : '',
    availability: available ? words.storeInStock : words.storeSoldOut,
    soldOut: !available,
    description: shownDescription(product.descriptionHtml, product.description)
  };
}

/** Where the next products of a list are, its own address with the cursor they start at; null on the last page. */
export const nextLink = (path: string, page: Page<unknown>, query = ''): { href: string } | null =>
  page.pageInfo.hasNextPage && page.pageInfo.endCursor
    ? { href: `${path}?${new URLSearchParams({ ...(query ? { q: query } : {}), after: page.pageInfo.endCursor })}` }
    : null;

/** What the Collection template's properties show of a collection and its page of products. */
export function collectionProps(data: Extract<StorefrontData, { kind: 'collection' }>, site: StorefrontSite, words: StorefrontWords) {
  const { collection } = data;
  const rows = collection.products.nodes.map((p) => productRow(p, site, words));
  return {
    trail: crumbs(data, words),
    title: collection.title,
    description: shownDescription(collection.descriptionHtml, collection.description),
    image: shownImage(collection.image, collection.title),
    products: rows,
    emptyText: rows.length ? '' : words.storeEmpty,
    moreLabel: words.storeMore,
    moreLink: nextLink(cataloguePath('collection', collection.handle)!, collection.products)
  };
}

export interface StorefrontHead {
  title: string;
  description: string;
  /** The page's one address on the site's own domain; null while the site has no public address. */
  canonical: string | null;
  type: 'product' | 'website';
  image: string | null;
  imageAlt: string;
  noindex: boolean;
  /** The structured data, as the text of a JSON-LD script, or null. */
  graph: string | null;
}

/** Each variant the answer holds, once. */
function variantsOf(product: Product): ProductVariant[] {
  const all = [
    ...(product.variants?.nodes ?? []),
    ...(product.selectedOrFirstAvailableVariant ? [product.selectedOrFirstAvailableVariant] : [])
  ];
  return [...new Map(all.map((v) => [v.id, v])).values()];
}

/** A product as search engines read it, with an offer for each variant, at its price now. */
function productGraph(product: Product, canonical: string | null) {
  const offers = variantsOf(product)
    .filter((v) => isMoney(v.price))
    .map((v) => ({
      '@type': 'Offer',
      ...(v.title && v.title !== 'Default Title' ? { name: v.title } : {}),
      price: v.price.amount,
      priceCurrency: v.price.currencyCode,
      availability: `https://schema.org/${v.availableForSale ? 'InStock' : 'OutOfStock'}`,
      ...(canonical ? { url: canonical } : {})
    }));
  const images = [
    ...new Set([product.featuredImage, ...(product.images?.nodes ?? [])].flatMap((i) => (shownImage(i, '') ? [i!.url] : [])))
  ].slice(0, 8);
  return {
    '@type': 'Product',
    ...(canonical ? { '@id': `${canonical}#product`, url: canonical } : {}),
    name: product.title,
    ...(product.description?.trim() ? { description: product.description.trim() } : {}),
    ...(images.length ? { image: images } : {}),
    ...(product.vendor?.trim() ? { brand: { '@type': 'Brand', name: product.vendor.trim() } } : {}),
    ...(offers.length ? { offers: offers.length === 1 ? offers[0] : offers } : {})
  };
}

const oneLine = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
/** Text cut where a search result would end it, at a word. */
function summary(text: string, limit = 160): string {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit - 1);
  return `${cut.slice(0, cut.lastIndexOf(' ') > limit / 2 ? cut.lastIndexOf(' ') : cut.length).trimEnd()}…`;
}

/**
 * What a storefront page says about itself: Shopify's own search title and description, then the product's or
 * collection's, then the site's. Its address is the one its handle gives, without a query, so a filtered, paged or
 * variant address names the same page. Null data (a page built while the store did not answer) asks not to be listed;
 * `held` is the title it keeps of a product or collection it cannot show, which it is still named by.
 */
export function storefrontHead(data: StorefrontData | null, site: StorefrontSite, words: StorefrontWords, held = ''): StorefrontHead {
  const subject = data?.kind === 'product' ? data.product : data?.kind === 'collection' ? data.collection : null;
  const name = data?.kind === 'search' ? words.searchButton : words.storeShop;
  const own = oneLine(subject?.seo?.title) || oneLine(subject?.title) || (data ? '' : oneLine(held)) || name;
  const title = site.name && own !== site.name ? `${own} · ${site.name}` : own;
  const description = summary(oneLine(subject?.seo?.description) || oneLine(subject?.description) || oneLine(site.description));
  const path = !data
    ? null
    : data.kind === 'product'
      ? cataloguePath('product', data.product.handle)
      : data.kind === 'collection'
        ? cataloguePath('collection', data.collection.handle)
        : storefrontPath(data.kind);
  const canonical = site.url && path ? site.url + path : null;
  const picture = shownImage(
    data?.kind === 'product'
      ? (data.product.featuredImage ?? data.product.images?.nodes?.[0])
      : data?.kind === 'collection'
        ? data.collection.image
        : null,
    subject?.title ?? ''
  );
  // A search is a visitor's own: never listed.
  const noindex = site.noindex || !data || data.kind === 'search';
  const graph: object[] = [];
  if (data && !noindex) {
    if (data.kind === 'product') graph.push(productGraph(data.product, canonical));
    else if (canonical)
      graph.push({
        '@type': 'CollectionPage',
        '@id': `${canonical}#webpage`,
        url: canonical,
        name: own,
        ...(description ? { description } : {})
      });
    const root = site.url;
    if (root)
      graph.push({
        '@type': 'BreadcrumbList',
        itemListElement: storefrontTrail(data, words).map((step, i) => ({
          '@type': 'ListItem',
          position: i + 1,
          name: step.name,
          item: root + step.path
        }))
      });
  }
  return {
    title,
    description,
    canonical,
    type: data?.kind === 'product' ? 'product' : 'website',
    image: picture?.src ?? site.image,
    imageAlt: picture?.alt ?? '',
    noindex,
    // Written so no text of a product's can end the script it is in.
    graph: graph.length ? JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c') : null
  };
}

/** The catalogue's addresses, for the sitemap: every product, then every collection, each once, at most `limit`. */
export async function catalogueHandles(
  client: StorefrontClient,
  limit: number,
  signal?: AbortSignal
): Promise<{ products: string[]; collections: string[] }> {
  const all = async (list: (after: string | null) => Promise<Page<{ handle: string }>>) => {
    const handles = new Set<string>();
    for (let after: string | null = null; handles.size < limit;) {
      const page = await list(after);
      for (const n of page.nodes) if (handles.size < limit) handles.add(n.handle);
      if (!page.pageInfo.hasNextPage || !page.pageInfo.endCursor || page.pageInfo.endCursor === after) break;
      after = page.pageInfo.endCursor;
    }
    return [...handles];
  };
  const products = await all((after) => client.listProducts({ first: 250, after, signal }));
  const collections = await all((after) => client.listCollections({ first: 250, after, signal }));
  return { products, collections };
}

/**
 * The storefront's sitemap: the shop's page, then each product and collection, at the site's public address, but none
 * robots.txt closes to every crawler (`closed`), and no shop page while the site has a page of its own at /shop/
 * (`ownShop`): the site's sitemap says whether that one is listed.
 */
export function storefrontSitemap(
  url: string,
  handles: { products: readonly string[]; collections: readonly string[] },
  rules: { closed?: readonly string[]; ownShop?: boolean } = {}
): string {
  const open = (path: string) => !(rules.closed ?? []).some((pattern) => crawlerPathMatches(pattern, path));
  const paths = [
    ...(rules.ownShop ? [] : [STOREFRONT_PAGES.shop]),
    ...handles.products.map((h) => cataloguePath('product', h)),
    ...handles.collections.map((h) => cataloguePath('collection', h))
  ];
  const escaped = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/'/g, '&apos;');
  const urls = [...new Set(paths.filter((p): p is string => p !== null && open(p)))].map(
    (p) => `\t<url><loc>${escaped(url + p)}</loc></url>`
  );
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

/**
 * What the Collection template's properties show of any list of products: a collection, the whole shop or the products
 * a search found. One design shows them all, so an edit to it reaches each.
 */
export function listProps(
  data: Exclude<StorefrontData, { kind: 'product' }>,
  site: StorefrontSite,
  words: StorefrontWords & { storeNone: string }
) {
  if (data.kind === 'collection') return collectionProps(data, site, words);
  const page = data.kind === 'shop' ? data.products : data.results;
  const rows = (page?.nodes ?? []).map((p) => productRow(p, site, words));
  const asked = data.kind === 'shop' || !!data.results;
  return {
    trail: crumbs(data, words),
    title: data.kind === 'shop' ? words.storeShop : words.searchButton,
    description: [],
    image: null,
    products: rows,
    emptyText: rows.length || !asked ? '' : data.kind === 'shop' ? words.storeEmpty : words.storeNone.replace('{query}', () => data.query),
    moreLabel: words.storeMore,
    moreLink: page ? nextLink(STOREFRONT_PAGES[data.kind], page, data.kind === 'search' ? data.query : '') : null
  };
}

/**
 * The website's Storefront API client (#3217): the store's catalogue (products, collections, search, suggestions, its
 * countries and languages) and the buyer's cart, typed, for a page in the browser or on the server, the editor's
 * preview and the published website alike. It signs in with the store's public token when the connection has one,
 * and without a token otherwise (Mock.shop, and a live store's tokenless access). A server that holds the store's
 * private token uses client.server.ts instead, which a browser never loads.
 *
 * Every method takes an optional `signal` to cancel it. Queries that fail in a way that can pass are tried again a
 * few times (transport.ts); cart changes are sent once, and what Shopify refused or warned of comes back with the cart
 * rather than as an error, for the cart's owner to show.
 *
 * This file is copied into the website as it is (src/lib/siteorigin/shopify/), so it imports nothing outside its folder.
 */
import { marketProblem, type ShopifyConnection, type ShopifyMarket } from './connection';
import {
  DOCUMENTS,
  MUTATIONS,
  operationName,
  type Cart,
  type CartBuyerIdentityInput,
  type CartInput,
  type CartLineInput,
  type CartLineUpdateInput,
  type CartMutationResult,
  type Collection,
  type CollectionProductSortKey,
  type CollectionSortKey,
  type CollectionSummary,
  type Localization,
  type OperationName,
  type Page,
  type PredictiveSearchResults,
  type Product,
  type ProductFilter,
  type ProductPurchase,
  type ProductSortKey,
  type ProductSummary,
  type ProductVariant,
  type SearchResults,
  type SearchSortKey,
  type SelectedOption
} from './operations';
import {
  StorefrontError,
  storefrontTransport,
  type StorefrontAuth,
  type StorefrontTransport,
  type StorefrontTransportOptions
} from './transport';

export interface StorefrontClientOptions extends StorefrontTransportOptions {
  /** The market to ask in, instead of the connection's own. */
  market?: ShopifyMarket;
}

/** What every request takes. */
export interface RequestOptions {
  signal?: AbortSignal;
}

/** A page of a list: how many (1 to 250) and where it starts. */
export interface PageOptions extends RequestOptions {
  first?: number;
  after?: string | null;
}

/** Where a cart is checked out, and the store's primary domain (see StorefrontClient.getCheckout). */
export interface Checkout {
  url: string;
  /** The host of the store's primary domain, lower case: its Online Store's address, where Shopify puts its checkout. */
  primaryDomain: string | null;
}

/** A product or collection by its handle or its ID. */
export type Lookup = { handle: string; id?: never } | { id: string; handle?: never };

export interface StorefrontClient {
  listProducts(opts?: PageOptions & { sortKey?: ProductSortKey; reverse?: boolean; query?: string }): Promise<Page<ProductSummary>>;
  /** A product, or null when the store has none by that handle or ID (or it is not for sale on this channel). */
  getProduct(lookup: Lookup & RequestOptions & { selectedOptions?: SelectedOption[] }): Promise<Product | null>;
  /**
   * The variant one exact combination of options makes (a value for every option), however many the product has: null
   * when the product has no such combination, and 'no-product' when the store has no such product. A sold-out variant
   * is returned, `availableForSale` false.
   */
  getProductVariant(
    opts: RequestOptions & { id: string; selectedOptions: SelectedOption[] }
  ): Promise<ProductVariant | null | 'no-product'>;
  /** A product's first two variants, for a Quick add; null when the store has no such product. */
  getProductPurchase(opts: RequestOptions & { id: string }): Promise<ProductPurchase | null>;
  /** Products by their IDs, in that order; null where the store has none (or it is not for sale on this channel). At most 250. */
  getProductsById(ids: string[], opts?: RequestOptions): Promise<Array<ProductSummary | null>>;
  /** Collections by their IDs, the same way. */
  getCollectionsById(ids: string[], opts?: RequestOptions): Promise<Array<CollectionSummary | null>>;
  listCollections(
    opts?: PageOptions & { sortKey?: CollectionSortKey; reverse?: boolean; query?: string }
  ): Promise<Page<CollectionSummary>>;
  /** A collection with a page of its products, or null when the store has none by that handle or ID. */
  getCollection(
    lookup: Lookup & PageOptions & { sortKey?: CollectionProductSortKey; reverse?: boolean; filters?: ProductFilter[] }
  ): Promise<Collection | null>;
  search(
    opts: PageOptions & { query: string; sortKey?: SearchSortKey; reverse?: boolean; productFilters?: ProductFilter[] }
  ): Promise<SearchResults>;
  predictiveSearch(opts: RequestOptions & { query: string; limit?: number }): Promise<PredictiveSearchResults>;
  getLocalization(opts?: RequestOptions): Promise<Localization>;
  /** A cart, or null when it has expired or been checked out. `linesAfter` reads its lines past the first 50 (each page holds 50). */
  getCart(cartId: string, opts?: RequestOptions & { linesAfter?: string | null }): Promise<Cart | null>;
  createCart(input?: CartInput, opts?: RequestOptions): Promise<CartMutationResult>;
  addLines(cartId: string, lines: CartLineInput[], opts?: RequestOptions): Promise<CartMutationResult>;
  updateLines(cartId: string, lines: CartLineUpdateInput[], opts?: RequestOptions): Promise<CartMutationResult>;
  removeLines(cartId: string, lineIds: string[], opts?: RequestOptions): Promise<CartMutationResult>;
  /** Replaces the cart's discount codes with these (none removes them all). Check each code's `applicable` after. */
  applyDiscounts(cartId: string, discountCodes: string[], opts?: RequestOptions): Promise<CartMutationResult>;
  setBuyerIdentity(cartId: string, buyerIdentity: CartBuyerIdentityInput, opts?: RequestOptions): Promise<CartMutationResult>;
  /**
   * The cart's checkout address, read afresh, and the host of the store's primary domain as Shopify names it in the
   * same answer (which a checkout address is on), or null when the cart is gone. The address is always https.
   */
  getCheckout(cartId: string, opts?: RequestOptions): Promise<Checkout | null>;
}

const MAX_PAGE = 250;

/** A page size Shopify takes: 1 to 250, 20 when none is given. */
function pageSize(first: number | undefined): number {
  if (first === undefined) return 20;
  if (!Number.isInteger(first) || first < 1 || first > MAX_PAGE) throw new RangeError(`A page holds 1 to ${MAX_PAGE} items.`);
  return first;
}

/** Variables without the ones left out, so Shopify applies its own defaults. */
function variables(v: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined));
}

function lookupVariables(lookup: Lookup): { handle?: string; id?: string } {
  if (typeof lookup.handle === 'string' && lookup.handle) return { handle: lookup.handle };
  if (typeof lookup.id === 'string' && lookup.id) return { id: lookup.id };
  throw new TypeError('Name a handle or an ID.');
}

/** The largest whole number a GraphQL Int holds. */
const MAX_INT = 2_147_483_647;

/** Lines whose quantities Shopify takes (a whole number from `least` up to a GraphQL Int's largest), or a RangeError before anything is sent. */
function quantities<L extends { quantity?: number }>(lines: L[], least: number): L[] {
  for (const l of lines)
    if (l.quantity !== undefined && (!Number.isInteger(l.quantity) || l.quantity < least || l.quantity > MAX_INT))
      throw new RangeError(`A line's quantity is a whole number of at least ${least}.`);
  return lines;
}

/**
 * A change's result, from the field Shopify answers it in. An answer without that field is not Shopify's answer to the
 * change, so it is never taken for a change made, or for a cart that is gone.
 */
function cartResult(operation: string, payload: unknown): CartMutationResult {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !('cart' in payload))
    throw new StorefrontError('invalid-response', operation, `Shopify ${operation}: the answer has no result for the change.`);
  const p = payload as Partial<CartMutationResult>;
  return {
    cart: p.cart ?? null,
    userErrors: Array.isArray(p.userErrors) ? p.userErrors : [],
    warnings: Array.isArray(p.warnings) ? p.warnings : []
  };
}

/** The client over a transport (transport.ts), asking in `market`. Throws when the market is not one Shopify takes. */
export function storefrontClient(transport: StorefrontTransport, market?: ShopifyMarket): StorefrontClient {
  const wrong = market === undefined ? null : marketProblem(market);
  if (wrong) throw new TypeError(`This market cannot be used: ${wrong}`);
  const context = market ? { country: market.country, language: market.language } : {};
  const run = <T>(name: OperationName, vars: Record<string, unknown>, opts: RequestOptions = {}) =>
    transport<T>({
      document: DOCUMENTS[name],
      variables: variables({ ...vars, ...(name === 'getCheckout' ? {} : context) }),
      mutation: MUTATIONS.has(name),
      signal: opts.signal
    });
  const mutate = async (name: OperationName, field: string, vars: Record<string, unknown>, opts?: RequestOptions) =>
    cartResult(operationName(DOCUMENTS[name]), (await run<Record<string, unknown>>(name, vars, opts))[field]);

  /** What each ID names, in the order asked: a resource of another type answers with no fields, and counts as none. */
  const byId = async <T extends { id: string }>(name: OperationName, ids: string[], opts?: RequestOptions): Promise<Array<T | null>> => {
    if (!ids.length) return [];
    if (ids.length > MAX_PAGE) throw new RangeError(`At most ${MAX_PAGE} at a time.`);
    const { nodes } = await run<{ nodes: Array<T | null> }>(name, { ids }, opts);
    const found = new Map((nodes ?? []).flatMap((n) => (n && typeof n.id === 'string' ? [[n.id, n] as const] : [])));
    return ids.map((id) => found.get(id) ?? null);
  };

  return {
    async listProducts(opts = {}) {
      const data = await run<{ products: Page<ProductSummary> }>(
        'listProducts',
        { first: pageSize(opts.first), after: opts.after ?? undefined, sortKey: opts.sortKey, reverse: opts.reverse, query: opts.query },
        opts
      );
      return data.products;
    },
    async getProduct(lookup) {
      const data = await run<{ product: Product | null }>(
        'getProduct',
        { ...lookupVariables(lookup), selectedOptions: lookup.selectedOptions },
        lookup
      );
      return data.product ?? null;
    },
    async getProductVariant(opts) {
      const data = await run<{ product: { variantBySelectedOptions: ProductVariant | null } | null }>(
        'getProductVariant',
        { id: opts.id, selectedOptions: opts.selectedOptions },
        opts
      );
      return data.product ? (data.product.variantBySelectedOptions ?? null) : 'no-product';
    },
    async getProductPurchase(opts) {
      return (await run<{ product: ProductPurchase | null }>('getProductPurchase', { id: opts.id }, opts)).product ?? null;
    },
    getProductsById: (ids, opts) => byId<ProductSummary>('getProductsById', ids, opts),
    getCollectionsById: (ids, opts) => byId<CollectionSummary>('getCollectionsById', ids, opts),
    async listCollections(opts = {}) {
      const data = await run<{ collections: Page<CollectionSummary> }>(
        'listCollections',
        { first: pageSize(opts.first), after: opts.after ?? undefined, sortKey: opts.sortKey, reverse: opts.reverse, query: opts.query },
        opts
      );
      return data.collections;
    },
    async getCollection(lookup) {
      const vars = {
        ...lookupVariables(lookup),
        first: pageSize(lookup.first),
        after: lookup.after ?? undefined,
        sortKey: lookup.sortKey,
        reverse: lookup.reverse,
        filters: lookup.filters
      };
      const data = await run<{ collection: Collection | null }>('getCollection', vars, lookup);
      return data.collection ?? null;
    },
    async search(opts) {
      const data = await run<{ search: SearchResults }>(
        'search',
        {
          query: opts.query,
          first: pageSize(opts.first),
          after: opts.after ?? undefined,
          sortKey: opts.sortKey,
          reverse: opts.reverse,
          productFilters: opts.productFilters
        },
        opts
      );
      return data.search;
    },
    async predictiveSearch(opts) {
      if (opts.limit !== undefined && (!Number.isInteger(opts.limit) || opts.limit < 1 || opts.limit > 10))
        throw new RangeError('Predictive search shows 1 to 10 of each kind.');
      const data = await run<{ predictiveSearch: PredictiveSearchResults | null }>(
        'predictiveSearch',
        { query: opts.query, limit: opts.limit },
        opts
      );
      return data.predictiveSearch ?? { products: [], collections: [], queries: [] };
    },
    async getLocalization(opts = {}) {
      return (await run<{ localization: Localization }>('getLocalization', {}, opts)).localization;
    },
    async getCart(cartId, opts = {}) {
      const data = await run<{ cart?: Cart | null }>('getCart', { cartId, linesAfter: opts.linesAfter ?? undefined }, opts);
      // Only Shopify's own \`cart: null\` says the cart is gone: an answer without the field says nothing of it.
      if (!('cart' in data)) throw new StorefrontError('invalid-response', 'GetCart', 'Shopify GetCart: the answer has no cart field.');
      return data.cart ?? null;
    },
    createCart: async (input = {}, opts) =>
      mutate('createCart', 'cartCreate', { input: { ...input, ...(input.lines ? { lines: quantities(input.lines, 1) } : {}) } }, opts),
    addLines: async (cartId, lines, opts) => mutate('addLines', 'cartLinesAdd', { cartId, lines: quantities(lines, 1) }, opts),
    // A quantity of 0 takes the line out.
    updateLines: async (cartId, lines, opts) => mutate('updateLines', 'cartLinesUpdate', { cartId, lines: quantities(lines, 0) }, opts),
    removeLines: (cartId, lineIds, opts) => mutate('removeLines', 'cartLinesRemove', { cartId, lineIds }, opts),
    applyDiscounts: (cartId, discountCodes, opts) => mutate('applyDiscounts', 'cartDiscountCodesUpdate', { cartId, discountCodes }, opts),
    setBuyerIdentity: (cartId, buyerIdentity, opts) =>
      mutate('setBuyerIdentity', 'cartBuyerIdentityUpdate', { cartId, buyerIdentity }, opts),
    async getCheckout(cartId, opts = {}) {
      const data = await run<{ cart?: { checkoutUrl?: unknown } | null; shop?: { primaryDomain?: { host?: unknown } | null } | null }>(
        'getCheckout',
        { cartId },
        opts
      );
      if (!('cart' in data))
        throw new StorefrontError('invalid-response', 'GetCheckout', 'Shopify GetCheckout: the answer has no cart field.');
      const cart = data.cart;
      if (!cart) return null;
      const url = cart.checkoutUrl;
      let parsed: URL | null = null;
      try {
        parsed = typeof url === 'string' ? new URL(url) : null;
      } catch {
        parsed = null;
      }
      if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password)
        throw new StorefrontError('invalid-response', 'GetCheckout', 'Shopify GetCheckout: the checkout address is not an https address.');
      const host = data.shop?.primaryDomain?.host;
      return { url: parsed.href, primaryDomain: typeof host === 'string' && host ? host.toLowerCase() : null };
    }
  };
}

/**
 * A client for a connection, signing in with its public token when it has one and without a token otherwise. Throws
 * when the connection cannot be used (see connection.ts).
 */
export function createStorefrontClient(connection: ShopifyConnection, options: StorefrontClientOptions = {}): StorefrontClient {
  const auth: StorefrontAuth = connection.publicToken ? { kind: 'public', token: connection.publicToken } : { kind: 'tokenless' };
  return storefrontClient(storefrontTransport(connection, auth, options), options.market ?? connection.market);
}

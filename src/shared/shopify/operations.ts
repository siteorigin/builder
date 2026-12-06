/**
 * The Storefront API requests the website makes (#3217), each a named GraphQL document checked against Shopify's
 * 2026-10 schema, and the shapes their answers come in. Catalogue queries and cart requests carry the market as
 * `@inContext(country:, language:)`, so prices come in the buyer's currency; with no market, Shopify's own default
 * applies. A cart's country is its buyer identity's, which Shopify puts before the request's context.
 *
 * This file is copied into the website as it is (src/lib/siteorigin/shopify/), so it imports nothing outside its folder.
 */
import type { MoneyV2 } from './money';

// ---------------------------------------------------------------------------
// What answers hold
// ---------------------------------------------------------------------------

export interface PageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
}

/** A page of results, and where the next one starts. */
export interface Page<T> {
  nodes: T[];
  pageInfo: PageInfo;
}

export interface ShopifyImage {
  id: string | null;
  url: string;
  altText: string | null;
  width: number | null;
  height: number | null;
}

export interface PriceRange {
  minVariantPrice: MoneyV2;
  maxVariantPrice: MoneyV2;
}

/** A product as a card shows it: in a grid, a search's results, a suggestion. */
export interface ProductSummary {
  id: string;
  handle: string;
  title: string;
  vendor: string;
  availableForSale: boolean;
  featuredImage: ShopifyImage | null;
  priceRange: PriceRange;
  compareAtPriceRange: PriceRange;
}

export interface SelectedOption {
  name: string;
  value: string;
}

export interface ProductVariant {
  id: string;
  title: string;
  availableForSale: boolean;
  selectedOptions: SelectedOption[];
  price: MoneyV2;
  compareAtPrice: MoneyV2 | null;
  image: ShopifyImage | null;
}

export interface ProductOption {
  id: string;
  name: string;
  optionValues: Array<{ id: string; name: string; swatch: { color: string | null } | null }>;
}

export interface Seo {
  title: string | null;
  description: string | null;
}

/** A product as its own page shows it. */
export interface Product extends ProductSummary {
  description: string;
  /** The merchant's HTML: untrusted, to be sanitized before it is shown. */
  descriptionHtml: string;
  productType: string;
  seo: Seo;
  images: Page<ShopifyImage>;
  options: ProductOption[];
  /**
   * Which combinations of option values exist, and which can be bought, as Shopify encodes them by each value's place
   * in `options` (variants.ts reads them): every combination, however many variants there are. Null when Shopify gives
   * none.
   */
  encodedVariantExistence: string | null;
  encodedVariantAvailability: string | null;
  /** Sold only as a subscription, which a plain Add to cart cannot buy. */
  requiresSellingPlan: boolean;
  /** The variant the buyer's chosen options make, or the first one for sale (or the first) when none are chosen. */
  selectedOrFirstAvailableVariant: ProductVariant | null;
  variants: Page<ProductVariant>;
}

/** What a Quick add needs of a product: its first two variants, so a product with a choice to make is told from one without. */
export interface ProductPurchase {
  id: string;
  requiresSellingPlan: boolean;
  variants: Page<ProductVariant>;
}

export interface CollectionSummary {
  id: string;
  handle: string;
  title: string;
  description: string;
  image: ShopifyImage | null;
}

export interface FilterValue {
  id: string;
  label: string;
  count: number;
  /** Shopify's own filter for this value, as JSON text, to send back as a `ProductFilter`. */
  input: string;
}

export interface Filter {
  id: string;
  label: string;
  type: string;
  values: FilterValue[];
}

/** A collection with a page of its products and the filters Shopify offers for them. */
export interface Collection extends CollectionSummary {
  /** The merchant's HTML: untrusted, to be sanitized before it is shown. */
  descriptionHtml: string;
  seo: Seo;
  products: Page<ProductSummary> & { filters: Filter[] };
}

export interface SearchResults extends Page<ProductSummary> {
  totalCount: number;
  productFilters: Filter[];
}

export interface PredictiveSearchResults {
  products: ProductSummary[];
  collections: CollectionSummary[];
  queries: Array<{ text: string; styledText: string }>;
}

export interface LanguageInfo {
  isoCode: string;
  name: string;
  endonymName: string;
}

export interface CountryInfo {
  isoCode: string;
  name: string;
  currency: { isoCode: string; name: string; symbol: string };
  availableLanguages: LanguageInfo[];
  /** The language the merchant sells to the country in first. */
  defaultLanguage?: LanguageInfo;
}

export interface Localization {
  country: CountryInfo;
  language: LanguageInfo;
  availableCountries: CountryInfo[];
  availableLanguages: LanguageInfo[];
}

export interface CartLine {
  id: string;
  quantity: number;
  merchandise: {
    id: string;
    title: string;
    availableForSale: boolean;
    selectedOptions: SelectedOption[];
    price: MoneyV2;
    image: ShopifyImage | null;
    product: { id: string; handle: string; title: string };
  };
  cost: { totalAmount: MoneyV2; subtotalAmount: MoneyV2; amountPerQuantity: MoneyV2; compareAtAmountPerQuantity: MoneyV2 | null };
}

export interface Cart {
  /** The cart's ID, with its secret key: kept whole and private to the buyer. */
  id: string;
  checkoutUrl: string;
  /** When the cart last changed: the same on every page of its lines read while it holds still. */
  updatedAt: string;
  totalQuantity: number;
  /** Shopify's own totals: the only ones a buyer is shown. */
  cost: { subtotalAmount: MoneyV2; totalAmount: MoneyV2; subtotalAmountEstimated: boolean; totalAmountEstimated: boolean };
  discountCodes: Array<{ code: string; applicable: boolean }>;
  buyerIdentity: { countryCode: string | null };
  lines: Page<CartLine>;
}

export interface CartUserError {
  code: string | null;
  field: string[] | null;
  message: string;
}

export interface CartWarning {
  code: string;
  message: string;
  target: string;
}

/**
 * What a cart change came to: the cart as Shopify now has it, what it refused (`userErrors`, the change was not made)
 * and what it made with a reservation (`warnings`, such as a discount code that does not apply).
 */
/**
 * A cart change's answer. Its cart holds the first 50 lines (a page that keeps the request within Shopify's tokenless
 * cost limit); a line changed past them is read with getCart and the cart's `lines.pageInfo.endCursor`.
 */
export interface CartMutationResult {
  cart: Cart | null;
  userErrors: CartUserError[];
  warnings: CartWarning[];
}

// ---------------------------------------------------------------------------
// What requests take
// ---------------------------------------------------------------------------

export type ProductSortKey =
  'RELEVANCE' | 'BEST_SELLING' | 'CREATED_AT' | 'ID' | 'PRICE' | 'PRODUCT_TYPE' | 'TITLE' | 'UPDATED_AT' | 'VENDOR';
export type CollectionProductSortKey =
  'BEST_SELLING' | 'COLLECTION_DEFAULT' | 'CREATED' | 'ID' | 'MANUAL' | 'PRICE' | 'RELEVANCE' | 'TITLE';
export type CollectionSortKey = 'CREATED_AT' | 'ID' | 'RELEVANCE' | 'TITLE' | 'UPDATED_AT';
export type SearchSortKey = 'PRICE' | 'RELEVANCE';

/** A product filter, as a FilterValue's `input` gives it (parsed). */
export type ProductFilter = Record<string, unknown>;

export interface CartLineInput {
  merchandiseId: string;
  quantity?: number;
  attributes?: Array<{ key: string; value: string }>;
  sellingPlanId?: string;
}

export interface CartLineUpdateInput {
  id: string;
  quantity?: number;
  merchandiseId?: string;
  attributes?: Array<{ key: string; value: string }>;
  sellingPlanId?: string;
}

export interface CartBuyerIdentityInput {
  countryCode?: string;
  email?: string;
  phone?: string;
}

export interface CartInput {
  lines?: CartLineInput[];
  discountCodes?: string[];
  note?: string;
  attributes?: Array<{ key: string; value: string }>;
  buyerIdentity?: CartBuyerIdentityInput;
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

const IMAGE = `fragment ImageFields on Image {
  id
  url
  altText
  width
  height
}`;

const MONEY = `fragment MoneyFields on MoneyV2 {
  amount
  currencyCode
}`;

const PRODUCT_SUMMARY = `fragment ProductSummaryFields on Product {
  id
  handle
  title
  vendor
  availableForSale
  featuredImage {
    ...ImageFields
  }
  priceRange {
    minVariantPrice {
      ...MoneyFields
    }
    maxVariantPrice {
      ...MoneyFields
    }
  }
  compareAtPriceRange {
    minVariantPrice {
      ...MoneyFields
    }
    maxVariantPrice {
      ...MoneyFields
    }
  }
}`;

const VARIANT = `fragment VariantFields on ProductVariant {
  id
  title
  availableForSale
  selectedOptions {
    name
    value
  }
  price {
    ...MoneyFields
  }
  compareAtPrice {
    ...MoneyFields
  }
  image {
    ...ImageFields
  }
}`;

const COLLECTION_SUMMARY = `fragment CollectionSummaryFields on Collection {
  id
  handle
  title
  description
  image {
    ...ImageFields
  }
}`;

const FILTER = `fragment FilterFields on Filter {
  id
  label
  type
  values {
    id
    label
    count
    input
  }
}`;

const PAGE_INFO = `fragment PageInfoFields on PageInfo {
  hasNextPage
  endCursor
}`;

const LANGUAGE = `fragment LanguageFields on Language {
  isoCode
  name
  endonymName
}`;

const COUNTRY = `fragment CountryFields on Country {
  isoCode
  name
  currency {
    isoCode
    name
    symbol
  }
  availableLanguages {
    ...LanguageFields
  }
  defaultLanguage {
    ...LanguageFields
  }
}`;

const CART = `fragment CartFields on Cart {
  id
  checkoutUrl
  updatedAt
  totalQuantity
  cost {
    subtotalAmount {
      ...MoneyFields
    }
    totalAmount {
      ...MoneyFields
    }
    subtotalAmountEstimated
    totalAmountEstimated
  }
  discountCodes {
    code
    applicable
  }
  buyerIdentity {
    countryCode
  }
  lines(first: 50, after: $linesAfter) {
    pageInfo {
      ...PageInfoFields
    }
    nodes {
      id
      quantity
      merchandise {
        ... on ProductVariant {
          id
          title
          availableForSale
          selectedOptions {
            name
            value
          }
          price {
            ...MoneyFields
          }
          image {
            ...ImageFields
          }
          product {
            id
            handle
            title
          }
        }
      }
      cost {
        totalAmount {
          ...MoneyFields
        }
        subtotalAmount {
          ...MoneyFields
        }
        amountPerQuantity {
          ...MoneyFields
        }
        compareAtAmountPerQuantity {
          ...MoneyFields
        }
      }
    }
  }
}`;

const CART_RESULT = `cart {
      ...CartFields
    }
    userErrors {
      code
      field
      message
    }
    warnings {
      code
      message
      target
    }`;

const CART_FRAGMENTS = [CART, MONEY, IMAGE, PAGE_INFO];
const MARKET_VARIABLES = '$country: CountryCode, $language: LanguageCode';
const IN_CONTEXT = '@inContext(country: $country, language: $language)';

/** One document: the operation, then each fragment it uses once. */
const doc = (operation: string, fragments: string[]) => [operation, ...new Set(fragments)].join('\n\n');

const cartMutation = (name: string, field: string, args: string, call: string) =>
  doc(
    `mutation ${name}(${args}, $linesAfter: String, ${MARKET_VARIABLES}) ${IN_CONTEXT} {
  ${field}(${call}) {
    ${CART_RESULT}
  }
}`,
    CART_FRAGMENTS
  );

/** Every request's document, by the client method that sends it. */
export const DOCUMENTS = Object.freeze({
  listProducts: doc(
    `query ListProducts($first: Int!, $after: String, $sortKey: ProductSortKeys, $reverse: Boolean, $query: String, ${MARKET_VARIABLES}) ${IN_CONTEXT} {
  products(first: $first, after: $after, sortKey: $sortKey, reverse: $reverse, query: $query) {
    pageInfo {
      ...PageInfoFields
    }
    nodes {
      ...ProductSummaryFields
    }
  }
}`,
    [PAGE_INFO, PRODUCT_SUMMARY, IMAGE, MONEY]
  ),
  getProduct: doc(
    `query GetProduct($handle: String, $id: ID, $selectedOptions: [SelectedOptionInput!], ${MARKET_VARIABLES}) ${IN_CONTEXT} {
  product(handle: $handle, id: $id) {
    ...ProductSummaryFields
    description
    descriptionHtml
    productType
    seo {
      title
      description
    }
    images(first: 20) {
      pageInfo {
        ...PageInfoFields
      }
      nodes {
        ...ImageFields
      }
    }
    options {
      id
      name
      optionValues {
        id
        name
        swatch {
          color
        }
      }
    }
    encodedVariantExistence
    encodedVariantAvailability
    requiresSellingPlan
    selectedOrFirstAvailableVariant(selectedOptions: $selectedOptions, ignoreUnknownOptions: true, caseInsensitiveMatch: true) {
      ...VariantFields
    }
    variants(first: 100) {
      pageInfo {
        ...PageInfoFields
      }
      nodes {
        ...VariantFields
      }
    }
  }
}`,
    [PRODUCT_SUMMARY, PAGE_INFO, VARIANT, IMAGE, MONEY]
  ),
  getProductVariant: doc(
    `query GetProductVariant($id: ID!, $selectedOptions: [SelectedOptionInput!]!, ${MARKET_VARIABLES}) ${IN_CONTEXT} {
  product(id: $id) {
    id
    variantBySelectedOptions(selectedOptions: $selectedOptions, ignoreUnknownOptions: false, caseInsensitiveMatch: false) {
      ...VariantFields
    }
  }
}`,
    [VARIANT, IMAGE, MONEY]
  ),
  getProductPurchase: doc(
    `query GetProductPurchase($id: ID!, ${MARKET_VARIABLES}) ${IN_CONTEXT} {
  product(id: $id) {
    id
    requiresSellingPlan
    variants(first: 2) {
      pageInfo {
        ...PageInfoFields
      }
      nodes {
        ...VariantFields
      }
    }
  }
}`,
    [PAGE_INFO, VARIANT, IMAGE, MONEY]
  ),
  getProductsById: doc(
    `query GetProductsById($ids: [ID!]!, ${MARKET_VARIABLES}) ${IN_CONTEXT} {
  nodes(ids: $ids) {
    ... on Product {
      ...ProductSummaryFields
    }
  }
}`,
    [PRODUCT_SUMMARY, IMAGE, MONEY]
  ),
  getCollectionsById: doc(
    `query GetCollectionsById($ids: [ID!]!, ${MARKET_VARIABLES}) ${IN_CONTEXT} {
  nodes(ids: $ids) {
    ... on Collection {
      ...CollectionSummaryFields
    }
  }
}`,
    [COLLECTION_SUMMARY, IMAGE]
  ),
  listCollections: doc(
    `query ListCollections($first: Int!, $after: String, $sortKey: CollectionSortKeys, $reverse: Boolean, $query: String, ${MARKET_VARIABLES}) ${IN_CONTEXT} {
  collections(first: $first, after: $after, sortKey: $sortKey, reverse: $reverse, query: $query) {
    pageInfo {
      ...PageInfoFields
    }
    nodes {
      ...CollectionSummaryFields
    }
  }
}`,
    [PAGE_INFO, COLLECTION_SUMMARY, IMAGE]
  ),
  getCollection: doc(
    `query GetCollection($handle: String, $id: ID, $first: Int!, $after: String, $sortKey: ProductCollectionSortKeys, $reverse: Boolean, $filters: [ProductFilter!], ${MARKET_VARIABLES}) ${IN_CONTEXT} {
  collection(handle: $handle, id: $id) {
    ...CollectionSummaryFields
    descriptionHtml
    seo {
      title
      description
    }
    products(first: $first, after: $after, sortKey: $sortKey, reverse: $reverse, filters: $filters) {
      filters {
        ...FilterFields
      }
      pageInfo {
        ...PageInfoFields
      }
      nodes {
        ...ProductSummaryFields
      }
    }
  }
}`,
    [COLLECTION_SUMMARY, FILTER, PAGE_INFO, PRODUCT_SUMMARY, IMAGE, MONEY]
  ),
  search: doc(
    `query Search($query: String!, $first: Int!, $after: String, $sortKey: SearchSortKeys, $reverse: Boolean, $productFilters: [ProductFilter!], ${MARKET_VARIABLES}) ${IN_CONTEXT} {
  search(query: $query, first: $first, after: $after, sortKey: $sortKey, reverse: $reverse, productFilters: $productFilters, types: [PRODUCT], unavailableProducts: LAST) {
    totalCount
    productFilters {
      ...FilterFields
    }
    pageInfo {
      ...PageInfoFields
    }
    nodes {
      ... on Product {
        ...ProductSummaryFields
      }
    }
  }
}`,
    [FILTER, PAGE_INFO, PRODUCT_SUMMARY, IMAGE, MONEY]
  ),
  predictiveSearch: doc(
    `query PredictiveSearch($query: String!, $limit: Int, ${MARKET_VARIABLES}) ${IN_CONTEXT} {
  predictiveSearch(query: $query, limit: $limit, limitScope: EACH, types: [PRODUCT, COLLECTION, QUERY], unavailableProducts: LAST) {
    products {
      ...ProductSummaryFields
    }
    collections {
      ...CollectionSummaryFields
    }
    queries {
      text
      styledText
    }
  }
}`,
    [PRODUCT_SUMMARY, COLLECTION_SUMMARY, IMAGE, MONEY]
  ),
  getLocalization: doc(
    `query GetLocalization(${MARKET_VARIABLES}) ${IN_CONTEXT} {
  localization {
    country {
      ...CountryFields
    }
    language {
      ...LanguageFields
    }
    availableCountries {
      ...CountryFields
    }
    availableLanguages {
      ...LanguageFields
    }
  }
}`,
    [COUNTRY, LANGUAGE]
  ),
  getCart: doc(
    `query GetCart($cartId: ID!, $linesAfter: String, ${MARKET_VARIABLES}) ${IN_CONTEXT} {
  cart(id: $cartId) {
    ...CartFields
  }
}`,
    CART_FRAGMENTS
  ),
  // The store's primary domain comes with the address, from the same answer, so the address can be checked against it.
  getCheckout: `query GetCheckout($cartId: ID!) {
  cart(id: $cartId) {
    checkoutUrl
  }
  shop {
    primaryDomain {
      host
    }
  }
}`,
  createCart: cartMutation('CreateCart', 'cartCreate', '$input: CartInput!', 'input: $input'),
  addLines: cartMutation('AddCartLines', 'cartLinesAdd', '$cartId: ID!, $lines: [CartLineInput!]!', 'cartId: $cartId, lines: $lines'),
  updateLines: cartMutation(
    'UpdateCartLines',
    'cartLinesUpdate',
    '$cartId: ID!, $lines: [CartLineUpdateInput!]!',
    'cartId: $cartId, lines: $lines'
  ),
  removeLines: cartMutation('RemoveCartLines', 'cartLinesRemove', '$cartId: ID!, $lineIds: [ID!]!', 'cartId: $cartId, lineIds: $lineIds'),
  applyDiscounts: cartMutation(
    'ApplyCartDiscountCodes',
    'cartDiscountCodesUpdate',
    '$cartId: ID!, $discountCodes: [String!]!',
    'cartId: $cartId, discountCodes: $discountCodes'
  ),
  setBuyerIdentity: cartMutation(
    'SetCartBuyerIdentity',
    'cartBuyerIdentityUpdate',
    '$cartId: ID!, $buyerIdentity: CartBuyerIdentityInput!',
    'cartId: $cartId, buyerIdentity: $buyerIdentity'
  )
});

export type OperationName = keyof typeof DOCUMENTS;

/** The requests that change a cart: each is sent once, never again on its own after a failure. */
export const MUTATIONS: ReadonlySet<OperationName> = new Set<OperationName>([
  'createCart',
  'addLines',
  'updateLines',
  'removeLines',
  'applyDiscounts',
  'setBuyerIdentity'
]);

/** The name each document gives its operation, as Shopify logs and reports it. */
export function operationName(document: string): string {
  return /^(?:query|mutation)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(document)?.[1] ?? 'Anonymous';
}

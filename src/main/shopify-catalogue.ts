/**
 * The products and collections of the open project's Shopify store, listed for the Inspector's picker (#3220). The
 * request names a kind, some words and a page, and nothing else: the store is the project's own connection, and what is
 * asked of it is the Storefront client's own documents, so the editor can never send a request of its making. Only what
 * a binding and its row need comes back: what to choose it by and recognise it by (its title, handle, a small picture
 * from Shopify's CDN, a product's lowest price and whether it is sold out, #6870), and no other text.
 */
import { createStorefrontClient } from '@shared/shopify/client';
import type { ShopifyConnection } from '@shared/shopify/connection';
import type { CollectionSummary, ProductSummary } from '@shared/shopify/operations';
import { StorefrontError, type StorefrontErrorKind } from '@shared/shopify/transport';
import {
  SHOPIFY_LOOKUP_MAX,
  type ShopifyCatalogueCount,
  type ShopifyCatalogueItem,
  type ShopifyCatalogueRequest,
  type ShopifyCatalogueResult
} from '@shared/api';

const PAGE = 25;
/** The most Shopify gives in one page: a demo store's, whose words are looked for here. */
const FULL_PAGE = 250;
const MAX_SEARCH = 100;
const MAX_CURSOR = 2000;

/** The request, read from what the editor sent, or null when it is not one. */
function readRequest(raw: unknown): ShopifyCatalogueRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const { kind, search = '', after = null, ids } = raw as Record<string, unknown>;
  if (kind !== 'product' && kind !== 'collection') return null;
  if (typeof search !== 'string' || search.length > MAX_SEARCH) return null;
  if (after !== null && (typeof after !== 'string' || after.length > MAX_CURSOR)) return null;
  if (ids === undefined) return { kind, search, after };
  const type = kind === 'product' ? 'Product' : 'Collection';
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > SHOPIFY_LOOKUP_MAX ||
    !ids.every((id) => typeof id === 'string' && id.startsWith(`gid://shopify/${type}/`) && id.length <= MAX_ID)
  )
    return null;
  return { kind, ids: [...new Set(ids as string[])] };
}

const MAX_ID = 200;
/** The width, in CSS pixels at twice their density, the editor shows a store's picture at: a list row's or a result's. */
const PICTURE_WIDTH = 96;

/**
 * A small rendition of a store's picture, from Shopify's CDN only (the one place the editor's content security policy
 * lets a store's pictures load from); null for none, or one from anywhere else.
 */
function picture(url: string | null | undefined): string | null {
  if (typeof url !== 'string') return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.hostname !== 'cdn.shopify.com') return null;
    u.searchParams.set('width', String(PICTURE_WIDTH));
    return u.href;
  } catch {
    return null;
  }
}

/** What the editor shows of a product or collection the store gave. */
function itemOf(node: ProductSummary | CollectionSummary): ShopifyCatalogueItem {
  if (!('priceRange' in node)) return { id: node.id, handle: node.handle, title: node.title, image: picture(node.image?.url) };
  const lowest = node.priceRange?.minVariantPrice;
  return {
    id: node.id,
    handle: node.handle,
    title: node.title,
    image: picture(node.featuredImage?.url),
    price:
      lowest && typeof lowest.amount === 'string' && typeof lowest.currencyCode === 'string'
        ? { amount: lowest.amount, currencyCode: lowest.currencyCode }
        : null,
    ...(node.availableForSale === false ? { soldOut: true as const } : {})
  };
}

/** The words searched for, without the characters and leading hyphens Shopify's search syntax reads as more than words. */
const searchWords = (search: string): string[] =>
  search
    .replace(/[^\p{L}\p{N}\p{M}_-]+/gu, ' ')
    .split(' ')
    .map((w) => w.replace(/^-+|-+$/g, ''))
    .filter(Boolean);

/** What is said of a failure where nothing offers to ask again. Shopify's own words are never shown: they are written for developers. */
const FAILED: Partial<Record<StorefrontErrorKind, string>> = {
  timeout: 'The store took too long to answer. Try again.',
  network: 'The store could not be reached. Check your connection and try again.',
  throttled: 'The store is busy. Wait a moment and try again.',
  unauthorized: 'The store refused the request. Check the connection’s public token.',
  'shop-unavailable': 'The store is not available right now.',
  'storefront-locked': 'The store is password-protected. Add its public token to the connection.',
  'not-found': 'There is no store at the connection’s address.'
};

/**
 * What the picker's list and the rows of chosen products say of a failure (#6870), each beside a Try again of its own:
 * the reason alone where asking again is the remedy, the connection's fix where it needs changing.
 */
const UNREAD: Partial<Record<StorefrontErrorKind, string>> = {
  ...FAILED,
  timeout: 'The store took too long to answer.',
  network: 'The store could not be reached.',
  throttled: 'The store is busy.'
};

export async function listShopifyCatalogue(
  connection: ShopifyConnection,
  raw: unknown,
  opts: { signal?: AbortSignal; fetch?: typeof globalThis.fetch } = {}
): Promise<ShopifyCatalogueResult> {
  const req = readRequest(raw);
  if (!req) return { ok: false, message: 'That cannot be looked for in the store.' };
  if (req.ids) return lookUp(connection, req.kind, req.ids, opts);
  const words = searchWords(req.search ?? '');
  // Only characters that are not words: nothing has them, rather than everything.
  if (req.search?.trim() && !words.length) return { ok: true, connectionId: connection.connectionId, items: [], cursor: null };
  // A demo store (Mock.shop) lists everything whatever it is asked to look for, so its words are looked for here.
  const here = connection.mode === 'mock' && words.length > 0;
  const page = {
    first: here ? FULL_PAGE : PAGE,
    after: req.after,
    signal: opts.signal,
    // Each word also as the start of one, so results come while it is typed.
    ...(words.length && !here ? { query: words.map((w) => `${w}*`).join(' ') } : {})
  };
  try {
    const client = createStorefrontClient(connection, opts.fetch ? { fetch: opts.fetch } : {});
    const found = req.kind === 'product' ? await client.listProducts(page) : await client.listCollections(page);
    const wanted = words.map((w) => w.toLowerCase());
    const items = (found.nodes as Array<ProductSummary | CollectionSummary>)
      .map(itemOf)
      .filter((x) => !here || wanted.every((w) => `${x.title} ${x.handle}`.toLowerCase().includes(w)));
    return { ok: true, connectionId: connection.connectionId, items, cursor: found.pageInfo.hasNextPage ? found.pageInfo.endCursor : null };
  } catch (e) {
    if (opts.signal?.aborted) return { ok: false, message: 'The search was stopped.', stopped: true };
    return { ok: false, message: (e instanceof StorefrontError ? UNREAD[e.kind] : undefined) ?? 'The store could not answer.' };
  }
}

/**
 * The chosen products or collections by their IDs, in that order, so their rows can show them (#6870): those the store
 * no longer has (or no longer sells on this channel) are left out. A demo store (Mock.shop) answers no lookup by ID, so
 * its whole catalogue, a page of at most 250, is read and the chosen ones taken from it.
 */
async function lookUp(
  connection: ShopifyConnection,
  kind: ShopifyCatalogueRequest['kind'],
  ids: string[],
  opts: { signal?: AbortSignal; fetch?: typeof globalThis.fetch }
): Promise<ShopifyCatalogueResult> {
  try {
    const client = createStorefrontClient(connection, opts.fetch ? { fetch: opts.fetch } : {});
    let nodes: Array<ProductSummary | CollectionSummary | null>;
    if (connection.mode === 'mock') {
      const page = { first: FULL_PAGE, signal: opts.signal };
      const all = (kind === 'product' ? await client.listProducts(page) : await client.listCollections(page)).nodes as Array<
        ProductSummary | CollectionSummary
      >;
      const byId = new Map(all.map((n) => [n.id, n]));
      nodes = ids.map((id) => byId.get(id) ?? null);
    } else
      nodes =
        kind === 'product'
          ? await client.getProductsById(ids, { signal: opts.signal })
          : await client.getCollectionsById(ids, { signal: opts.signal });
    const items = nodes.flatMap((n) => (n ? [itemOf(n)] : []));
    return { ok: true, connectionId: connection.connectionId, items, cursor: null };
  } catch (e) {
    if (opts.signal?.aborted) return { ok: false, message: 'The search was stopped.', stopped: true };
    return { ok: false, message: (e instanceof StorefrontError ? UNREAD[e.kind] : undefined) ?? 'The store could not answer.' };
  }
}

/**
 * The most products, and the most collections, a static website's build makes pages of (#3605): `CATALOG_LIMIT` in
 * the starter's vite.config.js, which asks the store as this does.
 */
export const BUILT_CATALOGUE_LIMIT = 500;
/** How long the Export dialog's count of the store's products and collections may take. */
export const CATALOGUE_COUNT_MS = 15_000;
/** The handles the build makes a page of (vite.config.js); others are skipped there, and are not counted here. */
const BUILT_HANDLE = /^[\p{L}\p{N}\p{M}_-]+$/u;

/**
 * How many of the store's products and collections a static website's build would make pages of now, for the Export
 * dialog's summary (#3605): at most BUILT_CATALOGUE_LIMIT of each, and whether the store has more than that.
 */
export async function countShopifyCatalogue(
  connection: ShopifyConnection,
  opts: { signal?: AbortSignal; fetch?: typeof globalThis.fetch } = {}
): Promise<ShopifyCatalogueCount> {
  // One list that fails ends the other with it: nothing goes on asking the store once the count has its answer.
  const job = new AbortController();
  const stop = () => job.abort();
  opts.signal?.addEventListener('abort', stop, { once: true });
  if (opts.signal?.aborted) job.abort();
  try {
    const client = createStorefrontClient(connection, opts.fetch ? { fetch: opts.fetch } : {});
    const count = async (kind: 'products' | 'collections') => {
      const handles = new Set<string>();
      for (let after: string | null = null; handles.size <= BUILT_CATALOGUE_LIMIT;) {
        const page = { first: FULL_PAGE, after, signal: job.signal };
        const found: { nodes: ReadonlyArray<{ handle: string }>; pageInfo: { hasNextPage: boolean; endCursor?: string | null } } =
          kind === 'products' ? await client.listProducts(page) : await client.listCollections(page);
        for (const { handle } of found.nodes) if (typeof handle === 'string' && BUILT_HANDLE.test(handle)) handles.add(handle);
        if (!found.pageInfo.hasNextPage || !found.pageInfo.endCursor || found.pageInfo.endCursor === after) break;
        after = found.pageInfo.endCursor;
      }
      return { count: Math.min(handles.size, BUILT_CATALOGUE_LIMIT), more: handles.size > BUILT_CATALOGUE_LIMIT };
    };
    const [products, collections] = await Promise.all([count('products'), count('collections')]);
    return { ok: true, connectionId: connection.connectionId, products, collections };
  } catch (e) {
    if (opts.signal?.aborted) return { ok: false, message: 'The count was stopped.', stopped: true };
    return { ok: false, message: (e instanceof StorefrontError ? FAILED[e.kind] : undefined) ?? 'The store could not answer. Try again.' };
  } finally {
    job.abort();
    opts.signal?.removeEventListener('abort', stop);
  }
}

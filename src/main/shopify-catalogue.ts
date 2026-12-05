/**
 * The products and collections of the open project's Shopify store, listed for the Inspector's picker (#3220). The
 * request names a kind, some words and a page, and nothing else: the store is the project's own connection, and what is
 * asked of it is the Storefront client's own documents, so the editor can never send a request of its making. Only what
 * a binding and its row need comes back: no pictures, prices or text.
 */
import { createStorefrontClient } from '@shared/shopify/client';
import type { ShopifyConnection } from '@shared/shopify/connection';
import { StorefrontError, type StorefrontErrorKind } from '@shared/shopify/transport';
import type { ShopifyCatalogueRequest, ShopifyCatalogueResult } from '@shared/api';

const PAGE = 25;
/** The most Shopify gives in one page: a demo store's, whose words are looked for here. */
const FULL_PAGE = 250;
const MAX_SEARCH = 100;
const MAX_CURSOR = 2000;

/** The request, read from what the editor sent, or null when it is not one. */
function readRequest(raw: unknown): ShopifyCatalogueRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const { kind, search = '', after = null } = raw as Record<string, unknown>;
  if (kind !== 'product' && kind !== 'collection') return null;
  if (typeof search !== 'string' || search.length > MAX_SEARCH) return null;
  if (after !== null && (typeof after !== 'string' || after.length > MAX_CURSOR)) return null;
  return { kind, search, after };
}

/** The words searched for, without the characters and leading hyphens Shopify's search syntax reads as more than words. */
const searchWords = (search: string): string[] => search.replace(/[^\p{L}\p{N}\p{M}_-]+/gu, ' ').split(' ').map((w) => w.replace(/^-+|-+$/g, '')).filter(Boolean);

/** What the picker says of a failure. Shopify's own words are never shown: they are written for developers. */
const FAILED: Partial<Record<StorefrontErrorKind, string>> = {
  timeout: 'The store took too long to answer. Try again.',
  network: 'The store could not be reached. Check your connection and try again.',
  throttled: 'The store is busy. Wait a moment and try again.',
  unauthorized: 'The store refused the request. Check the connection’s public token.',
  'shop-unavailable': 'The store is not available right now.',
  'storefront-locked': 'The store is password-protected. Add its public token to the connection.',
  'not-found': 'There is no store at the connection’s address.'
};

export async function listShopifyCatalogue(connection: ShopifyConnection, raw: unknown, opts: { signal?: AbortSignal; fetch?: typeof globalThis.fetch } = {}): Promise<ShopifyCatalogueResult> {
  const req = readRequest(raw);
  if (!req) return { ok: false, message: 'That cannot be looked for in the store.' };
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
    const items = found.nodes.map(({ id, handle, title }) => ({ id, handle, title })).filter((x) => !here || wanted.every((w) => `${x.title} ${x.handle}`.toLowerCase().includes(w)));
    return { ok: true, connectionId: connection.connectionId, items, cursor: found.pageInfo.hasNextPage ? found.pageInfo.endCursor : null };
  } catch (e) {
    if (opts.signal?.aborted) return { ok: false, message: 'The search was stopped.', stopped: true };
    return { ok: false, message: (e instanceof StorefrontError ? FAILED[e.kind] : undefined) ?? 'The store could not answer. Try again.' };
  }
}

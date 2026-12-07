/**
 * The Export dialog's count of a connected store's products and collections (#3605): what a static website's build
 * would make pages of, at most as many of each as the build asks for, the rest said to be more; the handles the build
 * skips left out; and a store that doesn't answer, or a count called off, given as no count.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { ShopifyConnection } from '@shared/shopify/connection';
import { DOCUMENTS } from '@shared/shopify/operations';
import { BUILT_CATALOGUE_LIMIT, countShopifyCatalogue } from '../../src/main/shopify-catalogue';
import listCollections from './fixtures/shopify/list-collections.json';
import productsPage1 from './fixtures/shopify/list-products.page-1.json';

const LIVE: ShopifyConnection = {
  connectionId: 'store',
  provider: 'shopify',
  mode: 'live',
  shopDomain: 'riverside-studio.myshopify.com',
  apiVersion: '2026-10',
  market: { country: 'GB', language: 'EN' }
};

type Sent = { query: string; variables: Record<string, unknown>; token: string | null; signal: AbortSignal | null };

/** A store with `products` and `collections`, each given by handle, a page of at most the `first` asked for at a time. */
function store(products: string[], collections: string[]) {
  const sent: Sent[] = [];
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    const body = {
      ...(JSON.parse(String(init?.body)) as Sent),
      token: new Headers(init?.headers).get('x-shopify-storefront-access-token'),
      signal: init?.signal ?? null
    };
    sent.push(body);
    const kind = body.query === DOCUMENTS.listProducts ? 'products' : 'collections';
    const all = kind === 'products' ? products : collections;
    const from = typeof body.variables.after === 'string' ? Number(body.variables.after) : 0;
    const handles = all.slice(from, from + Number(body.variables.first));
    const like = kind === 'products' ? productsPage1.data.products.nodes[0] : listCollections.data.collections.nodes[0];
    const nodes = handles.map((handle, i) => ({ ...like, id: `${like.id}-${from + i}`, handle }));
    const end = from + handles.length;
    return Response.json({
      data: {
        [kind]: {
          nodes,
          pageInfo: { hasNextPage: end < all.length, hasPreviousPage: from > 0, startCursor: String(from), endCursor: String(end) }
        }
      }
    });
  }) as typeof globalThis.fetch;
  return { sent, fetch };
}

const handles = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => `${prefix}-${i}`);

describe('the count of a store’s products and collections for the Export dialog (#3605)', () => {
  it('counts what the build would make pages of, in the connection’s market and with its public token', async () => {
    const publicToken = '0123456789abcdef0123456789abcdef';
    const { sent, fetch } = store(handles(48, 'product'), handles(7, 'collection'));
    expect(await countShopifyCatalogue({ ...LIVE, publicToken }, { fetch })).toEqual({
      ok: true,
      connectionId: 'store',
      products: { count: 48, more: false },
      collections: { count: 7, more: false }
    });
    expect(sent.map((b) => b.variables)).toEqual([
      expect.objectContaining({ first: 250, country: 'GB', language: 'EN' }),
      expect.objectContaining({ first: 250, country: 'GB', language: 'EN' })
    ]);
    expect(sent.map((b) => b.token)).toEqual([publicToken, publicToken]);
  });

  it('stops past the build’s limit, and says the store has more', async () => {
    const { sent, fetch } = store(handles(BUILT_CATALOGUE_LIMIT + 1, 'product'), handles(BUILT_CATALOGUE_LIMIT, 'collection'));
    expect(await countShopifyCatalogue(LIVE, { fetch })).toMatchObject({
      ok: true,
      products: { count: BUILT_CATALOGUE_LIMIT, more: true },
      collections: { count: BUILT_CATALOGUE_LIMIT, more: false }
    });
    // Pages of 250: three for 501 products, two for exactly 500 collections.
    expect(sent.filter((b) => b.query === DOCUMENTS.listProducts)).toHaveLength(3);
    expect(sent.filter((b) => b.query === DOCUMENTS.listCollections)).toHaveLength(2);
    // A big store is not read to its end.
    const big = store(handles(2000, 'product'), []);
    expect(await countShopifyCatalogue(LIVE, { fetch: big.fetch })).toMatchObject({
      ok: true,
      products: { count: BUILT_CATALOGUE_LIMIT, more: true },
      collections: { count: 0, more: false }
    });
    expect(big.sent.filter((b) => b.query === DOCUMENTS.listProducts)).toHaveLength(3);
  });

  it('leaves out the handles the build makes no page of, and counts each handle once', async () => {
    const { fetch } = store(['linen-throw', 'linen-throw', 'oak.board', 'café-mug'], ['summer', 'summer', 'winter sale', 'autumn']);
    expect(await countShopifyCatalogue(LIVE, { fetch })).toMatchObject({
      ok: true,
      products: { count: 2, more: false },
      collections: { count: 2, more: false }
    });
    // Past the limit, only a handle the build would make a page of is one more.
    const full = store([...handles(BUILT_CATALOGUE_LIMIT, 'product'), 'product-0', 'not.one'], []);
    expect(await countShopifyCatalogue(LIVE, { fetch: full.fetch })).toMatchObject({
      ok: true,
      products: { count: BUILT_CATALOGUE_LIMIT, more: false }
    });
  });

  it('counts as many as the build asks the store for', () => {
    const config = readFileSync('templates/sveltekit-brochure/files/vite.config.js', 'utf8');
    expect(config).toContain(`const CATALOG_LIMIT = ${BUILT_CATALOGUE_LIMIT};`);
  });

  it('gives no count for a store that doesn’t answer, or a count called off', async () => {
    const down = (async () => new Response('no', { status: 503 })) as typeof globalThis.fetch;
    expect(await countShopifyCatalogue(LIVE, { fetch: down })).toMatchObject({ ok: false });
    const job = new AbortController();
    job.abort();
    expect(await countShopifyCatalogue(LIVE, { fetch: store(handles(3, 'p'), []).fetch, signal: job.signal })).toEqual({
      ok: false,
      message: 'The count was stopped.',
      stopped: true
    });
  });

  it('stops both lists when it is called off, and the other list when one fails', async () => {
    const signals: AbortSignal[] = [];
    const hang = (async (_url: unknown, init?: RequestInit) => {
      signals.push(init!.signal!);
      return new Promise<Response>((_, reject) =>
        init!.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      );
    }) as typeof globalThis.fetch;
    const job = new AbortController();
    const counting = countShopifyCatalogue(LIVE, { fetch: hang, signal: job.signal });
    await vi.waitFor(() => expect(signals).toHaveLength(2));
    job.abort();
    expect(await counting).toEqual({ ok: false, message: 'The count was stopped.', stopped: true });
    expect(signals.every((s) => s.aborted)).toBe(true);
    // Collections refused at once while products are still being asked for: the products' request ends with it.
    signals.length = 0;
    const halfway = (async (url: unknown, init?: RequestInit) => {
      if (JSON.parse(String(init?.body)).query === DOCUMENTS.listCollections) return new Response('forbidden', { status: 403 });
      return hang(url as string, init);
    }) as typeof globalThis.fetch;
    expect(await countShopifyCatalogue(LIVE, { fetch: halfway })).toMatchObject({ ok: false });
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(true);
  });
});

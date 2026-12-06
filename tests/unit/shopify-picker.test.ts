/**
 * The Inspector's list of the store's products and collections (#3220), as the main process reads it: only the open
 * project's own connection, through the client's own documents, whatever the editor sends; what comes back; a demo
 * store's words looked for here; failures in plain words; and a listing stopped, or outlived by its project or connection.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShopifyConnection } from '@shared/shopify/connection';
import { DOCUMENTS } from '@shared/shopify/operations';
import { listShopifyCatalogue } from '../../src/main/shopify-catalogue';
import listCollections from './fixtures/shopify/list-collections.json';
import productsPage1 from './fixtures/shopify/list-products.page-1.json';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: {},
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {},
  utilityProcess: { fork: () => ({ on: () => undefined, once: () => undefined, postMessage: () => undefined, kill: () => true }) }
}));
const { createStarterState } = await import('@catalogue/starters');
const { ProjectSession } = await import('../../src/main/project/session');
const { Controller } = await import('../../src/main/controller');

const LIVE: ShopifyConnection = {
  connectionId: 'store',
  provider: 'shopify',
  mode: 'live',
  shopDomain: 'riverside-studio.myshopify.com',
  apiVersion: '2026-10'
};
const MOCK: ShopifyConnection = {
  connectionId: 'demo',
  provider: 'shopify',
  mode: 'mock',
  shopDomain: 'candles.mock.shop',
  apiVersion: '2026-10'
};

type Sent = { url: string; headers: Headers; body: { query: string; variables: Record<string, unknown> } };
function store(answer: unknown, status = 200) {
  const sent: Sent[] = [];
  const fetch = (async (url: unknown, init?: RequestInit) => {
    sent.push({ url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify(answer), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof globalThis.fetch;
  return { sent, fetch };
}

describe('a listing of the store', () => {
  it('asks the connection’s own address with the client’s own document, and gives back only what a choice needs', async () => {
    const { sent, fetch } = store(productsPage1);
    const r = await listShopifyCatalogue(
      LIVE,
      { kind: 'product', search: "soy men's: can", after: 'fixture-cursor', endpoint: 'https://evil.example', query: '{ shop { name } }' },
      { fetch }
    );
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('https://riverside-studio.myshopify.com/api/2026-10/graphql.json');
    expect(sent[0].body.query).toBe(DOCUMENTS.listProducts);
    expect(sent[0].body.variables).toMatchObject({ first: 25, after: 'fixture-cursor', query: 'soy* men* s* can*' });
    expect(r).toMatchObject({ ok: true, connectionId: 'store', cursor: 'fixture-products-after-page-1' });
    if (!r.ok) throw new Error(r.message);
    expect(r.items[0]).toEqual({ id: 'gid://shopify/Product/4444', handle: 'deep-orange-soy-candle', title: 'Deep Orange Soy Candle' });
  });

  it('lists collections the same way', async () => {
    const { sent, fetch } = store(listCollections);
    const r = await listShopifyCatalogue(LIVE, { kind: 'collection' }, { fetch });
    expect(sent[0].body.query).toBe(DOCUMENTS.listCollections);
    expect(sent[0].body.variables.query).toBeUndefined();
    expect(r).toMatchObject({
      ok: true,
      items: [
        { id: 'gid://shopify/Collection/616', handle: 'earthen-glow-vessels', title: 'Earthen Glow Vessels' },
        ...listCollections.data.collections.nodes.slice(1).map((n) => ({ id: n.id }))
      ]
    });
  });

  it('looks for a demo store’s words itself, since it lists everything whatever it is asked', async () => {
    const { sent, fetch } = store(productsPage1);
    const r = await listShopifyCatalogue(MOCK, { kind: 'product', search: 'ORANGE cand' }, { fetch });
    expect(sent[0].body.variables).toMatchObject({ first: 250 });
    expect(sent[0].body.variables.query).toBeUndefined();
    expect(r.ok && r.items.map((x) => x.handle)).toEqual(
      productsPage1.data.products.nodes.map((n) => n.handle).filter((h) => h.includes('orange') && h.includes('cand'))
    );
    expect(r.ok && r.items.length).toBeGreaterThan(0);
    // In its title alone, as well as in its handle.
    const renamed = structuredClone(productsPage1);
    renamed.data.products.nodes[1].title = 'Amber Glow';
    const titled = await listShopifyCatalogue(MOCK, { kind: 'product', search: 'amber' }, { fetch: store(renamed).fetch });
    expect(titled.ok && titled.items.map((x) => x.id)).toEqual([renamed.data.products.nodes[1].id]);
  });

  it('asks with the store’s public token, which never comes back', async () => {
    const publicToken = '0123456789abcdef0123456789abcdef';
    const { sent, fetch } = store(productsPage1);
    const r = await listShopifyCatalogue({ ...LIVE, publicToken }, { kind: 'product' }, { fetch });
    expect(sent[0].headers.get('x-shopify-storefront-access-token')).toBe(publicToken);
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r)).not.toContain(publicToken);
  });

  it('sends nothing for a request that is not one, or for no words at all', async () => {
    const { sent, fetch } = store(productsPage1);
    for (const bad of [
      null,
      {},
      { kind: 'page' },
      { kind: 'product', search: 7 },
      { kind: 'product', search: 'x'.repeat(101) },
      { kind: 'product', after: {} },
      { kind: 'product', after: 'x'.repeat(2001) }
    ])
      expect(await listShopifyCatalogue(LIVE, bad, { fetch })).toMatchObject({ ok: false });
    expect(await listShopifyCatalogue(LIVE, { kind: 'product', search: '":(' }, { fetch })).toMatchObject({ ok: true, items: [] });
    expect(sent).toEqual([]);
    // The longest cursor is one still.
    expect(await listShopifyCatalogue(LIVE, { kind: 'product', after: 'x'.repeat(2000) }, { fetch })).toMatchObject({ ok: true });
    expect(sent[0].body.variables.after).toHaveLength(2000);
  });

  it('says what went wrong in its own words', async () => {
    expect(
      await listShopifyCatalogue(LIVE, { kind: 'product' }, { fetch: store({ errors: [{ message: 'SENTINEL' }] }, 401).fetch })
    ).toEqual({ ok: false, message: 'The store refused the request. Check the connection’s public token.' });
    expect(await listShopifyCatalogue(LIVE, { kind: 'product' }, { fetch: store({ errors: [{ message: 'SENTINEL' }] }).fetch })).toEqual({
      ok: false,
      message: 'The store could not answer. Try again.'
    });
  });
});

describe('the controller', () => {
  const dirs: string[] = [];
  let c: InstanceType<typeof Controller>;
  let opening: string;
  const answers: Array<() => void> = [];
  const asked: string[] = [];
  const temp = () => {
    const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-shopify-picker-')));
    dirs.push(d);
    return d;
  };
  const open = async (shopify?: ShopifyConnection) => {
    const at = temp();
    const s = createStarterState('blank', 'Riverside Studio', false);
    if (shopify) s.site.shopify = shopify;
    await (await ProjectSession.create(at, s)).close();
    c = new Controller(() => null);
    c.send = () => undefined;
    partOf(c, 'lifecycle').startRuntime = async () => undefined;
    expect((await c.trustAndOpen(at)).ok).toBe(true);
    await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
    opening = c.openingKey!;
  };
  beforeEach(() => {
    env.userData = temp();
    answers.length = asked.length = 0;
    // Each request waits for the test to answer it, or for its signal.
    vi.stubGlobal(
      'fetch',
      (url: unknown, init?: RequestInit) =>
        new Promise<Response>((done, fail) => {
          asked.push(String(url));
          answers.push(() =>
            done(new Response(JSON.stringify(productsPage1), { status: 200, headers: { 'content-type': 'application/json' } }))
          );
          init?.signal?.addEventListener('abort', () => fail(init.signal!.reason));
        })
    );
  });
  afterEach(async () => {
    await c.close();
    vi.unstubAllGlobals();
    dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  });

  it('reads the open project’s store only, in the opening it is asked in', async () => {
    await open(MOCK);
    expect(await c.shopifyCatalogue({ kind: 'product' }, 'another opening')).toEqual({ ok: false, message: 'No project is open.' });
    const r = c.shopifyCatalogue({ kind: 'product', shopDomain: 'evil.mock.shop' }, opening, 'a');
    await vi.waitFor(() => expect(asked).toEqual(['https://candles.mock.shop/api']));
    answers[0]();
    expect(await r).toMatchObject({ ok: true, connectionId: 'demo' });
  });

  it('asks nothing while no store is connected', async () => {
    await open();
    expect(await c.shopifyCatalogue({ kind: 'product' }, opening)).toMatchObject({
      ok: false,
      message: expect.stringContaining('not connected to a Shopify store')
    });
    expect(asked).toEqual([]);
  });

  it('stops the listing it is told to, and no other', async () => {
    await open(MOCK);
    const a = c.shopifyCatalogue({ kind: 'product' }, opening, 'a');
    const b = c.shopifyCatalogue({ kind: 'product' }, opening, 'b');
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    c.stopShopifyCatalogue('a');
    expect(await a).toMatchObject({ ok: false, stopped: true });
    answers[1]();
    expect(await b).toMatchObject({ ok: true });
  });

  it('drops the answer of a store the project has closed on', async () => {
    await open(MOCK);
    const r = c.shopifyCatalogue({ kind: 'product' }, opening, 'a');
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await c.closeProject();
    expect(await r).toMatchObject({ ok: false });
  });

  it('drops one that came while the project was closing, before its listing was stopped', async () => {
    await open(MOCK);
    const r = c.shopifyCatalogue({ kind: 'product' }, opening, 'a');
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    const ends = vi.spyOn(c as unknown as { endExports(): void }, 'endExports').mockImplementation(() => undefined);
    await c.closeProject();
    expect(ends).toHaveBeenCalled();
    answers[0]();
    expect(await r).toEqual({ ok: false, message: 'The project was closed before the store answered.', stopped: true });
    ends.mockRestore();
  });

  it('drops the answer of a connection changed since, in the same opening', async () => {
    for (const change of [{ connectionId: 'other' }, { market: { country: 'GB', language: 'EN' } }] as Array<Partial<ShopifyConnection>>) {
      answers.length = asked.length = 0;
      await open(MOCK);
      const r = c.shopifyCatalogue({ kind: 'product' }, opening, 'a');
      await vi.waitFor(() => expect(asked).toHaveLength(1));
      const { session } = c as unknown as { session: { state: { site: { shopify?: ShopifyConnection } } } };
      session.state = { ...session.state, site: { ...session.state.site, shopify: { ...MOCK, ...change } } };
      answers[0]();
      expect(await r, JSON.stringify(change)).toEqual({
        ok: false,
        message: 'The site’s store connection changed before the store answered. Try again.'
      });
      expect(c.openingKey).toBe(opening);
      await c.close();
    }
  });
});

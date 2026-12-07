/**
 * The buyer's market in a website connected to a Shopify store (#3223), as the generator writes it: which files each
 * kind of site has, that they compile as Svelte 5, and the generated server code run as SvelteKit would run it, with the
 * buyer's market in a cookie. A server's storefront pages ask Shopify in each buyer's market and keep each answer under
 * it, so two countries asking for one product never see each other's prices; a static website's pages ask in it once
 * the page the visitor arrived at has started; the cart endpoint makes a new cart in the buyer's country; and the
 * Market Selector's endpoint answers the store's countries and languages, named in the buyer's market.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile, compileModule } from 'svelte/compiler';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { generateProject, RUNTIME_DIR, SHOPIFY_DIR } from '@generator/index';
import { CART_ENDPOINT_FILE, marketCookieName } from '@generator/shopify-cart';
import {
  MARKET_DEPENDENCY,
  MARKET_ENDPOINT_FILE,
  MARKET_SELECTOR_FILE,
  MARKET_TEXT_KEYS,
  SHOPIFY_MARKET_FILE
} from '@generator/shopify-market';
import { STOREFRONT_DIR } from '@generator/storefront';
import type { ShopifyConnection } from '@shared/shopify/connection';
import { operationName } from '@shared/shopify/operations';
import type { ProjectState } from '@shared/types';
import { VISITOR_TEXT_KEYS } from '@shared/visitor-text';
import product from './fixtures/shopify/product.single-variant.json';
import localization from './fixtures/shopify/localization.json';
import cartCreate from './fixtures/shopify/cart.create.json';

const LIVE: ShopifyConnection = {
  connectionId: 'store',
  provider: 'shopify',
  mode: 'live',
  shopDomain: 'harbour-lane.myshopify.com',
  apiVersion: '2026-10',
  publicToken: '0123456789abcdef0123456789abcdef',
  market: { country: 'US', language: 'EN' }
};
const PRIVATE_TOKEN = 'shpat_privatefixture0001';

const site = (more: Record<string, unknown> = {}): ProjectState => {
  const s = createStarterState('business', 'Harbour Lane', false);
  return { ...s, site: { ...s.site, shopify: LIVE, ...more } } as ProjectState;
};
const MARKET_FILES = [`${RUNTIME_DIR}/${SHOPIFY_MARKET_FILE}`, `${RUNTIME_DIR}/${MARKET_SELECTOR_FILE}`];

const roots: string[] = [];
afterAll(() => roots.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
afterEach(() => vi.unstubAllGlobals());

describe('the files of a site that sells', () => {
  it('give the layout the market and its selector after the footer, beside the cart', () => {
    const state = site();
    const files = generateProject(state) as Map<string, string>;
    for (const path of MARKET_FILES) expect(files.has(path), path).toBe(true);
    const layout = files.get('src/routes/+layout.svelte')!;
    expect(layout).toContain('const shopifyMarket = provideShopifyMarket(');
    expect(layout).toContain('market: () => shopifyMarket.current()');
    expect(layout).toMatch(/\{#if showFooter\}[\s\S]*<ShopifyMarketSelector market=\{shopifyMarket\} \/>\n\{\/if\}/);
    expect(layout).toContain(JSON.stringify(marketCookieName(state)));
    // A static website asks the store itself; a website with a server answers the store's markets from its own endpoint.
    expect(files.has(MARKET_ENDPOINT_FILE)).toBe(false);
    const node = generateProject(site({ deployTarget: 'node' })) as Map<string, string>;
    expect(node.has(MARKET_ENDPOINT_FILE)).toBe(true);
    expect(generateProject(site({ deployTarget: 'node' }), { instrument: true }).has(MARKET_ENDPOINT_FILE)).toBe(false);
    // Its styles, and the words it says among the store's.
    expect(files.get('src/lib/siteorigin/styles/site.css')).toContain(':where(.so-market)');
    for (const key of MARKET_TEXT_KEYS) expect(VISITOR_TEXT_KEYS, key).toContain(key);
    expect(files.get(`${RUNTIME_DIR}/visitor-text.js`)).toContain('storeMarketApply');
  });

  it('write none of it for a site that sells nothing', () => {
    const files = generateProject(site({ shopify: undefined })) as Map<string, string>;
    for (const path of [...MARKET_FILES, MARKET_ENDPOINT_FILE]) expect(files.has(path), path).toBe(false);
    expect(files.get('src/routes/+layout.svelte')).not.toContain('ShopifyMarketSelector');
    expect(files.get(`${RUNTIME_DIR}/visitor-text.js`)).not.toContain('storeMarketApply');
  });

  it('compile for the browser and the server, with the layout, in the website and the editor’s preview', () => {
    for (const instrument of [false, true]) {
      const files = generateProject(site({ deployTarget: 'node' }), { instrument });
      for (const path of [...MARKET_FILES, 'src/routes/+layout.svelte', `${STOREFRONT_DIR}/StorefrontPage.svelte`]) {
        const source = files.get(path)!;
        for (const generate of ['client', 'server'] as const) {
          const out = path.endsWith('.svelte.js')
            ? compileModule(source, { filename: path, generate })
            : compile(source, { filename: path, generate, runes: true });
          expect(
            out.warnings.map((w) => `${w.code}: ${w.message}`),
            `${path} (${generate}${instrument ? ', preview' : ''})`
          ).toEqual([]);
        }
      }
    }
  });
});

/** One generated module, built with the generated library as SvelteKit would, the stand-ins in `stubs` for SvelteKit's own. */
async function built<T>(
  state: ProjectState,
  entry: string,
  stubs: Record<string, string>,
  opts: { instrument?: boolean; prelude?: string } = {}
): Promise<T> {
  mkdirSync(resolve('.tmp'), { recursive: true });
  const dir = mkdtempSync(join(resolve('.tmp'), 'shopify-market-'));
  roots.push(dir);
  const files = generateProject(state, { instrument: opts.instrument });
  for (const [path, text] of files) {
    if (!path.startsWith(`${SHOPIFY_DIR}/`) && !path.startsWith(`${STOREFRONT_DIR}/`) && path !== entry) continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), String(text));
  }
  const alias: Record<string, string> = {};
  for (const [name, source] of Object.entries(stubs)) {
    const file = join(dir, `stub-${Object.keys(alias).length}.js`);
    writeFileSync(file, source);
    alias[name] = file;
  }
  const out = (await build({
    root: dir,
    configFile: false,
    logLevel: 'silent',
    resolve: { alias },
    define: { 'import.meta.env.SSR': 'true' },
    build: {
      write: false,
      minify: false,
      ssr: true,
      rolldownOptions: { input: join(dir, entry), preserveEntrySignatures: 'exports-only', output: { format: 'esm', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk')!;
  if (chunk.type !== 'chunk') throw new Error('no module');
  const file = join(dir, `built-${roots.length}.mjs`);
  writeFileSync(file, (opts.prelude ?? '') + chunk.code);
  return (await import(/* @vite-ignore */ pathToFileURL(file).href)) as T;
}

const KIT =
  'export const json = (data, init = {}) => new Response(JSON.stringify(data), { status: init.status ?? 200, headers: { "content-type": "application/json", ...(init.headers ?? {}) } });\nexport function error(status, message) { throw Object.assign(new Error(message), { status }); }\n';

/**
 * Shopify's Storefront API answering each request in the market it asks in: a price in each country's currency. `down`
 * fails every request to it, as a browser that cannot reach it does. A request with no body is for a file the host
 * serves: one of `files` by its path, else its not-found page.
 */
function storefront(
  opts: {
    missing?: Record<string, string[]>;
    empty?: boolean;
    down?: boolean;
    files?: Record<string, unknown>;
    meanwhile?: () => void;
  } = {}
) {
  const sent: Array<{ op: string; variables: Record<string, unknown>; headers: Record<string, string>; query: string }> = [];
  const read: string[] = [];
  const PRICES: Record<string, { amount: string; currencyCode: string }> = {
    US: { amount: '25.0', currencyCode: 'USD' },
    CA: { amount: '34.0', currencyCode: 'CAD' },
    GB: { amount: '20.0', currencyCode: 'GBP' },
    ZA: { amount: '450.0', currencyCode: 'ZAR' }
  };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (!init?.body) {
      read.push(String(url));
      const file = opts.files?.[String(url)];
      return file === undefined
        ? new Response('<!doctype html><title>Not found</title>', { status: 404, headers: { 'content-type': 'text/html' } })
        : typeof file === 'string'
          ? new Response(file, { status: 200, headers: { 'content-type': 'text/html' } })
          : Response.json(file);
    }
    if (opts.down) throw new TypeError('Failed to fetch');
    opts.meanwhile?.();
    const body = JSON.parse(String(init.body)) as { query: string; variables: Record<string, any> };
    const op = operationName(body.query);
    sent.push({
      op,
      variables: body.variables,
      headers: Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>)),
      query: body.query
    });
    const v = body.variables;
    let data: unknown;
    if (op === 'GetProduct' && opts.missing?.[v.country]?.includes(v.handle)) data = { data: { product: null } };
    else if (op === 'GetProduct') {
      const price = PRICES[v.country] ?? PRICES.US;
      const p = structuredClone(product.data.product) as Record<string, any>;
      p.priceRange = { minVariantPrice: price, maxVariantPrice: price };
      p.selectedOrFirstAvailableVariant.price = price;
      p.variants.nodes = p.variants.nodes.map((n: Record<string, unknown>) => ({ ...n, price }));
      p.title = v.language === 'FR' ? 'Bougie' : 'Candle';
      data = { data: { product: p } };
    } else if (op === 'GetLocalization') {
      // Each market's answer names the country it was asked in.
      const answer = structuredClone(localization.data.localization) as Record<string, any>;
      answer.country = { ...answer.country, isoCode: v.country ?? 'US' };
      data = { data: opts.empty ? {} : { localization: answer } };
    } else if (op === 'ListProducts' || op === 'ListCollections') {
      data = {
        data: {
          [op === 'ListProducts' ? 'products' : 'collections']: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [{ handle: `${String(v.country).toLowerCase()}-${op === 'ListProducts' ? 'candle' : 'candles'}` }]
          }
        }
      };
    } else if (op === 'CreateCart') data = cartCreate;
    else data = { errors: [{ message: `not here: ${op}` }] };
    return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  return Object.assign(sent, { read });
}

/** A request as a SvelteKit load or endpoint sees it, with the buyer's cookies. */
function event(path: string, cookies: Record<string, string> = {}) {
  const depends = vi.fn();
  return {
    params: { handle: path.split('/').filter(Boolean).pop() },
    url: new URL(`https://harbour-lane.example${path}`),
    cookies: { get: (name: string) => cookies[name] },
    setHeaders: vi.fn(),
    getClientAddress: () => '203.0.113.7',
    depends
  };
}

describe('a website with a server', () => {
  type Server = {
    page: (
      kind: string,
      e: unknown
    ) => Promise<{ storefront: { product: { title: string; priceRange: { minVariantPrice: { amount: string; currencyCode: string } } } } }>;
  };
  const s = site({ deployTarget: 'node' });
  const cookie = marketCookieName(s);
  const server = (token = '') =>
    built<Server>(s, `${STOREFRONT_DIR}/storefront.server.js`, {
      '$app/env/private': `export const SHOPIFY_STOREFRONT_PRIVATE_TOKEN = ${JSON.stringify(token)};`,
      '@sveltejs/kit': KIT
    });

  it('asks for one product in each buyer’s market and keeps each answer apart, so no country is shown another’s price', async () => {
    const { page } = await server();
    const sent = storefront();
    const shown = async (market?: string) => {
      const e = event('/products/candle/', market ? { [cookie]: market } : {});
      const data = await page('product', e);
      expect(e.depends).toHaveBeenCalledWith(MARKET_DEPENDENCY);
      const { minVariantPrice } = data.storefront.product.priceRange;
      return `${data.storefront.product.title} ${minVariantPrice.amount} ${minVariantPrice.currencyCode}`;
    };
    expect(await shown('CA-FR')).toBe('Bougie 34.0 CAD');
    expect(await shown('GB-EN')).toBe('Candle 20.0 GBP');
    expect(await shown('CA-EN')).toBe('Candle 34.0 CAD');
    // No choice, or one that is not a market: the site's own.
    expect(await shown()).toBe('Candle 25.0 USD');
    expect(sent.map((x) => [x.variables.country, x.variables.language])).toEqual([
      ['CA', 'FR'],
      ['GB', 'EN'],
      ['CA', 'EN'],
      ['US', 'EN']
    ]);
    // Asked again, the other way round: each from what was kept under its own market, nothing asked twice.
    expect(await shown('XX-EN')).toBe('Candle 25.0 USD');
    expect(await shown('CA-EN')).toBe('Candle 34.0 CAD');
    expect(await shown('GB-EN')).toBe('Candle 20.0 GBP');
    expect(await shown('CA-FR')).toBe('Bougie 34.0 CAD');
    expect(sent).toHaveLength(4);
  });

  it('lists the sitemap’s products in the site’s own market, whatever the buyer chose, asking once', async () => {
    const { handles } = (await server()) as unknown as { handles: (e: unknown, limit: number) => Promise<{ products: string[] }> };
    const sent = storefront();
    expect((await handles(event('/sitemap.xml', { [cookie]: 'CA-FR' }), 10)).products).toEqual(['us-candle']);
    expect((await handles(event('/sitemap.xml', { [cookie]: 'GB-EN' }), 10)).products).toEqual(['us-candle']);
    expect(sent.map((x) => [x.op, x.variables.country])).toEqual([
      ['ListProducts', 'US'],
      ['ListCollections', 'US']
    ]);
  });

  it('asks in the buyer’s market with the store’s private token too', async () => {
    const { page } = await server(PRIVATE_TOKEN);
    const sent = storefront();
    await page('product', event('/products/candle/', { [cookie]: 'GB-EN' }));
    expect(sent[0].headers['Shopify-Storefront-Private-Token']).toBe(PRIVATE_TOKEN);
    expect(sent[0].variables).toMatchObject({ handle: 'candle', country: 'GB', language: 'EN' });
  });

  it('makes a new cart in the buyer’s country, asking in their market', async () => {
    const { POST } = await built<{ POST: (e: unknown) => Promise<Response> }>(s, CART_ENDPOINT_FILE, { '@sveltejs/kit': KIT });
    const sent = storefront();
    const origin = 'https://harbour-lane.example';
    const url = new URL(`${origin}/api/siteorigin/cart`);
    const request = new Request(url, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'add', lines: [{ merchandiseId: 'gid://shopify/ProductVariant/24460', quantity: 1 }] })
    });
    const values = new Map([[cookie, 'CA-FR']]);
    const res = await POST({
      request,
      url,
      cookies: {
        get: (n: string) => values.get(n),
        set: (n: string, v: string) => values.set(n, v),
        delete: (n: string) => values.delete(n)
      }
    });
    expect(res.status).toBe(200);
    expect(sent.map((x) => x.op)).toEqual(['CreateCart']);
    expect(sent[0].variables).toMatchObject({ country: 'CA', language: 'FR', input: { buyerIdentity: { countryCode: 'CA' } } });
  });

  it('answers the store’s countries and languages in the buyer’s market, keeping each a while', async () => {
    const { GET } = await built<{ GET: (e: unknown) => Promise<Response> }>(s, MARKET_ENDPOINT_FILE, {
      '$app/env/private': `export const SHOPIFY_STOREFRONT_PRIVATE_TOKEN = ${JSON.stringify(PRIVATE_TOKEN)};`,
      '@sveltejs/kit': KIT
    });
    const sent = storefront();
    const ask = async (market?: string) => {
      const res = await GET({
        cookies: { get: (n: string) => (n === cookie ? market : undefined) },
        getClientAddress: () => '203.0.113.7'
      });
      expect(res.headers.get('cache-control')).toBe('private, no-cache');
      return ((await res.json()) as { localization: { country: { isoCode: string } } }).localization.country.isoCode;
    };
    expect(await ask('CA-FR')).toBe('CA');
    expect(await ask('CA-FR')).toBe('CA');
    expect(await ask('CA-EN')).toBe('CA');
    expect(await ask()).toBe('US');
    expect(sent.map((x) => [x.op, x.variables.country, x.variables.language, x.headers['Shopify-Storefront-Private-Token']])).toEqual([
      ['GetLocalization', 'CA', 'FR', PRIVATE_TOKEN],
      ['GetLocalization', 'CA', 'EN', PRIVATE_TOKEN],
      ['GetLocalization', 'US', 'EN', PRIVATE_TOKEN]
    ]);
    // Each country's own first language is asked for, which the selector falls back on.
    expect(sent[0].query).toContain('defaultLanguage');
  });

  it('keeps no answer without the store’s countries, and says the store did not answer', async () => {
    const { GET } = await built<{ GET: (e: unknown) => Promise<Response> }>(s, MARKET_ENDPOINT_FILE, {
      '$app/env/private': 'export const SHOPIFY_STOREFRONT_PRIVATE_TOKEN = "";',
      '@sveltejs/kit': KIT
    });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const get = () => GET({ cookies: { get: () => 'GB-EN' }, getClientAddress: () => '203.0.113.7' });
    storefront({ empty: true });
    const failed = await get();
    expect(failed.status).toBe(502);
    expect(failed.headers.get('cache-control')).toBe('private, no-store');
    const sent = storefront();
    expect((await get()).status).toBe(200);
    expect(sent).toHaveLength(1);
    quiet.mockRestore();
  });
});

describe('a static website', () => {
  type Answer = { kind?: string; product: { title: string; priceRange: { minVariantPrice: { currencyCode: string } } } };
  type Data = { storefront: Answer | null; foreign?: boolean; failed?: boolean; held?: Answer | null };
  type Built = { kind: string; handle: string; market: { country: string; language: string } | null; storefront: Answer | null };
  type Ask = {
    page: (kind: string, e: unknown) => Promise<Data>;
    ask: (kind: string, o: unknown) => Promise<Answer | null>;
    built: (kind: string, e: unknown) => Promise<Built>;
    refresh: (kind: string, o: unknown) => Promise<{ now: Answer | null; still: () => boolean }>;
  };
  const s = site();
  const own = site({ shopify: { ...LIVE, market: undefined } });
  const BUILT = '/products/candle/built.json';

  /** ask.js in a visitor's browser that arrived at `arrived`, a page the build made, with the buyer's market in its cookie. */
  async function browser(arrived: string, market: string | null, state = s) {
    const prelude = `globalThis.document = { cookie: ${JSON.stringify(market ? `theme=dark; ${marketCookieName(state)}=${market}` : 'theme=dark')}, querySelector: () => ({}) };\nglobalThis.location = { pathname: ${JSON.stringify(arrived)} };\n`;
    return built<Ask>(
      state,
      `${STOREFRONT_DIR}/ask.js`,
      { '$app/env': 'export const building = false;\nexport const dev = false;', '@sveltejs/kit': KIT },
      { prelude }
    );
  }

  /** ask.js while the build makes the pages of `catalog`'s handles, in the market `catalog` says the store answered in. */
  const building = (
    state: ProjectState,
    catalog: { products: string[]; collections: string[]; market: { country: string; language: string } | null }
  ) =>
    built<Ask>(
      state,
      `${STOREFRONT_DIR}/ask.js`,
      { '$app/env': 'export const building = true;\nexport const dev = false;', '@sveltejs/kit': KIT },
      { prelude: `globalThis.__SO_CATALOG__ = ${JSON.stringify(catalog)};\n` }
    );
  /** A request for `path`, the page of `handle` or the file beside it. */
  const answer = (path: string, handle = 'candle') => ({ ...event(path), params: { handle }, fetch: globalThis.fetch });
  const load = (ask: Ask, path: string) => {
    const e = event(path);
    return ask.page('product', { ...e, fetch: globalThis.fetch }).then((data) => ({ data, e }));
  };

  it('starts the page the visitor arrived at with the build’s answer, in the site’s market, then asks every later one in the buyer’s', async () => {
    const ask = await browser('/products/candle/', 'CA-FR');
    const sent = storefront();
    const first = await load(ask, '/products/candle/');
    expect(first.e.depends).toHaveBeenCalledWith(MARKET_DEPENDENCY);
    // The build's answer, which its HTML shows: not to be left on screen should asking again in Canada fail.
    expect(first.data.storefront?.product.priceRange.minVariantPrice.currencyCode).toBe('USD');
    expect(first.data.foreign).toBe(true);
    const next = await load(ask, '/products/lamp/');
    expect(next.data.storefront?.product.priceRange.minVariantPrice.currencyCode).toBe('CAD');
    expect(next.data.storefront?.product.title).toBe('Bougie');
    expect(next.data.foreign).toBe(false);
    // Back to the page it arrived at: asked in the buyer's market now.
    const back = await load(ask, '/products/candle/');
    expect(back.data.storefront?.product.priceRange.minVariantPrice.currencyCode).toBe('CAD');
    expect(sent.map((x) => x.variables.country)).toEqual(['US', 'CA', 'CA']);
  });

  it('starts a page the build found nothing for as its HTML does, then lets it ask in the buyer’s market, never calling it not found', async () => {
    const ask = await browser('/products/candle/', 'CA-FR');
    // The site's own market does not sell it; Canada does.
    const sent = storefront({ missing: { US: ['candle'], CA: ['gone'] } });
    const first = await load(ask, '/products/candle/');
    expect(first.data).toEqual({ storefront: null });
    // StorefrontPage's \`again\`, once the page has started: asked in the buyer's market.
    const again = (await ask.ask('product', {
      handle: 'candle',
      url: new URL('https://harbour-lane.example/products/candle/'),
      fetch: globalThis.fetch
    }))!;
    expect(again.product.priceRange.minVariantPrice.currencyCode).toBe('CAD');
    expect(sent.map((x) => x.variables.country)).toEqual(['US', 'CA']);
    // A later page the store has no such product for is not found.
    await expect(load(ask, '/products/gone/')).rejects.toMatchObject({ status: 404 });
  });

  it('asks in the site’s own market for a buyer who chose none, never calling its first page another market’s', async () => {
    const ask = await browser('/products/candle/', null);
    const sent = storefront();
    const first = await load(ask, '/products/candle/');
    expect(first.data.foreign).toBe(false);
    await load(ask, '/products/lamp/');
    expect(sent.map((x) => [x.variables.country, x.variables.language])).toEqual([
      ['US', 'EN'],
      ['US', 'EN']
    ]);
  });

  it('asks for the page the visitor arrived at as the build did on a site with no market of its own, whatever the buyer’s cookie says (#3625)', async () => {
    const own = site({ shopify: { ...LIVE, market: undefined } });
    const ask = await browser('/products/candle/', 'ZA-EN', own);
    const sent = storefront();
    await load(ask, '/products/candle/');
    // The build asked with no market (the store's own default), so the request SvelteKit replays from the HTML has none.
    expect(sent.map((x) => [x.variables.country, x.variables.language])).toEqual([[undefined, undefined]]);
    // Every later page asks in the buyer's market.
    await load(ask, '/products/lamp/');
    expect(sent.map((x) => [x.variables.country, x.variables.language])).toEqual([
      [undefined, undefined],
      ['ZA', 'EN']
    ]);
    // The shop's own page, which has no file beside it, replays the build's question too.
    const shop = await browser('/shop/', 'ZA-EN', own);
    const asked = storefront();
    await shop.page('shop', { ...event('/shop/'), params: {}, fetch: globalThis.fetch });
    expect(asked.map((x) => [x.op, x.variables.country, x.variables.language])).toEqual([
      ['ListProducts', undefined, undefined],
      ['ListCollections', undefined, undefined]
    ]);
  });

  it('never shows an arrived page’s refresh asked in a market the buyer has since left (#3625)', async () => {
    const ask = await browser('/products/candle/', 'CA-FR', own);
    const about = { handle: 'candle', url: new URL('https://harbour-lane.example/products/candle/') };
    const choose = (market: string) =>
      ((globalThis as unknown as { document: { cookie: string } }).document.cookie = `${marketCookieName(own)}=${market}`);
    storefront();
    const kept = await ask.refresh('product', about);
    expect(kept.now?.product.title).toBe('Bougie');
    expect(kept.still()).toBe(true);
    // Chosen again as it was: still theirs.
    choose('CA-FR');
    expect(kept.still()).toBe(true);
    // The buyer chooses Great Britain, or French in another country, after the answer came but before the page took it.
    choose('GB-EN');
    expect(kept.still()).toBe(false);
    choose('CA-EN');
    expect(kept.still()).toBe(false);
    // Or the choice is gone, and the page is the site's own market's again.
    (globalThis as unknown as { document: { cookie: string } }).document.cookie = '';
    expect(kept.still()).toBe(false);
    // Or while it was on its way.
    choose('CA-FR');
    storefront({ meanwhile: () => choose('GB-EN') });
    expect((await ask.refresh('product', about)).still()).toBe(false);
  });

  it('writes what the build was answered beside each page it makes, asked once, with the market the store answered in (#3625)', async () => {
    const make = await building(own, { products: ['candle'], collections: [], market: { country: 'ZA', language: 'EN' } });
    const sent = storefront();
    // The file beside the page: the store asked with no market, as the site has none, and the market it answered in.
    const file = await make.built('product', answer(BUILT));
    expect(file).toMatchObject({
      kind: 'product',
      handle: 'candle',
      market: { country: 'ZA', language: 'EN' },
      storefront: { product: { title: 'Candle' } }
    });
    expect(sent.map((x) => [x.variables.country, x.variables.language])).toEqual([[undefined, undefined]]);
    // The page asks for the file, which is what its HTML holds: no question of its own to the store.
    const page = storefront({ files: { [BUILT]: file } });
    const made = await make.page('product', answer('/products/candle/'));
    expect(made.storefront?.product.title).toBe('Candle');
    expect(page.read).toEqual([BUILT]);
    expect(page.length).toBe(0);
    // Only the handles the build makes pages of.
    await expect(make.built('product', answer('/products/lamp/built.json', 'lamp'))).rejects.toMatchObject({ status: 404 });
    // A store that does not answer while it is built leaves the file with nothing in it, never a broken build.
    storefront({ down: true });
    expect((await make.built('product', answer(BUILT))).storefront).toBeNull();
  });

  it('starts the page the visitor arrived at from the file the build wrote beside it, asking the store nothing, whatever the buyer’s cookie says (#3625)', async () => {
    const file: Built = {
      kind: 'product',
      handle: 'candle',
      market: { country: 'ZA', language: 'EN' },
      storefront: { kind: 'product', product: { title: 'Candle', priceRange: { minVariantPrice: { currencyCode: 'ZAR' } } } }
    };
    // A buyer who chose the market the build was answered in: theirs, so it stays should asking again fail.
    const same = await browser('/products/candle/', 'ZA-EN', own);
    const sent = storefront({ files: { [BUILT]: file } });
    const first = await load(same, '/products/candle/');
    expect(first.data).toEqual({ storefront: file.storefront, foreign: false });
    expect(sent.read).toEqual([BUILT]);
    expect(sent.length).toBe(0);
    // One who chose another: not theirs, never left on screen.
    const other = await browser('/products/candle/', 'CA-FR', own);
    expect((await load(other, '/products/candle/')).data).toEqual({ storefront: file.storefront, foreign: true });
    // The same country in another language is another market: its text is not the build's.
    expect((await load(await browser('/products/candle/', 'ZA-AF', own), '/products/candle/')).data.foreign).toBe(true);
    // A build that could not say what the store's default market is: theirs only for a buyer who chose none.
    const unsure = { ...file, market: null };
    storefront({ files: { [BUILT]: unsure } });
    expect((await load(await browser('/products/candle/', 'ZA-EN', own), '/products/candle/')).data.foreign).toBe(true);
    expect((await load(await browser('/products/candle/', null, own), '/products/candle/')).data.foreign).toBe(false);
  });

  it('keeps showing a product the build made when a link to it finds the store down, in the buyer’s market alone, and keeps its title in any other (#3625)', async () => {
    const file: Built = {
      kind: 'product',
      handle: 'candle',
      market: { country: 'US', language: 'EN' },
      storefront: { kind: 'product', product: { title: 'Candle', priceRange: { minVariantPrice: { currencyCode: 'USD' } } } }
    };
    // The visitor arrived at another page, then followed a link to this one: each browser holds its buyer's cookie.
    const visit = (market: string | null) => browser('/', market);
    const sent = storefront({ down: true, files: { [BUILT]: file } });
    expect((await load(await visit('US-EN'), '/products/candle/')).data).toEqual({ storefront: file.storefront });
    expect(sent.read).toEqual([BUILT]);
    expect((await load(await visit(null), '/products/candle/')).data).toEqual({ storefront: file.storefront });
    // Another market's prices are never shown: the page says the store could not be reached, under the product's title.
    expect((await load(await visit('CA-FR'), '/products/candle/')).data).toEqual({ storefront: null, failed: true, held: file.storefront });
    // A product the build made no page of: the host's not-found page is no answer.
    expect((await load(await visit('US-EN'), '/products/lamp/')).data).toEqual({ storefront: null, failed: true, held: null });
    // A host that answers every address with a page of its own, or a file of another product's.
    storefront({ down: true, files: { [BUILT]: '<!doctype html><title>Shop</title>' } });
    expect((await load(await visit('US-EN'), '/products/candle/')).data).toEqual({ storefront: null, failed: true, held: null });
    storefront({ down: true, files: { [BUILT]: { ...file, handle: 'lamp' } } });
    expect((await load(await visit('US-EN'), '/products/candle/')).data).toEqual({ storefront: null, failed: true, held: null });
    // A store that answers is asked alone: the file is not read.
    const up = storefront({ files: { [BUILT]: file } });
    expect((await load(await visit('US-EN'), '/products/candle/')).data.storefront?.product.title).toBe('Candle');
    expect(up.read).toEqual([]);
  });
});

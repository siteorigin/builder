/**
 * The cart in a website connected to a Shopify store (#3221): which files the generator writes for each kind of site
 * (static or with a server, published or the editor's preview, a live store or a Mock.shop demo, none for a site that
 * sells nothing), that each compiles as Svelte 5, how the layout makes the one cart every page shares, that a page
 * asking for plain HTML still runs it, and the endpoint a website with a server keeps the cart's ID behind: an HttpOnly
 * cookie, a page of the same website alone, and nothing of the ID in what it answers.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile, compileModule } from 'svelte/compiler';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { cartAddressTaken, generateProject, RUNTIME_DIR, SHOPIFY_DIR } from '@generator/index';
import {
  CART_CONTENTS_FILE,
  CART_DRAWER_FILE,
  CART_ENDPOINT_FILE,
  CART_PAGE_FILE,
  CART_TEXT_KEYS,
  SHOPIFY_CART_FILE,
  cartCookieName,
  cartStorageKey
} from '@generator/shopify-cart';
import { holdingState } from '@generator/holding';
import { staticHtmlReason, staticHtmlVerdict } from '@generator/static-pages';
import type { EditOperation } from '@shared/ops';
import type { ShopifyConnection } from '@shared/shopify/connection';
import { operationName } from '@shared/shopify/operations';
import { VISITOR_TEXT_KEYS } from '@shared/visitor-text';
import type { ProjectState } from '@shared/types';
import type { CartResponse } from '@shared/shopify/cart';
import cartCreate from './fixtures/shopify/cart.create.json';
import cartGet from './fixtures/shopify/cart.get.json';
import cartNotFound from './fixtures/shopify/cart.not-found.json';

const LIVE: ShopifyConnection = {
  connectionId: 'store',
  provider: 'shopify',
  mode: 'live',
  shopDomain: 'harbour-lane.myshopify.com',
  apiVersion: '2026-10',
  publicToken: '0123456789abcdef0123456789abcdef'
};
const MOCK: ShopifyConnection = {
  connectionId: 'demo',
  provider: 'shopify',
  mode: 'mock',
  shopDomain: 'candles.mock.shop',
  apiVersion: '2026-10'
};
const SECRET = 'fixturekey0001';

const site = (shopify?: unknown, more: Record<string, unknown> = {}): ProjectState => {
  const s = createStarterState('business', 'Harbour Lane', false);
  return { ...s, site: { ...s.site, ...more, ...(shopify === undefined ? {} : { shopify }) } } as ProjectState;
};
const CART_FILES = [
  `${RUNTIME_DIR}/${SHOPIFY_CART_FILE}`,
  `${RUNTIME_DIR}/${CART_CONTENTS_FILE}`,
  `${RUNTIME_DIR}/${CART_DRAWER_FILE}`,
  CART_PAGE_FILE
];
const cartFiles = (files: Map<string, string>) =>
  [...files.keys()].filter((p) => CART_FILES.includes(p) || p === CART_ENDPOINT_FILE).sort();
const layout = (files: Map<string, string>) => files.get('src/routes/+layout.svelte')!;
const visitorText = (files: Map<string, string>) => files.get(`${RUNTIME_DIR}/visitor-text.js`)!;

const roots: string[] = [];
afterAll(() => roots.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
afterEach(() => vi.unstubAllGlobals());

describe('the files a site that sells has', () => {
  it('writes the cart, its drawer and its page for a static website, and keeps the cart’s ID in the browser', () => {
    const s = site(LIVE);
    const files = generateProject(s);
    expect(cartFiles(files)).toEqual([...CART_FILES].sort());
    const l = layout(files);
    // One cart, made by the layout for every page, and one drawer.
    expect(l.match(/provideShopifyCart\(/g)).toHaveLength(1);
    expect(l.match(/<ShopifyCartDrawer /g)).toHaveLength(1);
    expect(l).toContain(`storageKey: ${JSON.stringify(cartStorageKey(s, false))}`);
    expect(l).toContain('endpoint: null');
    expect(l).toContain('checkout: "live"');
    expect(l).toContain('cartPage: resolve("/cart/")');
    expect(l).toContain('startCartButton(shopifyCart');
    expect(files.get('src/lib/siteorigin/styles/site.css')).toContain('.so-cart-drawer');
    for (const key of CART_TEXT_KEYS) expect(visitorText(files), key).toContain(`"${key}"`);
    // The public token may be in the website's pages; nothing else of the store is.
    expect(l).toContain(LIVE.publicToken);
  });

  it('keeps the cart’s ID behind an endpoint on a website with a server, but not in the editor’s preview', () => {
    const s = site(LIVE, { deployTarget: 'node' });
    const published = generateProject(s);
    expect(cartFiles(published)).toEqual([...CART_FILES, CART_ENDPOINT_FILE].sort());
    expect(layout(published)).toContain('endpoint: resolve("/api/siteorigin/cart")');
    expect(published.get(CART_ENDPOINT_FILE)).toContain(JSON.stringify(cartCookieName(s)));
    const preview = generateProject(s, { instrument: true });
    expect(cartFiles(preview)).toEqual([...CART_FILES].sort());
    expect(layout(preview)).toContain('endpoint: null');
    // The preview keeps a cart of its own, and never checks out.
    expect(layout(preview)).toContain(`storageKey: ${JSON.stringify(cartStorageKey(s, true))}`);
    expect(cartStorageKey(s, true)).not.toBe(cartStorageKey(s, false));
    expect(layout(preview)).toContain('checkout: "preview"');
  });

  it('labels a Mock.shop store’s checkout a demo', () => {
    expect(layout(generateProject(site(MOCK)))).toContain('checkout: "demo"');
    expect(layout(generateProject(site(MOCK), { instrument: true }))).toContain('checkout: "preview"');
  });

  it('keys the browser’s storage and the cookie to the project, the path it is published under and the store', () => {
    const a = site(LIVE);
    const keys = [
      cartStorageKey(a, false),
      cartStorageKey({ ...a, site: { ...a.site, shopify: MOCK } } as ProjectState, false),
      cartStorageKey({ ...a, site: { ...a.site, baseUrl: 'https://example.com/shop/' } } as ProjectState, false),
      cartStorageKey({ ...a, manifest: { ...a.manifest, projectId: 'another' } } as ProjectState, false)
    ];
    expect(new Set(keys).size).toBe(4);
    expect(cartCookieName(a)).toMatch(/^so-cart-[0-9a-z]+$/);
    expect(cartCookieName(a)).toBe(cartCookieName(a));
    expect(cartCookieName(site(LIVE))).not.toBe(cartCookieName(a));
  });

  it('writes none of it for a site that sells nothing, or with a connection it cannot use', () => {
    for (const s of [
      site(),
      site({ ...LIVE, shopDomain: 'evil.example' }),
      site({ ...LIVE, privateToken: 'shpss_x' }, { deployTarget: 'node' })
    ]) {
      const files = generateProject(s);
      expect(cartFiles(files)).toEqual([]);
      expect(layout(files)).not.toContain('ShopifyCart');
      expect(files.get('src/lib/siteorigin/styles/site.css')).not.toContain('so-cart');
      for (const key of CART_TEXT_KEYS) expect(visitorText(files), key).not.toContain(`"${key}"`);
    }
  });

  it('leaves /cart/ to a page of the site’s own there, keeping the drawer', () => {
    let s = site(LIVE);
    const r = applyOperations(s, [{ type: 'page.create', title: 'Cart', route: '/cart' } as EditOperation]);
    s = r.state;
    expect(cartAddressTaken(s)).toBe(true);
    const files = generateProject(s);
    expect(files.get(CART_PAGE_FILE)).not.toContain('getShopifyCart');
    expect(layout(files)).toContain('cartPage: null');
    expect(files.has(`${RUNTIME_DIR}/${CART_DRAWER_FILE}`)).toBe(true);
  });

  it('runs every page’s scripts, so the cart works on a page that asks for plain HTML', () => {
    const s = site(LIVE);
    const home = s.site.homePageId;
    const plain = applyOperations(s, [{ type: 'page.update', pageId: home, preferStaticHtml: true } as EditOperation]).state;
    const verdict = staticHtmlVerdict(plain, home);
    expect(verdict).toEqual({ static: false, blocker: 'cart' });
    if (!verdict.static) expect(staticHtmlReason(verdict)).toMatch(/cart/);
    expect(staticHtmlVerdict({ ...plain, site: { ...plain.site, shopify: undefined } } as ProjectState, home)).not.toMatchObject({
      blocker: 'cart'
    });
  });

  it('sells nothing while the site is held (Coming soon, Maintenance)', () => {
    for (const visibility of ['coming-soon', 'maintenance']) {
      const held = holdingState(site(LIVE, { visibility, deployTarget: 'node' }));
      expect(held.site.shopify, visibility).toBeUndefined();
      expect(cartFiles(generateProject(held)), visibility).toEqual([]);
    }
  });

  it('gives the cart a group of its own among the visitor text, every piece of it', () => {
    expect(CART_TEXT_KEYS.length).toBeGreaterThan(20);
    expect(CART_TEXT_KEYS.every((k) => (VISITOR_TEXT_KEYS as readonly string[]).includes(k))).toBe(true);
  });
});

describe('the generated cart, as Svelte 5', () => {
  it('compiles for the browser and the server, the layout with it', () => {
    for (const instrument of [false, true]) {
      const files = generateProject(site(LIVE, { deployTarget: 'node' }), { instrument });
      for (const path of [...CART_FILES, 'src/routes/+layout.svelte']) {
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

describe('the endpoint of a website with a server', () => {
  /** The endpoint, built with the generated library as SvelteKit would, with `json` standing in for SvelteKit's. */
  async function endpoint() {
    mkdirSync(resolve('.tmp'), { recursive: true });
    const dir = mkdtempSync(join(resolve('.tmp'), 'shopify-cart-endpoint-'));
    roots.push(dir);
    const s = site(LIVE, { deployTarget: 'node' });
    const files = generateProject(s);
    for (const [path, text] of files) {
      if (!path.startsWith(`${SHOPIFY_DIR}/`) && path !== CART_ENDPOINT_FILE) continue;
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    writeFileSync(
      join(dir, 'kit.js'),
      'export const json = (data, init = {}) => new Response(JSON.stringify(data), { status: init.status ?? 200, headers: { "content-type": "application/json", ...(init.headers ?? {}) } });\n'
    );
    const out = (await build({
      root: dir,
      configFile: false,
      logLevel: 'silent',
      resolve: { alias: { '@sveltejs/kit': join(dir, 'kit.js') } },
      build: {
        write: false,
        minify: false,
        ssr: true,
        rolldownOptions: {
          input: join(dir, CART_ENDPOINT_FILE),
          preserveEntrySignatures: 'exports-only',
          output: { format: 'esm', codeSplitting: false }
        }
      }
    })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
    const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk')!;
    if (chunk.type !== 'chunk') throw new Error('no endpoint');
    writeFileSync(join(dir, 'endpoint.mjs'), chunk.code);
    return {
      module: (await import(/* @vite-ignore */ pathToFileURL(join(dir, 'endpoint.mjs')).href)) as {
        POST: (event: unknown) => Promise<Response>;
        prerender: boolean;
        trailingSlash: string;
      },
      cookie: cartCookieName(s)
    };
  }

  /** SvelteKit's cookies, in memory, with every set and delete kept. */
  function jar(initial: Record<string, string> = {}) {
    const values = new Map(Object.entries(initial));
    const calls: Array<[string, string, unknown]> = [];
    return {
      values,
      calls,
      get: (name: string) => values.get(name),
      set: (name: string, value: string, opts: unknown) => {
        values.set(name, value);
        calls.push(['set', name, opts]);
      },
      delete: (name: string, opts: unknown) => {
        values.delete(name);
        calls.push(['delete', name, opts]);
      }
    };
  }

  const ORIGIN = 'https://harbour-lane.example';
  const URL_ = new URL(`${ORIGIN}/api/siteorigin/cart`);
  const post = (body: unknown, headers: Record<string, string> = { origin: ORIGIN, 'content-type': 'application/json' }) =>
    new Request(URL_, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });

  /** Shopify, answering from fixtures by operation name. */
  function shopify(...answers: Array<[string, unknown] | Error>) {
    const sent: Array<{ op: string; variables: Record<string, unknown> }> = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> };
      sent.push({ op: operationName(body.query), variables: body.variables });
      const next = answers.shift();
      if (!next) throw new Error('nothing more to answer');
      if (next instanceof Error) throw next;
      expect(next[0]).toBe(operationName(body.query));
      return new Response(JSON.stringify(next[1]), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    return sent;
  }

  it('makes the cart with the first add, keeping its ID in an HttpOnly cookie for this endpoint alone, and answers without it', async () => {
    const { module, cookie } = await endpoint();
    expect(module.prerender).toBe(false);
    expect(module.trailingSlash).toBe('never');
    const sent = shopify(['CreateCart', cartCreate]);
    const cookies = jar();
    const res = await module.POST({
      request: post({ type: 'add', lines: [{ merchandiseId: 'gid://shopify/ProductVariant/24460', quantity: 1 }] }),
      cookies,
      url: URL_
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const text = await res.text();
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('gid://shopify/Cart/');
    expect(JSON.parse(text).cart.totalQuantity).toBe(1);
    expect(sent.map((s) => s.op)).toEqual(['CreateCart']);
    expect(sent[0].variables).toMatchObject({ input: { lines: [{ merchandiseId: 'gid://shopify/ProductVariant/24460', quantity: 1 }] } });
    expect(cookies.calls).toEqual([
      ['set', cookie, { path: '/api/siteorigin/cart', httpOnly: true, sameSite: 'lax', maxAge: 60 * 60 * 24 * 30 }]
    ]);
    expect(cookies.values.get(cookie)).toBe('gid://shopify/Cart/c1-fixture0001?key=fixturekey0001');
  });

  it('reads the cart its cookie names, and forgets one Shopify no longer has', async () => {
    const { module, cookie } = await endpoint();
    const sent = shopify(['GetCart', cartGet], ['GetCart', cartNotFound]);
    const cookies = jar({ [cookie]: 'gid://shopify/Cart/c1-fixture0001?key=fixturekey0001' });
    const answer = await (await module.POST({ request: post({ type: 'read' }), cookies, url: URL_ })).text();
    expect(answer).not.toContain(SECRET);
    expect(answer).not.toContain('gid://shopify/Cart/');
    const read = JSON.parse(answer) as CartResponse;
    expect(read.cart!.discountCodes).toEqual([{ code: 'NOPE', applicable: false }]);
    expect(sent[0].variables.cartId).toBe('gid://shopify/Cart/c1-fixture0001?key=fixturekey0001');
    const gone = await (await module.POST({ request: post({ type: 'read' }), cookies, url: URL_ })).json();
    expect(gone).toEqual({ cart: null, expired: true, userErrors: [], warnings: [] });
    expect(cookies.values.has(cookie)).toBe(false);
    expect(cookies.calls.at(-1)).toEqual(['delete', cookie, { path: '/api/siteorigin/cart', httpOnly: true, sameSite: 'lax' }]);
  });

  it('refuses a request from another site, of another type, too large, or not one of the cart’s commands, before anything is sent', async () => {
    const { module } = await endpoint();
    const sent = shopify();
    const cookies = jar();
    const cases: Array<[Request, number]> = [
      [post({ type: 'read' }, { origin: 'https://evil.example', 'content-type': 'application/json' }), 403],
      [post({ type: 'read' }, { 'content-type': 'application/json' }), 403],
      [post({ type: 'read' }, { origin: ORIGIN, 'content-type': 'text/plain' }), 415],
      [post({ type: 'read' }, { origin: ORIGIN, 'content-type': 'application/jsonx' }), 415],
      [post('x'.repeat(20000)), 413],
      // Counted in bytes, not characters: 9,000 two-byte letters are 18,000 bytes.
      [post({ type: 'read', note: 'é'.repeat(9000) }), 413],
      [post('{not json'), 400],
      [post({ type: 'read', cartId: 'gid://shopify/Cart/other?key=stolen' }), 400],
      [post({ type: 'query', document: '{ shop { name } }' }), 400]
    ];
    for (const [request, status] of cases) {
      const res = await module.POST({ request, cookies, url: URL_ });
      expect(res.status).toBe(status);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
    }
    expect(sent).toEqual([]);
    expect(cookies.calls).toEqual([]);
  });

  it('stops a command at its deadline, before the page stops waiting, and says it may have been made', async () => {
    const { module, cookie } = await endpoint();
    const sent = shopify(['CreateCart', cartCreate]);
    // The deadline, come already.
    const deadline = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
    try {
      const res = await module.POST({
        request: post({ type: 'add', lines: [{ merchandiseId: 'gid://shopify/ProductVariant/24460', quantity: 1 }] }),
        cookies: jar({ [cookie]: 'gid://shopify/Cart/c1-fixture0001?key=fixturekey0001' }),
        url: URL_
      });
      expect(deadline).toHaveBeenCalledWith(15000);
      expect(res.status).toBe(502);
      // A timeout, which the page checks by reading the cart, never a plain failure.
      expect(await res.json()).toEqual({ error: 'timeout' });
      expect(sent).toEqual([]);
    } finally {
      deadline.mockRestore();
    }
  });

  it('stops waiting for a command whose body is still arriving at the deadline', async () => {
    const { module } = await endpoint();
    const sent = shopify(['CreateCart', cartCreate]);
    // A body that starts and never ends.
    const stream = new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('{"type":"add",')) });
    const request = new Request(URL_, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: stream,
      duplex: 'half'
    } as RequestInit);
    const deadline = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const c = new AbortController();
      setTimeout(() => c.abort(new DOMException('The deadline passed.', 'TimeoutError')), 20);
      return c.signal;
    });
    try {
      const res = await module.POST({ request, cookies: jar({}), url: URL_ });
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ error: 'timeout' });
      expect(sent).toEqual([]);
    } finally {
      deadline.mockRestore();
    }
  });

  it('stops a command when the page that sent it stops waiting', async () => {
    const { module, cookie } = await endpoint();
    const sent = shopify(['CreateCart', cartCreate]);
    const sentRequest = post({ type: 'add', lines: [{ merchandiseId: 'gid://shopify/ProductVariant/24460', quantity: 1 }] });
    // The page's request, ended: SvelteKit aborts its signal when the browser goes.
    const request = new Proxy(sentRequest, {
      get: (target, key) => (key === 'signal' ? AbortSignal.abort() : Reflect.get(target, key, target))
    });
    const res = await module.POST({
      request,
      cookies: jar({ [cookie]: 'gid://shopify/Cart/c1-fixture0001?key=fixturekey0001' }),
      url: URL_
    });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'timeout' });
    expect(sent).toEqual([]);
  });

  it('says what kind of failure reaching Shopify was, and nothing of the cart', async () => {
    const { module, cookie } = await endpoint();
    shopify(new TypeError('fetch failed'));
    const res = await module.POST({
      request: post({ type: 'add', lines: [{ merchandiseId: 'gid://shopify/ProductVariant/24460', quantity: 1 }] }),
      cookies: jar({ [cookie]: 'gid://shopify/Cart/c1-fixture0001?key=fixturekey0001' }),
      url: URL_
    });
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'network' });
    expect(text).not.toContain(SECRET);
  });
}, 60_000);

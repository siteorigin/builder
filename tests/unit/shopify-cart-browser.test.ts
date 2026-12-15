/**
 * The cart in a real headless browser (#3221): the generated layout of a site connected to a Shopify store, with a
 * collection page and a product page that add to the cart through getShopifyCart() as the store's product components
 * do, swapped under the layout as SvelteKit's client-side navigation swaps them. A buyer adds rapidly, moves to the
 * product page while those adds are still on their way, switches variant, adds again, then changes quantities in the
 * drawer: the cart ends as the store has it, with its exact totals, no change ever sent while another was on its way,
 * one Cart button and one drawer, and not one error or warning from Svelte (an effect loop among them). The cart
 * survives a reload, and Checkout sends the whole page to the store's checkout. The store is in memory, answering the
 * Storefront API's requests as Shopify would.
 */
import { existsSync } from 'node:fs';
import { posix } from 'node:path';
import { compile, compileModule } from 'svelte/compiler';
import { chromium, type Browser, type Page, type Route } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { generateProject } from '@generator/index';
import type { ShopifyConnection } from '@shared/shopify/connection';
import { operationName } from '@shared/shopify/operations';
import type { ProjectState } from '@shared/types';
import { IDLE_STATE } from './helpers/app-state';

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = 'https://harbour-lane.example';
const SHOP = 'harbour-lane.myshopify.com';
const STOREFRONT = `https://${SHOP}/api/2026-10/graphql.json`;
const CHECKOUT = `https://${SHOP}/cart/c/hl-1?key=secret`;
const GEN = '\0gen:';
const LIVE: ShopifyConnection = { connectionId: 'store', provider: 'shopify', mode: 'live', shopDomain: SHOP, apiVersion: '2026-10' };

const SAND = 'gid://shopify/ProductVariant/1001';
const ASH = 'gid://shopify/ProductVariant/1002';
const COAL = 'gid://shopify/ProductVariant/1003';
const PRICES: Record<string, number> = { [SAND]: 2500, [ASH]: 1050, [COAL]: 325 };
const NAMES: Record<string, string> = { [SAND]: 'Sand', [ASH]: 'Ash', [COAL]: 'Coal' };

const APP_STATE = "export const page = { route: { id: '/' }, data: {}, state: {}, url: new URL(location.href) }; " + IDLE_STATE + '\n';
// What is asked for again (invalidate) is kept on the page, for a test to see.
const NAVIGATION =
  'export const beforeNavigate = () => {}; export const afterNavigate = (f) => (window.arrived ??= []).push(f); export const onNavigate = () => {}; export const replaceState = async () => {}; export const goto = async () => {}; export const snapshot = () => {}; export const invalidate = async (what) => { (window.invalidated ??= []).push(String(what)); };';
const PATHS = 'export const resolve = (p) => p; export const asset = (p) => "/" + p; export const base = "";';
const ENV = 'export const dev = false; export const browser = true;';

/** The collection page: two products added from their cards. */
const COLLECTION = `<script>
	import { getShopifyCart } from './src/lib/siteorigin/runtime/shopify-cart.svelte.js';
	const cart = getShopifyCart();
</script>
<h1>Candles</h1>
<button id="add-sand" onclick={() => cart.add(${JSON.stringify(SAND)})}>Add Sand</button>
<button id="add-ash" onclick={() => cart.add(${JSON.stringify(ASH)}, 2)}>Add two Ash</button>
`;

/**
 * The product page: a variant chosen, added, and the drawer opened once it is in. As the store's Add to cart is, its
 * button is disabled while the add is on its way, so focus has left it, and it tells the cart it opened the drawer.
 */
const PRODUCT = `<script>
	import { getShopifyCart } from './src/lib/siteorigin/runtime/shopify-cart.svelte.js';
	const cart = getShopifyCart();
	let variant = $state(${JSON.stringify(SAND)});
	let busy = $state(false);
	async function add(event) {
		const button = event.currentTarget;
		busy = true;
		const outcome = await cart.add(variant);
		if (outcome.ok) cart.show(button);
		busy = false;
	}
</script>
<h1>Candle</h1>
<label>Colour <select id="variant" bind:value={variant}><option value=${JSON.stringify(SAND)}>Sand</option><option value=${JSON.stringify(COAL)}>Coal</option></select></label>
<button id="add" disabled={busy} onclick={add}>Add to cart</button>
<a id="after" href="#after">Next</a>
`;

/** The layout, with the page the visitor is on under it, as SvelteKit's client swaps pages under a kept layout. */
const HARNESS = `<script>
	import Layout from './src/routes/+layout.svelte';
	import Collection from './Collection.svelte';
	import Product from './Product.svelte';
	let at = $state('collection');
	window.go = (where) => (at = where);
</script>
<Layout>
	{#if at === 'collection'}<Collection />{:else}<Product />{/if}
</Layout>
`;

function site(): ProjectState {
  const s = createStarterState('business', 'Harbour Lane', false);
  return { ...s, site: { ...s.site, shopify: LIVE } } as ProjectState;
}

/** The site, bundled for the browser with the harness as its entry. */
async function bundle(files: Map<string, string>): Promise<Map<string, string>> {
  const all = new Map([
    ...files,
    ['app/paths.js', PATHS],
    ['app/navigation.js', NAVIGATION],
    ['app/state.js', APP_STATE],
    ['app/env.js', ENV],
    ['Harness.svelte', HARNESS],
    ['Collection.svelte', COLLECTION],
    ['Product.svelte', PRODUCT]
  ]);
  const entry = `import { mount } from 'svelte';\nimport Harness from ${JSON.stringify(GEN + 'Harness.svelte')};\nmount(Harness, { target: document.getElementById('app') });\nwindow.mounted = true;`;
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'generated-site',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === '\0entry' || id.startsWith(GEN)) return id;
          if (id.startsWith('$app/')) return GEN + id.slice(1) + '.js';
          if (id.startsWith('#lib/')) return GEN + 'src/lib/' + id.slice('#lib/'.length);
          if (importer?.startsWith(GEN) && id.startsWith('.')) {
            const path = posix.join(posix.dirname(importer.slice(GEN.length)), id);
            for (const p of [path, `${path}.ts`, `${path}.js`]) if (all.has(p)) return GEN + p;
          }
          return null;
        },
        load(id) {
          if (id === '\0entry') return entry;
          if (!id.startsWith(GEN)) return null;
          const path = id.slice(GEN.length);
          if (path.endsWith('.css')) return { code: '', moduleType: 'js' };
          const source = all.get(path);
          if (source === undefined) throw new Error(`Not generated: ${path}`);
          if (path.endsWith('.svelte'))
            return { code: compile(source, { filename: path, generate: 'client', runes: true, dev: true }).js.code, moduleType: 'js' };
          if (path.endsWith('.svelte.js'))
            return { code: compileModule(source, { filename: path, generate: 'client', dev: true }).js.code, moduleType: 'js' };
          return { code: source, moduleType: path.endsWith('.ts') ? 'ts' : 'js' };
        }
      }
    ],
    build: {
      write: false,
      minify: false,
      rolldownOptions: { input: { app: '\0entry' }, output: { format: 'esm', entryFileNames: '[name].js', chunkFileNames: '[name].js' } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunks = new Map<string, string>();
  for (const o of (Array.isArray(out) ? out[0] : out).output) if (o.type === 'chunk') chunks.set(o.fileName, o.code);
  return chunks;
}

/**
 * Shopify's Storefront API, in memory: one cart, lines merged by variant, totals in exact cents. Each answer comes a
 * little later, so changes would overlap if anything let them; how many were ever on their way at once is kept.
 */
function memoryStorefront(opts: { soldOutInCanada?: string[] } = {}) {
  type Line = { id: string; merchandiseId: string; quantity: number };
  let lines: Line[] = [];
  let made = false;
  let ids = 0;
  let inFlight = 0;
  let mostAtOnce = 0;
  const ops: string[] = [];
  const sent: Array<{ op: string; variables: Record<string, any> }> = [];
  const CART_ID = 'gid://shopify/Cart/hl-1?key=secret';
  /** The cart's country (#3223): Canada prices it in Canadian dollars, Sand dearer, and sells no Ash. */
  let country: string | null = null;
  const canada = () => country === 'CA';
  const price = (id: string) => (canada() && id === SAND ? 3400 : PRICES[id]);
  const money = (cents: number) => ({ amount: (cents / 100).toFixed(2), currencyCode: canada() ? 'CAD' : 'USD' });
  const total = () => lines.reduce((n, l) => n + price(l.merchandiseId) * l.quantity, 0);
  const cart = () =>
    made
      ? {
          id: CART_ID,
          checkoutUrl: CHECKOUT,
          totalQuantity: lines.reduce((n, l) => n + l.quantity, 0),
          cost: {
            subtotalAmount: money(total()),
            totalAmount: money(total()),
            subtotalAmountEstimated: false,
            totalAmountEstimated: false
          },
          discountCodes: [],
          buyerIdentity: { countryCode: country },
          lines: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: lines.map((l) => ({
              id: l.id,
              quantity: l.quantity,
              merchandise: {
                id: l.merchandiseId,
                title: NAMES[l.merchandiseId],
                availableForSale: !(canada() && l.merchandiseId === ASH),
                selectedOptions: [{ name: 'Colour', value: NAMES[l.merchandiseId] }],
                price: money(price(l.merchandiseId)),
                image: null,
                product: { id: 'gid://shopify/Product/1', handle: 'candle', title: 'Candle' }
              },
              cost: {
                totalAmount: money(price(l.merchandiseId) * l.quantity),
                subtotalAmount: money(price(l.merchandiseId) * l.quantity),
                amountPerQuantity: money(price(l.merchandiseId)),
                compareAtAmountPerQuantity: null
              }
            }))
          }
        }
      : null;
  const add = (more: Array<{ merchandiseId: string; quantity: number }>) => {
    for (const l of more) {
      const same = lines.find((x) => x.merchandiseId === l.merchandiseId);
      if (same) same.quantity += l.quantity;
      else lines.push({ id: `gid://shopify/CartLine/${++ids}?cart=hl-1`, merchandiseId: l.merchandiseId, quantity: l.quantity });
    }
  };
  /**
   * The lines Canada has none of (#3556), while the cart is there: Shopify keeps each at quantity 0, and every answer to
   * a change warns of it, in its own words.
   */
  const soldOut = () => {
    const none = canada() ? lines.filter((l) => opts.soldOutInCanada?.includes(l.merchandiseId)) : [];
    for (const l of none) l.quantity = 0;
    return none.map((l) => ({
      code: 'MERCHANDISE_OUT_OF_STOCK',
      message: `The product 'Candle - ${NAMES[l.merchandiseId]}' is already sold out.`,
      target: l.id
    }));
  };
  const result = (field: string) => {
    const warnings = soldOut();
    return { data: { [field]: { cart: cart(), userErrors: [], warnings } } };
  };

  async function answer(route: Route) {
    const body = JSON.parse(route.request().postData() ?? '{}') as { query: string; variables: Record<string, any> };
    const op = operationName(body.query);
    const v = body.variables;
    ops.push(op);
    sent.push({ op, variables: v });
    const mutation = body.query.startsWith('mutation');
    if (mutation) mostAtOnce = Math.max(mostAtOnce, ++inFlight);
    await new Promise((r) => setTimeout(r, 40 + Math.floor(Math.random() * 40)));
    let data: unknown;
    switch (op) {
      case 'CreateCart':
        made = true;
        country = v.input.buyerIdentity?.countryCode ?? null;
        add(v.input.lines);
        data = result('cartCreate');
        break;
      case 'SetCartBuyerIdentity':
        country = v.buyerIdentity.countryCode;
        data = result('cartBuyerIdentityUpdate');
        break;
      case 'GetLocalization': {
        // The store sells in the US, in English, and in Canada, in English and French.
        const language = (isoCode: string, name: string) => ({ isoCode, name, endonymName: name });
        const us = {
          isoCode: 'US',
          name: 'United States',
          currency: { isoCode: 'USD', name: 'US Dollar', symbol: '$' },
          availableLanguages: [language('EN', 'English')],
          defaultLanguage: language('EN', 'English')
        };
        const ca = {
          isoCode: 'CA',
          name: 'Canada',
          currency: { isoCode: 'CAD', name: 'Canadian Dollar', symbol: '$' },
          availableLanguages: [language('EN', 'English'), language('FR', 'Français')],
          defaultLanguage: language('EN', 'English')
        };
        data = {
          data: {
            localization: {
              country: v.country === 'CA' ? ca : us,
              language: language(v.language ?? 'EN', v.language === 'FR' ? 'Français' : 'English'),
              availableCountries: [us, ca],
              availableLanguages: [language('EN', 'English'), language('FR', 'Français')]
            }
          }
        };
        break;
      }
      case 'AddCartLines':
        add(v.lines);
        data = result('cartLinesAdd');
        break;
      case 'UpdateCartLines':
        for (const l of v.lines) {
          const line = lines.find((x) => x.id === l.id)!;
          if (l.quantity === 0) lines = lines.filter((x) => x !== line);
          else line.quantity = l.quantity;
        }
        data = result('cartLinesUpdate');
        break;
      case 'RemoveCartLines':
        lines = lines.filter((x) => !v.lineIds.includes(x.id));
        data = result('cartLinesRemove');
        break;
      case 'GetCart':
        data = { data: { cart: v.cartId === CART_ID ? cart() : null } };
        break;
      case 'GetCheckout':
        // The store's primary domain is a checkout subdomain, as Shopify advises for a store with a website of its own.
        data = {
          data: { cart: made ? { checkoutUrl: CHECKOUT } : null, shop: { primaryDomain: { host: 'checkout.harbour-lane.example' } } }
        };
        break;
      default:
        data = { errors: [{ message: `not here: ${op}` }] };
    }
    if (mutation) inFlight--;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify(data)
    });
  }

  return {
    answer,
    ops,
    sent,
    country: () => country,
    quantities: () => Object.fromEntries(lines.map((l) => [NAMES[l.merchandiseId], l.quantity])),
    total: () => `$${(total() / 100).toFixed(2)}`,
    totalQuantity: () => lines.reduce((n, l) => n + l.quantity, 0),
    mostAtOnce: () => mostAtOnce
  };
}

describe.skipIf(!browserInstalled)('the cart, for a buyer in a browser', () => {
  let browser: Browser;
  let chunks: Map<string, string>;

  beforeAll(async () => {
    chunks = await bundle(generateProject(site()));
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
  });

  /** A page of the website, in a browser of its own, or as another tab of `beside`'s. */
  async function open(store: ReturnType<typeof memoryStorefront>, beside?: Page): Promise<{ page: Page; problems: string[] }> {
    const context = beside ? beside.context() : await browser.newContext();
    const page = await context.newPage();
    const problems: string[] = [];
    page.on('console', (m) => {
      if ((m.type() === 'warning' || m.type() === 'error') && !m.text().startsWith('Failed to load resource')) problems.push(m.text());
    });
    page.on('pageerror', (e) => problems.push(e.message));
    if (beside) {
      await page.goto(`${ORIGIN}/`);
      await expect.poll(() => page.evaluate('window.mounted === true')).toBe(true);
      return { page, problems };
    }
    const html =
      '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="app"></div><script type="module" src="/app.js"></script></body></html>';
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.href === STOREFRONT) {
        if (route.request().method() === 'OPTIONS')
          return route.fulfill({
            status: 204,
            headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST' }
          });
        return store.answer(route);
      }
      if (url.href === CHECKOUT)
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Checkout</title><h1>Shopify checkout</h1>' });
      if (url.origin !== ORIGIN) return route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      const name = url.pathname.slice(1);
      if (chunks.has(name)) return route.fulfill({ contentType: 'text/javascript', body: chunks.get(name)! });
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto(`${ORIGIN}/`);
    await expect.poll(() => page.evaluate('window.mounted === true')).toBe(true);
    return { page, problems };
  }

  /** Waits until no change to the cart is waiting (the cart is not busy), and the Cart button's name says the count Shopify answered with. */
  async function settled(page: Page, count: number) {
    await expect.poll(() => page.locator('.so-cart[aria-busy="true"]').count(), { timeout: 10_000 }).toBe(0);
    await expect
      .poll(() => page.locator('.so-cart-button').getAttribute('aria-label'), { timeout: 10_000 })
      .toBe(count ? `Cart, ${count} ${count === 1 ? 'item' : 'items'}` : 'Cart');
  }

  it('keeps one cart through rapid adds, a move to the product page, a variant switch and quantity changes, ending with Shopify’s totals', async () => {
    const store = memoryStorefront();
    const { page, problems } = await open(store);
    try {
      await expect.poll(() => page.locator('.so-cart-button').count()).toBe(1);
      await settled(page, 0);
      // Four presses as fast as the buyer can, then off to the product page while they are still on their way.
      await page.click('#add-sand');
      await page.click('#add-sand');
      await page.click('#add-ash');
      await page.click('#add-sand');
      await page.evaluate('window.go("product")');
      await page.selectOption('#variant', COAL);
      await page.click('#add');
      await expect.poll(() => page.locator('dialog.so-cart-drawer[open]').count()).toBe(1);
      await settled(page, 6);
      expect(store.quantities()).toEqual({ Sand: 3, Ash: 2, Coal: 1 });
      await expect.poll(() => page.locator('.so-cart-button__count').textContent()).toBe('6');
      // In the drawer: two quick presses of + on Sand, and − on Coal, which takes it out.
      const drawer = page.locator('dialog.so-cart-drawer');
      await drawer.getByRole('button', { name: 'Add one more Candle (Sand)' }).click();
      await drawer.getByRole('button', { name: 'Add one more Candle (Sand)' }).click();
      await drawer.getByRole('button', { name: 'Remove one Candle (Coal)' }).click();
      await settled(page, 7);
      expect(store.quantities()).toEqual({ Sand: 5, Ash: 2 });
      await expect.poll(() => drawer.locator('.so-cart__total dd').textContent()).toBe(store.total());
      expect(store.total()).toBe('$146.00');
      await expect.poll(() => drawer.locator('.so-cart__line').count()).toBe(2);
      // Never two changes on their way at once.
      expect(store.mostAtOnce()).toBe(1);
      expect(store.ops.filter((op) => op === 'CreateCart')).toHaveLength(1);
      // Escape closes the drawer and gives focus back to what opened it.
      await page.keyboard.press('Escape');
      await expect.poll(() => page.locator('dialog.so-cart-drawer[open]').count()).toBe(0);
      await expect.poll(() => page.evaluate('document.activeElement?.id')).toBe('add');
      // Back and forth between pages: still one button, one drawer, the same cart.
      for (const where of ['collection', 'product', 'collection']) await page.evaluate(`window.go(${JSON.stringify(where)})`);
      await expect.poll(() => page.locator('.so-cart-button').count()).toBe(1);
      await expect.poll(() => page.locator('dialog.so-cart-drawer').count()).toBe(1);
      await settled(page, 7);
      expect(problems).toEqual([]);
    } finally {
      await page.context().close();
    }
  });

  it('gives focus back to the Add to cart button that opened the drawer, by Escape or Close cart, and to the Cart button once that has gone (#6111)', async () => {
    const store = memoryStorefront();
    const { page, problems } = await open(store);
    const focused = () =>
      page.evaluate('document.activeElement?.id || document.activeElement?.className || document.activeElement?.tagName');
    try {
      await settled(page, 0);
      await page.evaluate('window.go("product")');
      const drawer = page.locator('dialog.so-cart-drawer');
      // Enter on Add to cart, then Escape: the next Tab goes on from the button, not back to the top of the page.
      await page.focus('#add');
      await page.keyboard.press('Enter');
      await expect.poll(() => page.locator('dialog.so-cart-drawer[open]').count()).toBe(1);
      await settled(page, 1);
      await page.keyboard.press('Escape');
      await expect.poll(() => page.locator('dialog.so-cart-drawer[open]').count()).toBe(0);
      await expect.poll(focused).toBe('add');
      await page.keyboard.press('Tab');
      await expect.poll(focused).toBe('after');
      // Again, closing with Enter on Close cart.
      await page.focus('#add');
      await page.keyboard.press('Enter');
      await expect.poll(() => page.locator('dialog.so-cart-drawer[open]').count()).toBe(1);
      await settled(page, 2);
      await drawer.locator('.so-cart-drawer__close').focus();
      await page.keyboard.press('Enter');
      await expect.poll(() => page.locator('dialog.so-cart-drawer[open]').count()).toBe(0);
      await expect.poll(focused).toBe('add');
      // A button gone from the page while the drawer was open: focus goes to the Cart button, never the page itself.
      await page.keyboard.press('Enter');
      await expect.poll(() => page.locator('dialog.so-cart-drawer[open]').count()).toBe(1);
      await settled(page, 3);
      await page.evaluate('window.go("collection")');
      await page.keyboard.press('Escape');
      await expect.poll(() => page.locator('dialog.so-cart-drawer[open]').count()).toBe(0);
      await expect.poll(focused).toBe('so-cart-button');
      // The Cart button gives it back to itself, and a button hidden meanwhile gives way to the Cart button.
      await page.keyboard.press('Enter');
      await expect.poll(() => page.locator('dialog.so-cart-drawer[open]').count()).toBe(1);
      await page.keyboard.press('Escape');
      await expect.poll(focused).toBe('so-cart-button');
      await page.evaluate('window.go("product")');
      await page.focus('#add');
      await page.keyboard.press('Enter');
      await expect.poll(() => page.locator('dialog.so-cart-drawer[open]').count()).toBe(1);
      await settled(page, 4);
      await page.evaluate("document.getElementById('add').style.visibility = 'hidden'");
      await page.keyboard.press('Escape');
      await expect.poll(() => page.locator('dialog.so-cart-drawer[open]').count()).toBe(0);
      await expect.poll(focused).toBe('so-cart-button');
      // Going to another page closes it, and leaves focus where that page put it.
      await page.keyboard.press('Enter');
      await expect.poll(() => page.locator('dialog.so-cart-drawer[open]').count()).toBe(1);
      await page.evaluate("document.getElementById('add').style.visibility = ''");
      // As SvelteKit does: the drawer is told, then the new page takes focus, before the dialog's close event comes.
      expect(
        await page.evaluate(`(async () => {
          const here = { url: new URL(location.href) };
          window.arrived.forEach((f) => f({ type: 'link', willUnload: false, from: here, to: here }));
          for (let i = 0; i < 5 && document.querySelector('dialog.so-cart-drawer[open]'); i++) await Promise.resolve();
          document.getElementById('after').focus();
          return document.activeElement?.id;
        })()`)
      ).toBe('after');
      await expect.poll(() => page.locator('dialog.so-cart-drawer[open]').count()).toBe(0);
      await page.waitForTimeout(100);
      expect(await focused()).toBe('after');
      expect(problems).toEqual([]);
    } finally {
      await page.context().close();
    }
  });

  it('finds the cart again after a reload, and sends the whole page to the store’s checkout', async () => {
    const store = memoryStorefront();
    const { page, problems } = await open(store);
    try {
      await page.click('#add-ash');
      await settled(page, 2);
      // Only the cart's ID is kept, under the site's own key, with the mark of the last change beside it: how many changes
      // there have been, and a random word.
      const kept = Object.fromEntries(await page.evaluate(() => Object.entries(localStorage)));
      const key = Object.keys(kept).find((k) => !k.endsWith(':changed'))!;
      expect(key).toMatch(/^so-cart:/);
      expect(kept[key]).toBe('gid://shopify/Cart/hl-1?key=secret');
      expect(Object.keys(kept).sort()).toEqual([key, `${key}:changed`]);
      expect(kept[`${key}:changed`]).toMatch(/^1\.[0-9a-z]+$/);
      await page.reload();
      await expect.poll(() => page.evaluate('window.mounted === true')).toBe(true);
      await settled(page, 2);
      await page.locator('.so-cart-button').click();
      const checkout = page.locator('dialog.so-cart-drawer').getByRole('button', { name: 'Check out' });
      await expect.poll(() => checkout.isEnabled()).toBe(true);
      await checkout.click();
      await page.waitForURL(CHECKOUT);
      expect(page.url()).toBe(CHECKOUT);
      expect(store.ops.slice(-2)).toEqual(['GetCheckout', 'GetCart']);
      expect(problems).toEqual([]);
    } finally {
      await page.context().close();
    }
  });

  /** Makes the page's storage refuse the cart's ID, as a full one does (the mark of a change is small enough), or take it again. */
  async function storageFull(page: Page, full: boolean) {
    await page.evaluate((full) => {
      const g = globalThis as unknown as { full?: boolean };
      if (g.full === undefined) {
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key: string, value: string) {
          if (g.full && !key.endsWith(':changed')) throw new DOMException('Storage is full.', 'QuotaExceededError');
          return set.call(this, key, value);
        };
      }
      g.full = full;
    }, full);
  }

  /** The key the cart's ID is stored under: the one the mark of the last change is beside. */
  const cartKey = (page: Page) =>
    page.evaluate(() =>
      Object.keys(localStorage)
        .find((k) => k.endsWith(':changed'))!
        .slice(0, -':changed'.length)
    );

  it('stores a cart the browser would not, once there is room and no other cart was stored meanwhile', async () => {
    const store = memoryStorefront();
    const { page, problems } = await open(store);
    try {
      await settled(page, 0);
      await storageFull(page, true);
      await page.click('#add-sand');
      await settled(page, 1);
      const key = await cartKey(page);
      expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBeNull();
      await storageFull(page, false);
      await page.click('#add-sand');
      await settled(page, 2);
      expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBe('gid://shopify/Cart/hl-1?key=secret');
      // A reload finds it.
      await page.reload();
      await expect.poll(() => page.evaluate('window.mounted === true')).toBe(true);
      await settled(page, 2);
      expect(problems).toEqual([]);
    } finally {
      await page.context().close();
    }
  });

  it('keeps a cart the browser would not store to its own page, never writing it over one stored since', async () => {
    const store = memoryStorefront();
    const { page, problems } = await open(store);
    try {
      await settled(page, 0);
      await storageFull(page, true);
      await page.click('#add-sand');
      await settled(page, 1);
      // Room again, and another tab's cart stored meanwhile.
      await storageFull(page, false);
      const key = await cartKey(page);
      await page.evaluate((k) => localStorage.setItem(k, 'gid://shopify/Cart/other-tab?key=other'), key);
      await page.click('#add-sand');
      await settled(page, 2);
      expect(store.quantities()).toEqual({ Sand: 2 });
      expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBe('gid://shopify/Cart/other-tab?key=other');
      expect(problems).toEqual([]);
    } finally {
      await page.context().close();
    }
  });

  it('keeps one cart across two tabs that add at once, each showing what the other added', async () => {
    const store = memoryStorefront();
    const { page: one, problems } = await open(store);
    try {
      const { page: two, problems: more } = await open(store, one);
      await settled(one, 0);
      await settled(two, 0);
      await Promise.all([one.click('#add-sand'), two.click('#add-ash')]);
      await settled(one, 3);
      await settled(two, 3);
      expect(store.quantities()).toEqual({ Sand: 1, Ash: 2 });
      // One cart: the second tab waited for the first, and added to the cart it made.
      expect(store.ops.filter((op) => op === 'CreateCart')).toHaveLength(1);
      expect(store.mostAtOnce()).toBe(1);
      // Only the cart's ID, and the random mark of the last change, are in the browser's storage.
      const kept = Object.fromEntries(await one.evaluate(() => Object.entries(localStorage)));
      expect(Object.values(kept)).toContain('gid://shopify/Cart/hl-1?key=secret');
      expect(Object.keys(kept)).toHaveLength(2);
      expect(Object.keys(kept).every((k) => k.startsWith('so-cart:'))).toBe(true);
      expect([...problems, ...more]).toEqual([]);
    } finally {
      await one.context().close();
    }
  });

  it('adds to the cart another tab made, however late what that tab stored reaches this one', async () => {
    const store = memoryStorefront();
    const { page: one, problems } = await open(store);
    try {
      const { page: two, problems: more } = await open(store, one);
      await settled(one, 0);
      await settled(two, 0);
      // The second tab's page goes on seeing localStorage as it was, and hears of no change to it, until it is let
      // through: as a page does when the cart's lock reaches it before what the tab before it stored there.
      await two.evaluate(`{
        const seen = new Map(Object.entries(localStorage));
        const { getItem, setItem, removeItem } = Storage.prototype;
        window.late = true;
        Storage.prototype.getItem = function (k) {
          return window.late ? (seen.get(k) ?? null) : getItem.call(this, k);
        };
        Storage.prototype.setItem = function (k, v) {
          seen.set(k, String(v));
          return setItem.call(this, k, v);
        };
        Storage.prototype.removeItem = function (k) {
          seen.delete(k);
          return removeItem.call(this, k);
        };
        addEventListener('storage', (e) => window.late && e.stopImmediatePropagation(), true);
      }`);
      await one.click('#add-sand');
      await settled(one, 1);
      await two.click('#add-ash');
      await settled(two, 3);
      // One cart: the second tab read the cart the first made, then added to it, though its own storage still shows none.
      expect(store.ops.filter((op) => op !== 'GetLocalization').slice(0, 3)).toEqual(['CreateCart', 'GetCart', 'AddCartLines']);
      expect(store.ops.filter((op) => op === 'CreateCart')).toHaveLength(1);
      expect(store.sent.filter((s) => s.op === 'AddCartLines').map((s) => s.variables.cartId)).toEqual([
        'gid://shopify/Cart/hl-1?key=secret'
      ]);
      expect(store.quantities()).toEqual({ Sand: 1, Ash: 2 });
      await two.evaluate('window.late = false');
      await settled(one, 3);
      const kept = Object.fromEntries(await two.evaluate(() => Object.entries(localStorage)));
      expect(Object.values(kept)).toContain('gid://shopify/Cart/hl-1?key=secret');
      expect(Object.keys(kept)).toHaveLength(2);
      expect([...problems, ...more]).toEqual([]);
    } finally {
      await one.context().close();
    }
  });

  it('goes by localStorage where the record IndexedDB holds is behind it, or holds no cart, as one a tab could not keep', async () => {
    const store = memoryStorefront();
    const { page, problems } = await open(store);
    /** Puts what a tab could have left in IndexedDB, from what the page's localStorage holds now. */
    const leave = (record: string) =>
      page.evaluate(`new Promise((resolve, reject) => {
        const key = Object.keys(localStorage).find((k) => !k.endsWith(':changed'));
        const mark = localStorage.getItem(key + ':changed');
        const request = indexedDB.open('so-cart', 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const t = request.result.transaction('tabs', 'readwrite');
          t.objectStore('tabs').put(${record}, key);
          t.oncomplete = () => (request.result.close(), resolve());
          t.onerror = () => reject(t.error);
        };
      })`);
    try {
      await settled(page, 0);
      await page.click('#add-sand');
      await settled(page, 1);
      // A record from a change before the last, holding the cart that one replaced...
      await leave(`{ [key]: 'gid://shopify/Cart/gone?key=old', [key + ':changed']: '0.old' }`);
      await page.click('#add-ash');
      await settled(page, 3);
      // ...and one from the last change, but without the cart it made.
      await leave(`{ [key]: null, [key + ':changed']: mark }`);
      await page.click('#add-sand');
      await settled(page, 4);
      expect(store.ops.filter((op) => op === 'CreateCart')).toHaveLength(1);
      expect(store.sent.filter((s) => s.op === 'AddCartLines').map((s) => s.variables.cartId)).toEqual([
        'gid://shopify/Cart/hl-1?key=secret',
        'gid://shopify/Cart/hl-1?key=secret'
      ]);
      expect(store.quantities()).toEqual({ Sand: 2, Ash: 2 });
      expect(problems).toEqual([]);
    } finally {
      await page.context().close();
    }
  });

  it('keeps to localStorage where IndexedDB is refused, still finding the cart again after a reload', async () => {
    const store = memoryStorefront();
    const { page, problems } = await open(store);
    try {
      await page
        .context()
        .addInitScript(
          "Object.defineProperty(window, 'indexedDB', { get() { throw new DOMException('The user denied permission to access the database.', 'SecurityError'); } })"
        );
      await page.reload();
      await expect.poll(() => page.evaluate('window.mounted === true')).toBe(true);
      await settled(page, 0);
      await page.click('#add-sand');
      await settled(page, 1);
      await page.reload();
      await expect.poll(() => page.evaluate('window.mounted === true')).toBe(true);
      await settled(page, 1);
      expect(store.ops.filter((op) => op === 'CreateCart')).toHaveLength(1);
      expect(Object.keys(Object.fromEntries(await page.evaluate(() => Object.entries(localStorage))))).toHaveLength(2);
      expect(problems).toEqual([]);
    } finally {
      await page.context().close();
    }
  });

  it('moves the cart to the market chosen in the Market Selector, says what that changed, and asks for the pages and every later change in it (#3223)', async () => {
    const store = memoryStorefront();
    const { page, problems } = await open(store);
    try {
      await page.click('#add-sand');
      await page.click('#add-ash');
      await settled(page, 3);
      // The store sells in two countries, so the selector shows, after the footer, with the site's market chosen.
      const selector = page.locator('form.so-market');
      await expect.poll(() => selector.count()).toBe(1);
      expect(await page.evaluate("!!document.querySelector('footer ~ form.so-market, footer + form.so-market')")).toBe(true);
      const countrySelect = selector.getByLabel('Country or region');
      expect(await countrySelect.inputValue()).toBe('US');
      expect(await selector.getByRole('button', { name: 'Update' }).isDisabled()).toBe(true);
      await countrySelect.selectOption('CA');
      // Canada is sold in French too: the language list comes with it.
      await selector.getByLabel('Language').selectOption('FR');
      await selector.getByRole('button', { name: 'Update' }).click();
      await expect.poll(() => store.country()).toBe('CA');
      await settled(page, 3);
      // The cart moved first, then the market was kept and the pages asked for again in it.
      const moved = store.sent.find((x) => x.op === 'SetCartBuyerIdentity')!;
      expect(moved.variables).toMatchObject({ buyerIdentity: { countryCode: 'CA' } });
      await expect.poll(() => page.evaluate('document.cookie')).toMatch(/(^|; )so-market-[a-z0-9]+=CA-FR(;|$)/);
      await expect.poll(() => page.evaluate('window.invalidated ?? []')).toEqual(['siteorigin:market']);
      // The cart's lines are read again in French, the new language.
      await expect
        .poll(() => store.sent.filter((x) => x.op === 'GetCart').some((x) => x.variables.country === 'CA' && x.variables.language === 'FR'))
        .toBe(true);
      // The buyer is told at once, the cart opening by itself since the move took something out: its prices are Canadian
      // dollars now, and Ash is not sold there.
      const drawer = page.locator('dialog.so-cart-drawer');
      await expect.poll(() => page.locator('dialog.so-cart-drawer[open]').count()).toBe(1);
      await expect
        .poll(() => drawer.locator('.so-cart__notice').textContent())
        .toBe('Your cart is now priced in CAD. Candle (Ash) can’t be bought in your new country.');
      await expect.poll(() => drawer.locator('.so-cart__total dd').textContent()).toBe('CA$55.00');
      await page.keyboard.press('Escape');
      // A later change is asked in the new market.
      await page.click('#add-sand');
      await settled(page, 4);
      expect(store.sent.filter((x) => x.op === 'AddCartLines').at(-1)!.variables).toMatchObject({ country: 'CA', language: 'FR' });
      // A reload keeps the choice, and the cart already in it is not moved again.
      await page.reload();
      await expect.poll(() => page.evaluate('window.mounted === true')).toBe(true);
      await settled(page, 4);
      await expect.poll(() => page.locator('form.so-market').getByLabel('Country or region').inputValue()).toBe('CA');
      expect(store.sent.filter((x) => x.op === 'SetCartBuyerIdentity')).toHaveLength(1);
      expect(store.sent.filter((x) => x.op === 'GetCart').at(-1)!.variables).toMatchObject({ country: 'CA', language: 'FR' });
      expect(problems).toEqual([]);
    } finally {
      await page.context().close();
    }
  });

  it('lists the lines Shopify kept at none after a move apart, as not sold there, with Remove and no price, and drops the note with the last of them (#3556)', async () => {
    const store = memoryStorefront({ soldOutInCanada: [SAND, ASH] });
    const { page, problems } = await open(store);
    try {
      await page.click('#add-sand');
      await page.click('#add-ash');
      await settled(page, 3);
      const selector = page.locator('form.so-market');
      await expect.poll(() => selector.count()).toBe(1);
      await selector.getByLabel('Country or region').selectOption('CA');
      await selector.getByRole('button', { name: 'Update' }).click();
      await expect.poll(() => store.country()).toBe('CA');
      await settled(page, 0);
      const drawer = page.locator('dialog.so-cart-drawer');
      await expect.poll(() => page.locator('dialog.so-cart-drawer[open]').count()).toBe(1);
      // Said in the site's words, once: Shopify's own sentences about the lines are not repeated.
      await expect
        .poll(() => drawer.locator('.so-cart__notice').textContent())
        .toBe(
          'Your cart is now priced in CAD. Candle (Sand) can’t be bought in your new country. Candle (Ash) can’t be bought in your new country.'
        );
      const apart = drawer.locator('.so-cart__unavailable');
      await expect.poll(() => apart.locator('.so-cart__note').textContent()).toBe('These items can’t be bought right now.');
      expect(await apart.locator('.so-cart__status').allTextContents()).toEqual(['Not sold in Canada', 'Not sold in Canada']);
      // No price, no quantity to change, nothing among the lines to buy, and nothing to check out.
      expect(await drawer.locator('.so-cart__price, .so-cart__quantity').count()).toBe(0);
      expect(await drawer.locator('.so-cart__line:not(.so-cart__line--unavailable)').count()).toBe(0);
      expect(await drawer.locator('.so-cart__checkout').isDisabled()).toBe(true);
      // Taking one out leaves the other as it was.
      await apart.getByRole('button', { name: 'Remove Candle (Sand)' }).click();
      await expect.poll(() => apart.locator('.so-cart__line').count()).toBe(1);
      await settled(page, 0);
      expect(await apart.locator('.so-cart__status').allTextContents()).toEqual(['Not sold in Canada']);
      expect(await drawer.locator('.so-cart__notice').textContent()).toBe('Removed from your cart.');
      // A reload no longer knows the move left it unsold: it reads as sold out, still apart, with Remove.
      await page.reload();
      await expect.poll(() => page.evaluate('window.mounted === true')).toBe(true);
      await settled(page, 0);
      await page.locator('.so-cart-button').click();
      await expect.poll(() => apart.locator('.so-cart__status').allTextContents()).toEqual(['Sold out']);
      expect(await drawer.locator('.so-cart__price, .so-cart__quantity').count()).toBe(0);
      // With the last of them gone, so is the note.
      await apart.getByRole('button', { name: 'Remove Candle (Ash)' }).click();
      await expect.poll(() => drawer.locator('.so-cart__empty').textContent()).toBe('Your cart is empty.');
      expect(await drawer.locator('.so-cart__unavailable').count()).toBe(0);
      expect(store.quantities()).toEqual({});
      expect(problems).toEqual([]);
    } finally {
      await page.context().close();
    }
  });
});

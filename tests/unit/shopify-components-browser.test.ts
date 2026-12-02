/**
 * The native Shopify components as a visitor uses them, in a real browser (#3220): the website's own generated files,
 * bundled as they are, against a store that answers as Shopify does. Options move the price, stock and picture together
 * and a late answer never shows; a collection's sort, filters and place live in the address; buying goes through one
 * event; merchant HTML never becomes markup. The editor's copies show samples when there is no store to read.
 */
import { existsSync } from 'node:fs';
import { posix } from 'node:path';
import { compile, compileModule } from 'svelte/compiler';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RUNTIME_DIR, defFile, generateProject } from '@generator/index';
import { createStarterState } from '@catalogue/starters';
import type { ProjectState } from '@shared/types';
import type { ShopifyConnection } from '@shared/shopify/connection';
import multiVariant from './fixtures/shopify/product.multi-variant.json';
import collectionFixture from './fixtures/shopify/collection.json';

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = 'https://shop-site.test';
const STORE = 'https://candles.mock.shop/api';
const GEN = '\0gen:';
const MOCK: ShopifyConnection = { connectionId: 'demo', provider: 'shopify', mode: 'mock', shopDomain: 'candles.mock.shop', apiVersion: '2026-10' };

const NAVIGATION = `
export const heard = [];
export const afterNavigate = (fn) => { heard.push(fn); };
export const beforeNavigate = () => {};
export const replaceState = (url) => history.replaceState({}, '', url);
window.arrive = () => heard.forEach((fn) => fn({ shallow: false }));`;
const APP: Record<string, string> = {
  '$app/paths': "export const resolve = (p) => p; export const asset = (p) => '/' + p; export const base = '';",
  '$app/state': "export const page = { route: { id: '/' }, params: {}, state: {}, url: new URL(location.href) }; export const navigating = { type: null };",
  '$app/navigation': NAVIGATION
};

/** The showcase with a connection, so every component of the theme is installed, generated as the website or the editor has it. */
function site(shopify?: ShopifyConnection): ProjectState {
  const s = createStarterState('showcase', 'Shop', false, 'foundation');
  if (shopify) s.site.shopify = shopify;
  return s;
}

async function bundle(state: ProjectState, instrument: boolean): Promise<string> {
  const files = generateProject(state, { instrument });
  const of = (id: string) => defFile(Object.values(state.components).find((c) => c.componentId === id)!);
  const ids = ['shop.product-details', 'shop.product-grid', 'shop.collection-filters', 'shop.search', 'shop.price'];
  const harness = `<script>
	import Details from ${JSON.stringify('../../../' + of('shop.product-details'))};
	import Grid from ${JSON.stringify('../../../' + of('shop.product-grid'))};
	import Filters from ${JSON.stringify('../../../' + of('shop.collection-filters'))};
	import Search from ${JSON.stringify('../../../' + of('shop.search'))};
	import Price from ${JSON.stringify('../../../' + of('shop.price'))};
	let { kind, props } = $props();
</script>
{#if kind === 'details'}<Details {...props} />
{:else if kind === 'grid'}<Grid {...props}>{#snippet slot_filters()}<Filters />{/snippet}</Grid>
{:else if kind === 'search'}<Search {...props} />
{:else}<Price />{/if}`;
  expect(ids.every((id) => files.has(of(id)))).toBe(true);
  files.set('src/lib/harness/Harness.svelte', harness);
  const entry = `import { mount } from 'svelte';\nimport Harness from ${JSON.stringify(GEN + 'src/lib/harness/Harness.svelte')};\nwindow.show = (kind, props) => mount(Harness, { target: document.getElementById('app'), props: { kind, props } });`;
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'site',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === '\0entry' || id.startsWith(GEN)) return id;
          if (Object.hasOwn(APP, id)) return `\0${id}`;
          if (!importer?.startsWith(GEN) || !id.startsWith('.')) return null;
          const path = posix.join(posix.dirname(importer.slice(GEN.length)), id);
          const found = [path, `${path}.ts`].find((f) => files.has(f));
          return found ? GEN + found : null;
        },
        load(id) {
          if (id === '\0entry') return entry;
          if (Object.hasOwn(APP, id.slice(1))) return APP[id.slice(1)];
          if (!id.startsWith(GEN)) return null;
          const path = id.slice(GEN.length);
          const source = files.get(path)!;
          if (path.endsWith('.ts')) return { code: source, moduleType: 'ts' };
          if (path.endsWith('.svelte.js')) return { code: compileModule(source, { filename: path, generate: 'client' }).js.code, moduleType: 'js' };
          return { code: path.endsWith('.svelte') ? compile(source, { filename: path, generate: 'client', runes: true, css: 'injected' }).js.code : source, moduleType: 'js' };
        }
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'esm', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The site did not bundle');
  return chunk.code;
}

type Vars = Record<string, unknown> & { selectedOptions?: Array<{ name: string; value: string }>; first?: number; after?: string | null; filters?: unknown[]; sortKey?: string };
/** What the store answers an operation with, after waiting as long as `wait` says. */
type Store = (op: string, v: Vars) => { data: unknown; wait?: number } | null;

const image = (name: string) => ({ url: `https://cdn.shopify.com/${name}.png`, altText: name, width: 800, height: 800 });
/** The multi-variant fixture with a picture of each vessel color, and a description that tries to run something. */
const PRODUCT = (() => {
  const p = structuredClone(multiVariant.data.product) as unknown as Record<string, any>;
  for (const v of p.variants.nodes) v.image = image(v.selectedOptions[0].value.toLowerCase());
  p.images.nodes = [image('sand'), image('charcoal')];
  p.selectedOrFirstAvailableVariant = p.variants.nodes[0];
  Object.assign(p, { encodedVariantExistence: 'v1_0:0-2,1:0-2,', encodedVariantAvailability: 'v1_0:0-2,1:0-1,', requiresSellingPlan: false, descriptionHtml: '<p>Hand <b>poured</b><img src=x onerror="window.hacked=1"><script>window.hacked=1</scr' + 'ipt><a href="javascript:window.hacked=1">bad</a></p>' });
  return p;
})();
const BINDING = { kind: 'product', connectionId: 'demo', id: PRODUCT.id, handle: PRODUCT.handle };

const COLLECTION = collectionFixture.data.collection as unknown as Record<string, any>;
const NAMES = Array.from({ length: 5 }, (_, i) => ({ ...COLLECTION.products.nodes[0], id: `gid://shopify/Product/${100 + i}`, handle: `candle-${i + 1}`, title: `Candle ${i + 1}` }));
const IN_STOCK = '{"available":true}';
const collectionStore: Store = (op, v) => {
  if (op !== 'GetCollection') return null;
  const nodes = (v.filters?.length ? NAMES.slice(0, 1) : v.sortKey === 'PRICE' ? [...NAMES].reverse() : NAMES).slice(v.after ? Number(v.after) : 0);
  const first = v.first ?? 2;
  const end = (v.after ? Number(v.after) : 0) + first;
  return {
    data: {
      collection: {
        ...COLLECTION,
        products: {
          filters: [{ id: 'availability', label: 'Availability', type: 'LIST', values: [{ id: 'in', label: 'In stock', count: 1, input: IN_STOCK }] }],
          pageInfo: { hasNextPage: nodes.length > first, endCursor: String(end) },
          nodes: nodes.slice(0, first)
        }
      }
    }
  };
};
const COLLECTION_BINDING = { kind: 'collection', connectionId: 'demo', id: COLLECTION.id, handle: 'candles' };

describe.skipIf(!browserInstalled)('the shop components in a browser', () => {
  let browser: Browser;
  let website: string;
  let editor: string;
  beforeAll(async () => {
    [website, editor] = await Promise.all([bundle(site(MOCK), false), bundle(site(), true)]);
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  });

  async function open(kind: string, props: Record<string, unknown>, store: Store, opts: { path?: string; script?: string; prepare?: string } = {}) {
    const page = await browser.newPage();
    const asked: Array<{ op: string; v: Vars }> = [];
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === ORIGIN) return url.pathname === '/app.js' ? route.fulfill({ contentType: 'text/javascript', body: opts.script ?? website }) : route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="en-US"><body><div id="app"></div></body></html>' });
      if (request.url() !== STORE) return route.abort();
      const body = request.postDataJSON() as { query: string; variables: Vars };
      const op = /(?:query|mutation) (\w+)/.exec(body.query)![1];
      asked.push({ op, v: body.variables });
      const answer = store(op, body.variables);
      if (!answer) return route.abort();
      if (answer.wait) await new Promise((r) => setTimeout(r, answer.wait));
      await route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ data: answer.data }) }).catch(() => undefined);
    });
    const load = async (path: string) => {
      await page.goto(ORIGIN + path);
      if (opts.prepare) await page.evaluate(opts.prepare);
      await page.addScriptTag({ url: '/app.js', type: 'module' });
      await page.waitForFunction('typeof window.show === "function"');
      await page.evaluate(`window.show(${JSON.stringify(kind)}, ${JSON.stringify(props)})`);
    };
    await load(opts.path ?? '/');
    return { page, asked, errors, load };
  }

  const pick = (page: Page, value: string) => page.getByRole('radio', { name: value }).check({ force: true });
  const text = (page: Page, selector: string) => page.locator(selector).innerText();

  it('moves the price, compare-at, stock and picture together, and will not sell a sold-out combination', async () => {
    const { page, errors } = await open('details', { product: BINDING }, () => ({ data: { product: PRODUCT } }));
    try {
      await page.getByRole('heading', { name: 'Deep Orange Soy Candle' }).waitFor();
      const add = page.locator('.shop-buy__button');
      expect(await text(page, '.shop-price')).toBe('$25.00');
      expect(await add.isEnabled()).toBe(true);
      await pick(page, 'Satin');
      expect(await text(page, '.shop-price')).toMatch(/\$25\.00\s*Regular price\s*\$30\.00/);
      await pick(page, 'Charcoal');
      expect(await text(page, '.shop-price')).toBe('$26.25');
      expect(await page.locator('.shop-gallery__image').getAttribute('src')).toContain('/charcoal.png');
      await pick(page, 'Glazed');
      expect(await text(page, '.shop-buy__stock')).toContain('Sold out');
      expect(await add.isDisabled()).toBe(true);
      // Told in words beside the choice, not by color alone; and each option is a fieldset with its legend.
      expect(await page.locator('.shop-options__value', { hasText: 'Glazed' }).innerText()).toContain('Sold out');
      expect(await page.locator('fieldset > legend').count()).toBe(2);
      expect(await page.locator('.shop-buy__stock').getAttribute('role')).toBe('status');
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('chooses with the keyboard', async () => {
    const { page } = await open('details', { product: BINDING }, () => ({ data: { product: PRODUCT } }));
    try {
      await page.getByRole('radio', { name: 'Sand' }).focus();
      await page.keyboard.press('ArrowRight');
      expect(await text(page, '.shop-price')).toBe('$26.25');
    } finally {
      await page.close();
    }
  });

  it('asks for a variant past those read, and shows only the last choice’s answer', async () => {
    const all = PRODUCT.variants.nodes as Array<Record<string, any>>;
    const many = { ...PRODUCT, variants: { nodes: all.slice(0, 1), pageInfo: { hasNextPage: true, endCursor: 'x' } } };
    const { page, asked } = await open('details', { product: BINDING }, (op, v) => {
      if (op === 'GetProduct') return { data: { product: many } };
      const found = all.find((x) => x.selectedOptions.every((o: { name: string; value: string }) => v.selectedOptions!.some((s) => s.name === o.name && s.value === o.value)));
      // The first choice's answer comes long after the second's.
      return { data: { product: { id: PRODUCT.id, variantBySelectedOptions: found } }, wait: v.selectedOptions![0].value === 'Charcoal' ? 600 : 0 };
    });
    try {
      await page.getByRole('heading', { name: 'Deep Orange Soy Candle' }).waitFor();
      await pick(page, 'Charcoal');
      expect(await page.locator('.shop-buy__button').isDisabled()).toBe(true);
      await pick(page, 'Sand');
      await pick(page, 'Satin');
      await expect.poll(() => text(page, '.shop-price')).toMatch(/\$25\.00.*\$30\.00/s);
      await new Promise((r) => setTimeout(r, 800));
      expect(await text(page, '.shop-price')).toMatch(/\$25\.00.*\$30\.00/s);
      expect(asked.filter((a) => a.op === 'GetProductVariant').at(-1)!.v.selectedOptions).toEqual([{ name: 'Vessel Color', value: 'Sand' }, { name: 'Wax Finish', value: 'Satin' }]);
    } finally {
      await page.close();
    }
  });

  it('buys through one event, and says when the site has no cart', async () => {
    const answered = `window.addEventListener('so:cart-add', (e) => { window.added = { ...e.detail, respondWith: undefined }; e.detail.respondWith(Promise.resolve()); });`;
    for (const [prepare, said] of [[answered, 'Added to cart.'], ['0', 'The cart is not available here yet.']]) {
      const { page } = await open('details', { product: BINDING }, () => ({ data: { product: PRODUCT } }), { prepare });
      try {
        await page.getByRole('button', { name: 'Increase quantity' }).click();
        await page.locator('.shop-buy__button').click();
        await expect.poll(() => text(page, '.shop-buy__result')).toBe(said);
        if (said.startsWith('Added')) expect(await page.evaluate('window.added')).toEqual({ merchandiseId: PRODUCT.variants.nodes[0].id, quantity: 2 });
      } finally {
        await page.close();
      }
    }
  });

  it('shows a description without running or keeping anything it should not', async () => {
    const { page } = await open('details', { product: BINDING }, () => ({ data: { product: PRODUCT } }));
    try {
      const html = await page.locator('.shop-description').innerHTML();
      expect(html).toContain('<strong');
      expect(html).not.toMatch(/<(?:img|script)|javascript:|onerror/i);
      expect(await page.evaluate('window.hacked')).toBeUndefined();
    } finally {
      await page.close();
    }
  });

  it('pages, sorts and filters a collection by Shopify’s answers, and comes back to the same list from its address', async () => {
    const { page, asked, load, errors } = await open('grid', { collection: COLLECTION_BINDING, pageSize: 2, quickAdd: true }, collectionStore, { path: '/shop/' });
    const titles = () => page.locator('.shop-card__title').allInnerTexts();
    try {
      await expect.poll(titles).toEqual(['Candle 1', 'Candle 2']);
      await page.getByRole('button', { name: 'Show more' }).click();
      await expect.poll(titles).toEqual(['Candle 1', 'Candle 2', 'Candle 3', 'Candle 4']);
      expect(new URL(page.url()).searchParams.get('candles.show')).toBe('4');
      // A product and back: the address brings the same products, in one request.
      const address = page.url();
      const before = asked.length;
      await load(new URL(address).pathname + new URL(address).search);
      await expect.poll(titles).toEqual(['Candle 1', 'Candle 2', 'Candle 3', 'Candle 4']);
      expect(asked.slice(before).map((a) => a.v.first)).toEqual([4]);
      await page.getByRole('combobox', { name: 'Sort by' }).selectOption('price-down');
      await expect.poll(titles).toEqual(['Candle 5', 'Candle 4']);
      await page.getByRole('checkbox', { name: /In stock/ }).check();
      await expect.poll(titles).toEqual(['Candle 1']);
      expect(asked.at(-1)!.v.filters).toEqual([{ available: true }]);
      expect(new URL(page.url()).searchParams.getAll('candles.filter')).toEqual([IN_STOCK]);
      // A card's link goes to the product's page, and its button is never inside it.
      expect(await page.locator('.shop-card__link').first().getAttribute('href')).toBe('/products/candle-1');
      expect(await page.locator('a button, button a').count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('says it could not load, and tries again', async () => {
    let down = true;
    const { page } = await open('grid', { collection: COLLECTION_BINDING, pageSize: 2, errorMessage: 'The shop is resting.' }, (op, v) => (down ? null : collectionStore(op, v)));
    try {
      await page.getByText('The shop is resting.').waitFor({ timeout: 20_000 });
      down = false;
      await page.getByRole('button', { name: 'Try again' }).click();
      await expect.poll(() => page.locator('.shop-card').count()).toBe(2);
    } finally {
      await page.close();
    }
  }, 40_000);

  it('searches once a visitor pauses, for what they typed last', async () => {
    const { page, asked } = await open('search', { variant_layout: 'suggestions' }, (op) => (op === 'PredictiveSearch' ? { data: { predictiveSearch: { products: NAMES.slice(0, 2), collections: [], queries: [] } } } : null));
    try {
      await page.getByRole('searchbox').pressSequentially('candle', { delay: 20 });
      await expect.poll(() => page.locator('.shop-search__link').allInnerTexts()).toEqual(['Candle 1', 'Candle 2']);
      expect(asked.map((a) => a.v.query)).toEqual(['candle']);
      await page.keyboard.press('Escape');
      await expect.poll(() => page.locator('.shop-search__link').count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it('shows samples in the editor with no store, and says where a block belongs', async () => {
    const { page, asked } = await open('grid', {}, () => null, { script: editor });
    const alone = await open('price', {}, () => null, { script: editor });
    try {
      expect(await page.locator('.shop-card__title').first().innerText()).toBe('Sample product one');
      expect(asked).toEqual([]);
      expect(await alone.page.locator('.shop-hint').innerText()).toContain('Product details');
    } finally {
      await page.close();
      await alone.page.close();
    }
  });
});

describe('the shop components in an exported website', () => {
  it('are plain files with no samples, editor marks or Builder packages', () => {
    const files = generateProject(site(MOCK));
    const shop = [...files].filter(([path]) => path.startsWith(`${RUNTIME_DIR}/Shop`) || path.startsWith(`${RUNTIME_DIR}/shop`));
    expect(shop.length).toBeGreaterThan(10);
    for (const [path, source] of shop) {
      expect(source, path).not.toMatch(/data-so-editor-only|Sample product|<!-- \/?editor|\/\* \/?editor/);
      for (const m of source.matchAll(/from '([^']+)'/g)) expect(m[1], path).toMatch(/^(?:svelte$|\.{1,2}\/|\$app\/)/);
    }
    expect(files.get(`${RUNTIME_DIR}/shop-connection.js`)).toContain('export const samples = null;');
  });
});

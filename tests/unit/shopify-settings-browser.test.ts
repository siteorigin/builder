/**
 * Site settings > Shopify in a real browser (#3218): the three ways in, a store tested before it can be connected and
 * what the test found said with what to do about it, a demo store's switch to a live one and its demo website, the
 * products components chose from another store chosen again by their exact ID, a live store's admin, its server
 * endpoints set up again where they stopped partway or name another store, and Disconnect bound to the store it
 * showed. Stop stays in reach while a test runs, and what was shown of one store or opening never stays for another.
 * The main process is a fake that records what it is asked and answers as Site settings' own calls would be.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import { CHECKOUT_LOCKED_NOTICE, type ShopifyCheck } from '@shared/shopify-setup';
import type { ShopifyConnection } from '@shared/shopify/connection';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { allTrees, getTree } from '@engine/tree';
// The panels reach the page through the bundle alone: imported here too, so a change to one runs this file.
import '../../src/renderer/src/panels/SiteSettingsSections.tsx?raw';
import '../../src/renderer/src/panels/ShopifySettings.tsx?raw';
import { controlHeights } from './control-heights';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://site-shopify.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  `import ${src('renderer/src/styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SiteSettingsSections } from ${src('renderer/src/panels/SiteSettingsSections')};`,
  `import { pendingConfirms, useStore } from ${src('renderer/src/store')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks(window.__packs);',
  'let revision = 0;',
  "window.show = (state, workspaceKey = 'w1') => flushSync(() => useStore.setState({ screen: 'editor', snapshot: { state, revision: ++revision, workspaceKey, conflicts: [], recentExports: [], diagnostics: [] } }));",
  'window.developer = () => flushSync(() => useStore.setState({ settings: { ...(useStore.getState().settings ?? {}), developerMode: true } }));',
  'window.confirms = () => pendingConfirms().map((c) => ({ title: c.title, details: c.details ?? [] }));',
  'window.answerConfirm = (ok) => pendingConfirms()[0].resolve(ok);',
  "window.mount = (state) => { window.show(state); flushSync(() => createRoot(document.getElementById('root')).render(h('div', { className: 'panel-body ss', style: { height: '860px', overflow: 'auto' } }, h(SiteSettingsSections, { group: 'commerce', say: () => {} })))); };"
].join('\n');

/** The preload bridge: Shopify's calls are recorded and answered from window.answers, every other call answers nothing. */
const BRIDGE = `
  window.calls = [];
  window.answers = {};
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on' || path.endsWith('.on') || /\\.on[A-Z]/.test(path)) return () => {};
      if (path === 'app.info') return Promise.resolve({ dev: false });
      if (path.startsWith('project.shopify') || path === 'app.openExternal') {
        window.calls.push({ path, args: JSON.parse(JSON.stringify(args)) });
        const a = window.answers[path];
        return Promise.resolve(typeof a === 'function' ? a(...args) : a);
      }
      return Promise.resolve(undefined);
    }
  });
  window.builder = any('');
`;

async function bundle(): Promise<{ script: string; styles: string }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'site-shopify',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('Site settings did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const DEMO: ShopifyConnection = {
  connectionId: 'shop-demo1',
  provider: 'shopify',
  mode: 'mock',
  shopDomain: 'candles.mock.shop',
  apiVersion: '2026-10'
};
const LIVE: ShopifyConnection = {
  connectionId: 'shop-live1',
  provider: 'shopify',
  mode: 'live',
  shopDomain: 'harbour-lane.myshopify.com',
  apiVersion: '2026-10',
  publicToken: '0123456789abcdef0123456789abcdef'
};
const SHOP = {
  name: 'Candles',
  currency: 'USD',
  products: [
    {
      id: 'gid://shopify/Product/4444',
      handle: 'deep-orange-soy-candle',
      title: 'Deep Orange Soy Candle',
      price: { amount: '25.0', currencyCode: 'USD' },
      imageUrl: null
    }
  ],
  collections: [{ id: 'gid://shopify/Collection/616', handle: 'earthen-glow-vessels', title: 'Earthen Glow Vessels' }],
  moreProducts: true,
  moreCollections: false
};
const CONNECTED: ShopifyCheck = {
  state: 'connected-demo',
  message: 'Connected to the Candles demo store.',
  remedies: [],
  shop: SHOP,
  checkedAt: '2026-12-02T00:00:00.000Z'
};
const TOKENS_PATH = 'Shopify admin > Sales channels > Headless > your storefront > Storefront API > Manage > Credentials';
const REFUSED: ShopifyCheck = {
  state: 'invalid-credentials',
  message: 'Shopify refused the token.',
  remedies: ['token', 'headless-channel'],
  checkedAt: '2026-12-02T00:00:00.000Z'
};
const LIVE_SHOP = {
  name: 'Harbour Lane',
  currency: 'NZD',
  products: [
    {
      id: 'gid://shopify/Product/9001',
      handle: 'linen-apron',
      title: 'Linen Apron',
      price: { amount: '48.0', currencyCode: 'NZD' },
      imageUrl: null
    }
  ],
  collections: [],
  moreProducts: false,
  moreCollections: false
};
const LIVE_CHECK: ShopifyCheck = {
  state: 'connected-live',
  message: 'Connected to Harbour Lane.',
  remedies: [],
  shop: LIVE_SHOP,
  checkedAt: '2026-12-02T00:00:00.000Z'
};
const FILES = [
  'src/routes/api/shopify/products/+server.ts',
  'src/routes/api/shopify/product/+server.ts',
  'src/routes/api/shopify/cart/+server.ts'
];
const endpoints = (over: Record<string, unknown> = {}) => ({
  ok: true,
  status: {
    endpoints: {
      installed: FILES,
      changed: [],
      missing: [],
      local: { SHOPIFY_STORE_DOMAIN: true, SHOPIFY_STOREFRONT_PRIVATE_TOKEN: false },
      domain: LIVE.shopDomain,
      declared: true,
      ...over
    },
    demoAllowed: false
  }
});

const blank = () => createStarterState('business', 'Harbour Lane', false);
const connected = (connection: ShopifyConnection) => applyOperations(blank(), [{ type: 'shopify.connect', connection } as never]).state;
/** `state` for a site with a server, where the endpoints are offered. */
const onServer = (state: ReturnType<typeof blank>) =>
  applyOperations(state, [{ type: 'site.update', deployTarget: 'node' } as never]).state;

describe.skipIf(!browserInstalled)('Site settings > Shopify (#3218)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const packs = JSON.stringify(listThemes()).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 420, height: 900 }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(10_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__packs = ${packs};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.evaluate("window.answers['project.shopifyStatus'] = { ok: true, status: { endpoints: null, demoAllowed: false } }");
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const mount = (state: ProjectState) => page.evaluate(`window.mount(${JSON.stringify(state)})`);
  const show = (state: ProjectState, workspaceKey = 'w1') =>
    page.evaluate(`window.show(${JSON.stringify(state)}, ${JSON.stringify(workspaceKey)})`);
  /** Answer `path` only once the test says so: release(value) does. */
  const deferred = (path: string) =>
    page.evaluate(`window.answers[${JSON.stringify(path)}] = () => new Promise((r) => (window.release = r))`);
  const release = (value: unknown) => page.evaluate(`window.release(${JSON.stringify(value)})`);
  const confirms = () =>
    page.evaluate('window.confirms()') as Promise<Array<{ title: string; details: Array<{ kind: string; text: string }> }>>;
  const answer = (path: string, value: unknown) => page.evaluate(`window.answers[${JSON.stringify(path)}] = ${JSON.stringify(value)}`);
  const calls = (path: string) =>
    page.evaluate(`window.calls.filter((c) => c.path === ${JSON.stringify(path)}).map((c) => c.args)`) as Promise<unknown[][]>;
  const button = (name: string) => page.getByRole('button', { name, exact: true });

  it('tests a demo store before it can be connected, then connects it, showing what the test found', async () => {
    await mount(blank());
    await expect.poll(() => page.getByText('No store connected').count()).toBe(1);
    expect(await page.getByRole('radio', { name: 'Demo store' }).getAttribute('aria-checked')).toBe('true');
    expect(await button('Connect').isDisabled()).toBe(true);
    await page.getByRole('combobox', { name: 'Sample catalog' }).selectOption('candles.mock.shop');
    await answer('project.shopifyTest', { ok: true, check: CONNECTED });
    await button('Test connection').click();
    await expect.poll(() => page.getByText('Deep Orange Soy Candle').count()).toBe(1);
    expect(await page.getByText('Test passed', { exact: true }).count()).toBe(1);
    expect(await page.getByText('$25.00').count()).toBe(1);
    expect(await calls('project.shopifyTest')).toEqual([[{ draft: { mode: 'mock', shopDomain: 'candles.mock.shop' } }, 'w1']]);
    await answer('project.shopifySave', { ok: true, revision: 2, check: CONNECTED, connection: DEMO });
    await button('Connect').click();
    await expect.poll(() => calls('project.shopifySave')).toEqual([[{ draft: { mode: 'mock', shopDomain: 'candles.mock.shop' } }, 'w1']]);
    // Once the editor shows it saved, the section shows the store, with what the test found.
    await show(connected(DEMO));
    await expect.poll(() => button('Switch to my store').count()).toBe(1);
    expect(await page.getByText('Deep Orange Soy Candle').count()).toBe(1);
  });

  it('says what a refused store needs, and does not let it be connected', async () => {
    await mount(blank());
    await page.getByRole('radio', { name: 'My store' }).click();
    await page.getByRole('textbox', { name: 'Store address' }).fill('harbour-lane.myshopify.com');
    await page.getByRole('textbox', { name: 'Public access token' }).fill('ffffffffffffffffffffffffffffffff');
    await answer('project.shopifyTest', { ok: true, check: REFUSED });
    await button('Test connection').click();
    await expect.poll(() => page.getByText('Shopify refused the token', { exact: true }).count()).toBe(1);
    // Publishing to a channel never fixes a refused token: only the token's fix is offered.
    expect(await page.getByText(/Publish products and collections to the Headless sales channel/).count()).toBe(0);
    expect(await page.getByText(/Check the public token/).count()).toBe(1);
    expect(await button('Connect').isDisabled()).toBe(true);
    expect(await calls('project.shopifyTest')).toEqual([
      [{ draft: { mode: 'live', shopDomain: 'harbour-lane.myshopify.com', publicToken: 'ffffffffffffffffffffffffffffffff' } }, 'w1']
    ]);
    // Changing what was tested asks for a test again.
    await answer('project.shopifyTest', { ok: true, check: { ...CONNECTED, state: 'connected-live' } });
    await button('Test connection').click();
    await expect.poll(() => button('Connect').isDisabled()).toBe(false);
    await page.getByRole('textbox', { name: 'Store address' }).fill('other.myshopify.com');
    expect(await button('Connect').isDisabled()).toBe(true);
    // A store tested with no token is told where the public one is.
    await page.getByRole('textbox', { name: 'Public access token' }).fill('');
    await answer('project.shopifyTest', { ok: true, check: REFUSED });
    await button('Test connection').click();
    await expect
      .poll(() => page.getByText(`Add the storefront’s token: copy the Storefront API public access token from ${TOKENS_PATH}.`).count())
      .toBe(1);
    // So is a saved store's replacement token that Shopify refuses.
    await mount(connected(LIVE));
    await button('Replace token').click();
    await page.getByRole('textbox', { name: 'Public access token' }).fill('ffffffffffffffffffffffffffffffff');
    await button('Test connection').click();
    await expect
      .poll(() => page.getByText(`Check the token: copy the Storefront API public access token from ${TOKENS_PATH}.`).count())
      .toBe(1);
  });

  it('sends a new store to Shopify, then on to connecting it', async () => {
    await mount(blank());
    await page.getByRole('radio', { name: 'New store' }).click();
    await button('Create a store at Shopify').click();
    await expect.poll(() => calls('app.openExternal')).toEqual([['https://www.shopify.com/free-trial']]);
    await button('Connect my store').click();
    expect(await page.getByRole('radio', { name: 'My store' }).getAttribute('aria-checked')).toBe('true');
  });

  it('allows a demo store’s demo website, and switches the demo store for a live one', async () => {
    await mount(connected(DEMO));
    await answer('project.shopifyAllowDemo', { ok: true, demoAllowed: true });
    const allow = page.getByRole('switch', { name: 'Allow publishing a demo website' });
    expect(await allow.getAttribute('aria-checked')).toBe('false');
    await answer('project.shopifyStatus', { ok: true, status: { endpoints: null, demoAllowed: true } });
    await allow.click();
    await expect.poll(() => allow.getAttribute('aria-checked')).toBe('true');
    expect(await calls('project.shopifyAllowDemo')).toEqual([[true, 'w1']]);
    await button('Switch to my store').click();
    // Straight to the store's address: switching to your own store is the only way on from a demo one.
    await expect.poll(() => page.getByRole('textbox', { name: 'Store address' }).count()).toBe(1);
    expect(await page.getByRole('radio', { name: 'My store' }).count()).toBe(0);
    expect(await button('Switch to this store').count()).toBe(1);
    await button('Cancel').click();
    expect(await button('Switch to my store').count()).toBe(1);
  });

  it('opens a live store’s admin, and has no demo website for it', async () => {
    await mount(connected(LIVE));
    await button('Open Shopify admin').click();
    await expect.poll(() => calls('app.openExternal')).toEqual([['https://admin.shopify.com/store/harbour-lane']]);
    expect(await page.getByRole('switch', { name: 'Allow publishing a demo website' }).count()).toBe(0);
    await answer('project.shopifyTest', {
      ok: true,
      check: { ...CONNECTED, state: 'connected-live', message: 'Connected to Harbour Lane.' }
    });
    await button('Test connection').click();
    await expect.poll(() => page.locator('.shopify-state').textContent()).toBe('Connected');
    // The site's own connection is tested: no draft is sent.
    expect(await calls('project.shopifyTest')).toEqual([[{}, 'w1']]);
    expect(await button('Test again').count()).toBe(1);
  });

  it('says a working store with its password page still on sends checkout to that page, on a draft and on the saved store (#3551)', async () => {
    const NOTICE = CHECKOUT_LOCKED_NOTICE;
    await mount(connected(LIVE));
    expect(await page.getByText(NOTICE).count()).toBe(0);
    await answer('project.shopifyTest', { ok: true, check: { ...LIVE_CHECK, checkoutNotice: NOTICE } });
    await button('Test connection').click();
    await expect.poll(() => page.locator('.shopify-state').textContent()).toBe('Connected');
    await expect.poll(() => page.getByText(NOTICE, { exact: true }).count()).toBe(1);

    await mount(blank());
    await page.getByRole('radio', { name: 'My store' }).click();
    await page.getByRole('textbox', { name: 'Store address' }).fill('harbour-lane.myshopify.com');
    await page.getByRole('textbox', { name: 'Public access token' }).fill('ffffffffffffffffffffffffffffffff');
    await answer('project.shopifyTest', { ok: true, check: { ...LIVE_CHECK, checkoutNotice: NOTICE } });
    await button('Test connection').click();
    await expect.poll(() => page.locator('.shopify-result').getByText(NOTICE, { exact: true }).count()).toBe(1);
    // Announced with the pass, and again once the store is saved.
    expect(await page.getByRole('status').filter({ hasText: NOTICE }).count()).toBe(1);
    await answer('project.shopifySave', { ok: true, revision: 2, check: { ...LIVE_CHECK, checkoutNotice: NOTICE }, connection: LIVE });
    await button('Connect').click();
    await show(connected(LIVE));
    await expect
      .poll(() =>
        page
          .getByRole('status')
          .filter({ hasText: `Connected: Harbour Lane. ${NOTICE}` })
          .count()
      )
      .toBe(1);
    expect(await page.locator('.shopify-checkout-notice.is-saved').getByText(NOTICE, { exact: true }).count()).toBe(1);
  });

  it('chooses again, from this store and by its exact ID, a product a component chose from the demo store', async () => {
    let state = connected(LIVE);
    const at = allTrees(state).find((t) => Object.values(t.tree.nodes).some((n) => n.kind === 'instance'))!;
    state = structuredClone(state);
    const node = Object.values(getTree(state, at.owner).nodes).find((n): n is InstanceNode => n.kind === 'instance')!;
    const from = { kind: 'product', connectionId: 'shop-demo1', id: 'gid://shopify/Product/4444', handle: 'deep-orange-soy-candle' };
    node.props = { ...node.props, featured: from };
    await mount(state);
    await expect.poll(() => page.getByText('Chosen from another store (1)').count()).toBe(1);
    // Two pages of the store's products: the second asked for with the first's cursor.
    await page.evaluate(
      `window.answers['project.shopifyCatalogue'] = (req) => req.after === 'page-1' ? { ok: true, connectionId: 'shop-live1', items: [{ id: 'gid://shopify/Product/9001', handle: 'soy-candle', title: 'Soy Candle' }], cursor: null } : { ok: true, connectionId: 'shop-live1', items: [{ id: 'gid://shopify/Product/9000', handle: 'beeswax-candle', title: 'Beeswax Candle' }], cursor: 'page-1' }`
    );
    await answer('project.shopifyRemap', { ok: true, revision: 3 });
    await button('Choose again').click();
    expect(await page.getByRole('textbox', { name: 'Search the store’s products' }).inputValue()).toBe('deep orange soy candle');
    // Search is as tall as its field (#3389).
    expect(await controlHeights(page.locator('.shopify-remap .shopify-actions'))).toEqual([30, 30]);
    await button('Search').click();
    await expect.poll(() => button('Beeswax Candle').count()).toBe(1);
    await button('More').click();
    await expect.poll(() => button('Soy Candle').count()).toBe(1);
    expect(await button('Beeswax Candle').count()).toBe(1);
    expect(await button('More').count()).toBe(0);
    await button('Soy Candle').click();
    await expect
      .poll(() => calls('project.shopifyRemap'))
      .toEqual([
        [
          {
            connectionId: 'shop-live1',
            place: { owner: at.owner, nodeId: node.id, path: ['props', 'featured'] },
            from,
            id: 'gid://shopify/Product/9001'
          },
          'w1'
        ]
      ]);
    expect(await calls('project.shopifyCatalogue')).toEqual([
      [{ kind: 'product', search: 'deep orange soy candle' }, 'w1'],
      [{ kind: 'product', search: 'deep orange soy candle', after: 'page-1' }, 'w1']
    ]);
    // Words changed since: the results go, so a choice is never made from a search for other words.
    await page.getByRole('textbox', { name: 'Search the store’s products' }).fill('apron');
    expect(await button('Soy Candle').count()).toBe(0);
    // A search answered from another store (the site switched meanwhile) offers nothing to choose.
    await answer('project.shopifyCatalogue', {
      ok: true,
      connectionId: 'shop-other',
      items: [{ id: 'gid://shopify/Product/1', handle: 'apron', title: 'Apron' }],
      cursor: null
    });
    await button('Search').click();
    await expect.poll(() => page.getByText('The site’s store changed meanwhile. Search again.').count()).toBe(1);
    expect(await button('Apron').count()).toBe(0);
  });

  it('switches a demo store for a live one, all the way, and shows a report only beside the store it tested', async () => {
    await mount(connected(DEMO));
    await answer('project.shopifyTest', { ok: true, check: CONNECTED });
    await button('Test connection').click();
    await expect.poll(() => page.getByText('Deep Orange Soy Candle').count()).toBe(1);
    await button('Switch to my store').click();
    await page.getByRole('textbox', { name: 'Store address' }).fill('harbour-lane.myshopify.com');
    await page.getByRole('textbox', { name: 'Public access token' }).fill(LIVE.publicToken!);
    await answer('project.shopifyTest', { ok: true, check: LIVE_CHECK });
    await button('Test connection').click();
    await expect.poll(() => page.getByText('Linen Apron').count()).toBe(1);
    await answer('project.shopifySave', { ok: true, revision: 2, check: LIVE_CHECK, connection: LIVE });
    await button('Switch to this store').click();
    await expect
      .poll(() => calls('project.shopifySave'))
      .toEqual([[{ draft: { mode: 'live', shopDomain: 'harbour-lane.myshopify.com', publicToken: LIVE.publicToken } }, 'w1']]);
    // Until the editor shows the live store saved, neither store's report is beside the demo store.
    await expect.poll(() => button('Switch to my store').count()).toBe(1);
    expect(await page.getByText('Linen Apron').count()).toBe(0);
    expect(await page.getByText('Deep Orange Soy Candle').count()).toBe(0);
    await show(connected(LIVE));
    await expect.poll(() => page.getByText('Linen Apron').count()).toBe(1);
    // Named as the test found it, with its address in the details under it.
    expect(await page.locator('.shopify-summary strong').textContent()).toBe('Harbour Lane');
    expect(await page.locator('.shopify-meta').textContent()).toContain('harbour-lane.myshopify.com');
    // One fact to a line, and no middle dot joining them: the whole screen is free of the separator.
    expect(await page.locator('.shopify-meta li').count()).toBeGreaterThan(1);
    expect(await page.locator('.shopify-settings').innerText()).not.toContain('·');
    expect(await page.getByRole('switch', { name: 'Allow publishing a demo website' }).count()).toBe(0);
    // The same store with another public token is a connection the report was not of.
    await show(connected({ ...LIVE, publicToken: 'ffffffffffffffffffffffffffffffff' }));
    await expect.poll(() => page.getByText('Linen Apron').count()).toBe(0);
  });

  it('keeps Stop in reach while a test runs, and holds the way in still until it ends', async () => {
    await mount(blank());
    await deferred('project.shopifyTest');
    await button('Test connection').click();
    await expect.poll(() => button('Stop').count()).toBe(1);
    expect(await page.getByRole('status').filter({ hasText: 'Testing the store…' }).count()).toBe(1);
    // The way in stays live: changing it stops the test. Connect waits for a test that passes.
    expect(await page.getByRole('radio', { name: 'New store' }).isDisabled()).toBe(false);
    expect(await button('Connect').isDisabled()).toBe(true);
    await button('Stop').click();
    await expect.poll(() => calls('project.shopifyCancel')).toEqual([[]]);
    // Stopped at once, and said: the late answer changes nothing.
    await expect.poll(() => button('Stop').count()).toBe(0);
    expect(await page.getByRole('status').filter({ hasText: 'Test stopped.' }).count()).toBe(1);
    await release({ ok: false, message: 'The test was stopped.', canceled: true });
    expect(await page.getByText('The test was stopped.').count()).toBe(0);
    expect(await button('Connect').isDisabled()).toBe(true);
  });

  it('says why a tested store was not saved, beside what the test found', async () => {
    await mount(blank());
    await answer('project.shopifyTest', { ok: true, check: CONNECTED });
    await button('Test connection').click();
    await expect.poll(() => page.getByText('Deep Orange Soy Candle').count()).toBe(1);
    await answer('project.shopifySave', {
      ok: false,
      message: 'The project changed while the store was being tested, so it was not saved. Save it again.',
      check: CONNECTED
    });
    await button('Connect').click();
    await expect.poll(() => page.getByRole('alert').filter({ hasText: 'so it was not saved' }).count()).toBe(1);
    expect(await page.getByText('Deep Orange Soy Candle').count()).toBe(1);
  });

  it('forgets a draft and its report when the project is opened again', async () => {
    await mount(blank());
    await answer('project.shopifyTest', { ok: true, check: CONNECTED });
    await button('Test connection').click();
    await expect.poll(() => page.getByText('Deep Orange Soy Candle').count()).toBe(1);
    await show(blank(), 'w2');
    await expect.poll(() => page.getByText('Deep Orange Soy Candle').count()).toBe(0);
    await button('Test connection').click();
    await expect.poll(async () => (await calls('project.shopifyTest')).map((c) => c[1])).toEqual(['w1', 'w2']);
  });

  it('disconnects only the store it showed, once confirmed, saying what goes with it', async () => {
    await answer('project.shopifyStatus', endpoints());
    await mount(connected(LIVE));
    await button('Disconnect').click();
    await expect.poll(async () => (await confirms()).length).toBe(1);
    const [asked] = await confirms();
    expect(asked.details.map((d) => d.kind)).toEqual(['lose', 'undo']);
    expect(asked.details[0].text).toMatch(/endpoints are removed, with the store’s address and private token/);
    await page.evaluate('window.answerConfirm(false)');
    expect(await calls('project.shopifyDisconnect')).toEqual([]);
    await answer('project.shopifyDisconnect', { ok: true, revision: 4 });
    await button('Disconnect').click();
    await expect.poll(async () => (await confirms()).length).toBe(1);
    await page.evaluate('window.answerConfirm(true)');
    // Bound to what was confirmed: endpoints to remove with it.
    await expect.poll(() => calls('project.shopifyDisconnect')).toEqual([[{ connectionId: 'shop-live1', endpoints: true }, 'w1']]);
    // None installed: confirmed without them, which the main process holds it to.
    await answer('project.shopifyStatus', endpoints({ installed: [], missing: FILES, domain: null, declared: false }));
    await show(connected(LIVE));
    await button('Disconnect').click();
    await expect.poll(async () => (await confirms()).length).toBe(1);
    expect((await confirms())[0].details.map((d) => d.kind)).toEqual(['undo']);
    await page.evaluate('window.answerConfirm(true)');
    await expect
      .poll(async () => (await calls('project.shopifyDisconnect')).at(-1))
      .toEqual([{ connectionId: 'shop-live1', endpoints: false }, 'w1']);
  });

  it('asks what goes with the store as it is on disk at Disconnect, and does not offer it over an endpoint changed', async () => {
    await mount(connected(LIVE));
    await expect.poll(() => calls('project.shopifyStatus')).toHaveLength(1);
    // Changed on disk since the panel last asked: Disconnect asks again, and offers nothing to confirm.
    await answer('project.shopifyStatus', endpoints({ installed: FILES.slice(0, 2), changed: [FILES[2]] }));
    await button('Disconnect').click();
    await expect.poll(() => calls('project.shopifyStatus')).toHaveLength(2);
    expect(await confirms()).toEqual([]);
    expect(await calls('project.shopifyDisconnect')).toEqual([]);
    // Put back as it was: the confirmation says the endpoints go with the store.
    await answer('project.shopifyStatus', endpoints());
    await button('Disconnect').click();
    await expect.poll(async () => (await confirms()).length).toBe(1);
    expect((await confirms())[0].details.map((d) => d.kind)).toEqual(['lose', 'undo']);
    await page.evaluate('window.answerConfirm(false)');
  });

  it('sets up again endpoints that stopped partway, or name another store, and shows what a refused private token needs', async () => {
    await page.evaluate('window.developer()');
    // A site with no server keeps no endpoints to set up: nothing of them is offered.
    await answer('project.shopifyStatus', endpoints({ installed: [FILES[0]], missing: FILES.slice(1) }));
    await mount(connected(LIVE));
    await expect.poll(() => calls('project.shopifyStatus')).toHaveLength(1);
    expect(await page.getByText('Server endpoints').count()).toBe(0);
    await show(onServer(connected(LIVE)));
    await expect.poll(() => button('Install the missing endpoints').count()).toBe(1);
    expect(await button('Replace token').count()).toBe(1);
    // The list says which routes are not there.
    expect(
      (await page.locator('.shopify-endpoints').getByRole('listitem').allInnerTexts()).map((t) => /not there$/.test(t.trim()))
    ).toEqual([false, true, true]);
    await answer('project.shopifyInstallEndpoints', { ok: true, files: FILES.slice(1) });
    await button('Install the missing endpoints').click();
    await expect.poll(() => calls('project.shopifyInstallEndpoints')).toEqual([[{ connectionId: 'shop-live1' }, 'w1']]);
    // Installed, but naming the demo store the site was switched from.
    await answer('project.shopifyStatus', endpoints({ domain: 'candles.mock.shop' }));
    await show(onServer(connected({ ...LIVE, publicToken: 'ffffffffffffffffffffffffffffffff' })));
    await expect.poll(() => button('Point them at this store').count()).toBe(1);
    expect(await page.getByText('The endpoints name candles.mock.shop in .env, not this store, so they answer nothing.').count()).toBe(1);
    // Installed by the assistant (#3222): no store named and no private token, so they ask the site's store as a
    // browser would, and nothing needs repairing. A private token with no store named does.
    await answer(
      'project.shopifyStatus',
      endpoints({ domain: null, local: { SHOPIFY_STORE_DOMAIN: false, SHOPIFY_STOREFRONT_PRIVATE_TOKEN: false } })
    );
    await show(onServer(connected({ ...LIVE, publicToken: 'd'.repeat(32) })));
    await expect
      .poll(() => page.getByText('Signs in with the public token: give it a private token to sign in as a server.').count())
      .toBe(1);
    expect(await button('Point them at this store').count()).toBe(0);
    expect(await page.getByText(/answer nothing/).count()).toBe(0);
    await answer(
      'project.shopifyStatus',
      endpoints({ domain: null, local: { SHOPIFY_STORE_DOMAIN: false, SHOPIFY_STOREFRONT_PRIVATE_TOKEN: true } })
    );
    await show(onServer(connected({ ...LIVE, publicToken: 'c'.repeat(32) })));
    await expect.poll(() => button('Point them at this store').count()).toBe(1);
    expect(await page.getByText('The private token in .env names no store, so the endpoints answer nothing.').count()).toBe(1);
    // The store they name in other case or with spaces around it is this one, as the endpoints read it.
    await answer(
      'project.shopifyStatus',
      endpoints({
        domain: ` ${LIVE.shopDomain.toUpperCase()} `,
        local: { SHOPIFY_STORE_DOMAIN: true, SHOPIFY_STOREFRONT_PRIVATE_TOKEN: true }
      })
    );
    await show(onServer(connected({ ...LIVE, publicToken: 'f'.repeat(32) })));
    await expect.poll(() => page.getByText('Signs in with the private token saved in .env.').count()).toBe(1);
    expect(await page.getByText(/answer nothing/).count()).toBe(0);
    expect(await button('Point them at this store').count()).toBe(0);
    // An install that stopped before declaring both variables: offered to finish.
    await answer('project.shopifyStatus', endpoints({ declared: false }));
    await show(onServer(connected({ ...LIVE, publicToken: 'e'.repeat(32) })));
    await expect.poll(() => button('Finish installing').count()).toBe(1);
    expect(await page.getByText('An install stopped partway: a variable the endpoints read is not declared.').count()).toBe(1);
    await button('Finish installing').click();
    await expect.poll(async () => (await calls('project.shopifyInstallEndpoints')).length).toBe(2);
    // All in place: a private token, tested and refused, says what to do about it.
    await answer('project.shopifyStatus', endpoints());
    await show(onServer(connected(LIVE)));
    await expect.poll(() => button('Save token').count()).toBe(1);
    // The private token is found where the public one is, and starts as Headless issues it.
    expect(await page.getByText(`Optional. Find it in ${TOKENS_PATH}.`, { exact: true }).count()).toBe(1);
    expect(await page.getByLabel('Private access token').getAttribute('placeholder')).toBe('shpat_…');
    await page.getByLabel('Private access token').fill('shpss_refused');
    await answer('project.shopifySetPrivateToken', { ok: false, message: REFUSED.message, check: REFUSED });
    await button('Save token').click();
    await expect.poll(() => page.getByText('Shopify refused the token', { exact: true }).count()).toBe(1);
    expect(await page.getByText(/Check the public token/).count()).toBe(1);
    expect(await calls('project.shopifySetPrivateToken')).toEqual([[{ connectionId: 'shop-live1', privateToken: 'shpss_refused' }, 'w1']]);
  });
  it('sets out the endpoints before installing: what they do, the routes as a list, the token, then the action (#3603)', async () => {
    await page.evaluate('window.developer()');
    await answer('project.shopifyStatus', endpoints({ installed: [], missing: FILES, domain: null, declared: false }));
    await mount(onServer(connected(LIVE)));
    await expect.poll(() => button('Install endpoints').count()).toBe(1);
    const section = page.locator('.shopify-endpoints');
    // Listed as the installed state lists them, with nothing said of files that were never installed.
    expect((await section.getByRole('listitem').allInnerTexts()).map((t) => t.trim())).toEqual([
      'GET /api/shopify/products',
      'GET /api/shopify/product',
      'POST /api/shopify/cart'
    ]);
    expect(await section.getByText(`Optional. Find it in ${TOKENS_PATH}.`, { exact: true }).count()).toBe(1);
    expect(await section.getByText(/\.env|never shown/).count()).toBe(0);
    // The list, the field and the button in that order, each set well apart from what is above it.
    const box = async (selector: string) => (await section.locator(selector).boundingBox())!;
    const [list, field, actions] = [await box('.shopify-files'), await box('.field'), await box('.shopify-actions')];
    const about = await box('.shopify-endpoints-about > p');
    // The explanation leads, with its list close under it.
    expect(list.y).toBeGreaterThanOrEqual(about.y + about.height);
    expect(list.y - (about.y + about.height)).toBeLessThan(10);
    expect(field.y - (list.y + list.height)).toBeGreaterThanOrEqual(10);
    expect(actions.y - (field.y + field.height)).toBeGreaterThanOrEqual(10);
    // A demo store's installed endpoints have no token and nothing to do: no empty row under them.
    await answer('project.shopifyStatus', endpoints({ domain: DEMO.shopDomain }));
    await show(onServer(connected(DEMO)));
    await expect.poll(() => section.getByRole('listitem').count()).toBe(3);
    await expect.poll(() => section.locator('.field').count()).toBe(0);
    expect(await section.locator('.shopify-actions').count()).toBe(0);
    // One with a repair to make keeps its button.
    await answer('project.shopifyStatus', endpoints({ installed: [FILES[0]], missing: FILES.slice(1), domain: DEMO.shopDomain }));
    await show(onServer(connected({ ...DEMO, connectionId: 'shop-demo2' })));
    await expect.poll(() => button('Install the missing endpoints').count()).toBe(1);
  });
});

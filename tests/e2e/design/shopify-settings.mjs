// Design capture for Site settings > Shopify: the three ways in (a demo store, your own store, a new one), a test
// under way and each state a test can come to, connected to a demo store and to a live one with its catalogue,
// replacing the token, switching a demo store for a live one, and disconnecting. Opt-in only, never part of
// `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/shopify-settings.mjs
//
// Shopify is answered in the main process, where the store is tested: the demo stores are Mock.shop itself, and the
// live stores (`*.myshopify.com`) are made from Mock.shop's coffee catalogue, or refuse the token, answer with nothing,
// are paused, can't be reached, or wait until the test is stopped, as the capture asks. Product images load from
// Shopify's CDN, so this needs the network. Writes `{state}--{theme}.png`, the whole window. Every capture is checked
// on screen after it settles, and a state that did not render throws instead of writing a wrong image.
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('shopify settings capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'shopify-settings');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-shopify-')));
const { app, win } = await launch(WORK);
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
const pause = (ms) => win.waitForTimeout(ms);
const written = [];

const STORE = 'harbour-lane-goods.myshopify.com';
const EMPTY = 'harbour-lane-empty.myshopify.com';
const PAUSED = 'harbour-lane-paused.myshopify.com';
const GOOD_TOKEN = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6';
const BAD_TOKEN = 'f0e1d2c3b4a5f6e7d8c9b0a1f2e3d4c5';

// ---- Shopify, answered in the main process ----
await app.evaluate(
  async (_electron, { store, empty, paused, bad }) => {
    const real = globalThis.fetch.bind(globalThis);
    const fake = (globalThis.__soShopifyFake = { hang: false, offline: false });
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    globalThis.fetch = async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      const host = url.hostname;
      const shopify = host === 'mock.shop' || host.endsWith('.mock.shop') || host.endsWith('.myshopify.com');
      if (!shopify) return real(input, init);
      if (fake.hang)
        return new Promise((_, reject) => {
          const signal = init.signal;
          if (signal?.aborted) return reject(new DOMException('aborted', 'AbortError'));
          signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        });
      if (fake.offline) throw new TypeError('fetch failed');
      if (!host.endsWith('.myshopify.com')) return real(input, init);
      const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
      const token = Object.entries(headers).find(([k]) => k.includes('token'))?.[1];
      if (token === bad) return json({ errors: [{ message: 'Unauthorized' }] }, 401);
      if (host === paused) return json({ errors: [{ message: 'Unavailable Shop' }] }, 402);
      const body = JSON.parse(String(init.body));
      const op = /^(?:query|mutation)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(body.query)?.[1];
      if (op === 'ShopIdentity')
        return json({ data: { shop: { name: 'Harbour Lane Goods' }, localization: { country: { currency: { isoCode: 'NZD' } } } } });
      if (host === empty) {
        const page = { hasNextPage: false, hasPreviousPage: false, startCursor: null, endCursor: null };
        if (op === 'ListProducts') return json({ data: { products: { pageInfo: page, nodes: [] } } });
        if (op === 'ListCollections') return json({ data: { collections: { pageInfo: page, nodes: [] } } });
      }
      // The live store is Mock.shop's coffee catalogue.
      const h = { ...headers };
      for (const k of Object.keys(h)) if (k.includes('token') || k.includes('buyer')) delete h[k];
      if (host === store || host === empty) return real('https://coffee.mock.shop/api', { ...init, headers: h, redirect: 'follow' });
      return json({ errors: [{ message: 'Not Found' }] }, 404);
    };
  },
  { store: STORE, empty: EMPTY, paused: PAUSED, bad: BAD_TOKEN }
);
const fake = (patch) => app.evaluate((_e, p) => Object.assign(globalThis.__soShopifyFake, p), patch);

await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));

const view = '.site-settings-view';
const group = `${view} .ssv-group[data-ssv-group="commerce"]:not([hidden])`;
const panel = `${group} .shopify-settings`;
const scroller = `${view} .ssv-scroll`;

/** Capture `state` per theme, the whole window. `check` must be visible at the moment of capture. */
async function shot(state, check, { themes = ['light', 'dark'], before } = {}) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await pause(300);
    if (before) await before();
    await win.mouse.move(2, 600);
    await pause(250);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}
const top = () => win.evaluate((s) => (document.querySelector(s).scrollTop = 0), scroller);
const blur = () => win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
const choose = async (g) => {
  await win.locator(`.ssg-row[data-group="${g}"]`).click();
  await win.locator(`${view} .ssv-group[data-ssv-group="${g}"]:not([hidden])`).waitFor();
  await blur();
  await pause(400);
};
const button = (name) => win.locator(panel).getByRole('button', { name, exact: true });
const radio = (name) => win.locator(panel).getByRole('radio', { name });
/** Wait until no test or save is under way in the panel. */
const settled = async () => {
  await win.waitForFunction((p) => !document.querySelector(`${p} [aria-busy="true"]`), panel, { timeout: 60000 });
  await pause(800);
};
/** Wait for every product image the panel shows to have loaded (or failed). */
const images = () =>
  win
    .waitForFunction((p) => [...document.querySelectorAll(`${p} img`)].every((i) => i.complete), panel, { timeout: 30000 })
    .then(() => pause(300));
const field = (label) => win.locator(panel).getByLabel(label);

// ---- A populated business site ----
// Site settings needs no preview, so only the editor is waited for: a busy machine can take minutes to start one.
const made = await win.evaluate((o) => window.builder.projects.create(o), {
  name: 'Harbour Lane Studio',
  parentDir: join(WORK, 'sites'),
  starter: 'business',
  sampleImages: false
});
if (!made.ok) throw new Error(`could not create the project: ${made.message ?? JSON.stringify(made)}`);
await win.waitForSelector('.editor');
await pause(1500);
await win.locator('[data-rail="site"]').first().click();
await win.locator(view).waitFor();
await choose('commerce');
await win.locator(panel).waitFor();

// ---- Not connected: the three ways in ----
await shot('start-demo', panel, { before: top });
await radio('My store').click();
await blur();
await shot('start-own', `${panel} input[placeholder="your-store.myshopify.com"]`, { before: top });
await radio('New store').click();
await blur();
await shot('start-new', panel, { themes: ['light'], before: top });

// ---- A demo store: testing, tested, connected ----
await radio('Demo store').click();
await fake({ hang: true });
await button('Test connection').click();
await win.locator(panel).getByText('Testing…').waitFor();
await blur();
await shot('demo-testing', `${panel} button .spinner`, { themes: ['light'], before: top });
await button('Stop').click();
await fake({ hang: false });
await settled();
await button('Test connection').click();
await settled();
await images();
await blur();
await shot('demo-tested', `${panel} .shopify-result`, { before: top });
await button('Connect').click();
await settled();
await win
  .locator(panel)
  .getByRole('button', { name: /Switch to my store/ })
  .waitFor({ timeout: 30000 });
await images();
await blur();
await shot('demo-connected', `${panel} .shopify-catalog`, { before: top });

// ---- Switching to a live store: each state a test can come to ----
await win
  .locator(panel)
  .getByRole('button', { name: /Switch to my store/ })
  .click();
await field('Store address').waitFor();
await blur();
await shot('switch-start', `${panel} input[placeholder="your-store.myshopify.com"]`, { themes: ['light'], before: top });

const tryStore = async (state, domain, token, { themes = ['light'], offline = false } = {}) => {
  await field('Store address').fill(domain);
  await field('Public access token').fill(token);
  await fake({ offline });
  await button('Test connection').click();
  await settled();
  await fake({ offline: false });
  await images();
  await blur();
  await shot(state, `${panel} .shopify-result`, { themes, before: top });
};
await tryStore('live-refused', STORE, BAD_TOKEN, { themes: ['light', 'dark'] });
await tryStore('live-offline', STORE, GOOD_TOKEN, { offline: true });
await tryStore('live-empty', EMPTY, GOOD_TOKEN);
await tryStore('live-paused', PAUSED, GOOD_TOKEN);
await tryStore('live-tested', STORE, GOOD_TOKEN, { themes: ['light', 'dark'] });

await win
  .locator(panel)
  .getByRole('button', { name: /Switch to this store|Save|Connect/ })
  .last()
  .click();
await settled();
await win
  .locator(panel)
  .getByRole('button', { name: /Replace token/ })
  .waitFor({ timeout: 30000 });
await images();
await blur();
await shot('live-connected', `${panel} .shopify-catalog`, { before: top });

// ---- Switching one live store for another ----
await button('Switch store').click();
await field('Store address').waitFor();
await blur();
await shot('switch-live', `${panel} input[placeholder="your-store.myshopify.com"]`, { themes: ['light'], before: top });
await button('Cancel').click();
await pause(400);

// ---- Replacing the token ----
await win
  .locator(panel)
  .getByRole('button', { name: /Replace token/ })
  .click();
await field('Public access token').waitFor();
await blur();
await shot('replace-token', `${panel} input.shopify-token`, { themes: ['light'], before: top });
await win.locator(panel).getByRole('button', { name: 'Cancel', exact: true }).click();
await pause(400);

// ---- The storefront note under Site settings > Deployment ----
await choose('deployment').catch(() => undefined);
if (
  await win
    .locator(`${view} .ssv-group[data-ssv-group="deployment"]:not([hidden])`)
    .isVisible()
    .catch(() => false)
)
  await shot('deployment-storefront', `${view} .ssv-group[data-ssv-group="deployment"]:not([hidden])`, { themes: ['light'], before: top });
await choose('commerce');

// ---- Disconnecting ----
await win.locator(panel).getByRole('button', { name: 'Disconnect', exact: true }).click();
await win.locator('.modal').waitFor();
await pause(500);
await shot('disconnect-confirm', '.modal', { themes: ['light', 'dark'] });
await win.locator('.modal').getByRole('button', { name: 'Disconnect', exact: true }).click();
await pause(1200);
await blur();
await shot('disconnected', panel, { themes: ['light'], before: top });

// ---- Undone: the store is back, saved but not tested since ----
await win.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+z`);
await pause(1500);
if (
  await win
    .locator(panel)
    .getByRole('button', { name: 'Disconnect', exact: true })
    .isVisible()
    .catch(() => false)
) {
  await blur();
  await shot('restored-untested', panel, { themes: ['light'], before: top });
}

await app.close();
rmSync(WORK, { recursive: true, force: true });
if (errors.length) console.log('page errors:', errors);

const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
const missing = written.filter((p) => !files.includes(p.split('/').pop()));
if (missing.length) throw new Error(`missing ${missing.length} captures: ${missing.join(', ')}`);
console.log(`DESIGN_CAPTURE ok: ${written.length} images in ${OUT}`);

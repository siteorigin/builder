/**
 * The Inspector's Shopify product field (#3220), in a real browser: with no store it says to connect one; it lists the
 * store's products through the app, with no picture and no request of its own; a late answer to earlier words is
 * stopped and dropped; a choice is saved as a binding, one of another store is asked for again, and Clear takes it away.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://shopify-binding.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
const STORE = { connectionId: 'demo', provider: 'shopify', mode: 'mock', shopDomain: 'candles.mock.shop', apiVersion: '2026-10' };

const ENTRY = `
import { createElement as h, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ScalarField } from ${renderer('panels/PropEditors')};
import { useStore } from ${renderer('store')};
const Host = () => {
  const snapshot = useStore((s) => s.snapshot);
  const [value, setValue] = useState(null);
  window.__value = value;
  window.__setValue = (v) => flushSync(() => setValue(v));
  return h(ScalarField, { schema: { type: 'shopify', label: 'Product', bindingKind: 'product', default: null }, value, onChange: setValue, state: snapshot.state });
};
window.__site = (shopify) => flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'opening-1', revision: 1, state: { site: { shopify }, tokens: { custom: [] }, pages: {}, components: {}, collections: {}, assets: { assets: {} } } } }));
window.__site(undefined);
createRoot(document.getElementById('root')).render(h(Host));
`;

/** The app's side: each listing waits in __asked until the test answers it. */
const BUILDER = `
window.__asked = []; window.__stopped = [];
const known = {
  'project.shopifyCatalogue': (req, opening, id) => new Promise((answer) => window.__asked.push({ req, opening, id, answer })),
  'project.stopShopifyCatalogue': (id) => { window.__stopped.push(id); return Promise.resolve(); }
};
const at = (path) => new Proxy(() => undefined, {
  get: (_t, k) => (typeof k === 'symbol' || k === 'then' ? undefined : at(path ? path + '.' + k : k)),
  apply: (_t, _this, args) => (known[path] ? known[path](...args) : path === 'on' ? () => {} : Promise.resolve(undefined))
});
window.builder = at('');
`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [{ name: 'shopify-binding', enforce: 'pre', resolveId: (id) => (id === '\0entry' ? id : null), load: (id) => (id === '\0entry' ? ENTRY : null) }],
    build: { write: false, minify: false, cssCodeSplit: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the Shopify field did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('the Inspector’s Shopify product field (#3220)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];
  const outside: string[] = [];

  beforeAll(async () => {
    const [script, launched] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
    browser = launched;
    page = await browser.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('request', (r) => !r.url().startsWith(SITE) && outside.push(r.url()));
    await page.addInitScript(BUILDER);
    await page.route(`${SITE}/**`, (route) => {
      if (new URL(route.request().url()).pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><meta charset="utf-8"><body><div id="root"></div><script src="/app.js"></script>' });
    });
    await page.goto(`${SITE}/`);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  const asked = (n: number) => page.waitForFunction(`window.__asked.length === ${n}`);
  const request = (i: number) => page.evaluate(`(({ req, opening, id }) => ({ req, opening, id }))(window.__asked[${i}])`) as Promise<{ req: { after: string | null }; opening: string; id: string }>;
  const answer = (i: number, r: unknown) => page.evaluate(`window.__asked[${i}].answer(${JSON.stringify(r)})`);
  const value = () => page.evaluate('window.__value');
  const item = (n: number, title: string) => ({ id: `gid://shopify/Product/${n}`, handle: title.toLowerCase().replaceAll(' ', '-'), title });

  it('asks for a store, lists its products, saves a choice and takes it away', async () => {
    const trigger = page.getByRole('button', { name: 'Product', exact: true });
    await page.getByText('Connect a Shopify store to the site first').waitFor();
    expect(await trigger.isDisabled()).toBe(true);

    await page.evaluate(`window.__site(${JSON.stringify(STORE)})`);
    await trigger.click();
    await asked(1);
    expect(await request(0)).toMatchObject({ req: { kind: 'product', search: '', after: null }, opening: 'opening-1' });
    await answer(0, { ok: true, connectionId: 'demo', items: [item(1, 'Soy Candle')], cursor: 'next' });
    await page.getByRole('button', { name: /^Soy Candle/ }).waitFor();

    // The next page is added under the first.
    await page.getByRole('button', { name: 'Show more' }).click();
    await asked(2);
    expect((await request(1)).req.after).toBe('next');

    // New words stop it, and its late answer is dropped.
    await page.getByRole('searchbox', { name: 'Search products' }).fill('lamp');
    await asked(3);
    expect(await page.evaluate('window.__stopped')).toContain((await request(1)).id);
    await answer(2, { ok: true, connectionId: 'demo', items: [item(3, 'Night Lamp')], cursor: null });
    await page.getByRole('button', { name: /^Night Lamp/ }).waitFor();
    await answer(1, { ok: true, connectionId: 'demo', items: [item(2, 'Late Candle')], cursor: null });
    expect(await page.getByRole('button', { name: /Candle/ }).count()).toBe(0);
    expect(await page.locator('#root img').count()).toBe(0);

    await page.getByRole('button', { name: /^Night Lamp/ }).click();
    expect(await value()).toEqual({ kind: 'product', connectionId: 'demo', id: 'gid://shopify/Product/3', handle: 'night-lamp' });
    expect(await trigger.textContent()).toBe('Night Lampcandles.mock.shop');
    expect(await page.getByRole('searchbox').count()).toBe(0);

    // One of another store stays, shown as one to choose again.
    await page.evaluate(`window.__setValue(${JSON.stringify({ kind: 'product', connectionId: 'old', id: 'gid://shopify/Product/9', handle: 'old-lamp' })})`);
    await page.getByText('This product is from another store. Choose it again from candles.mock.shop.').waitFor();
    expect(await trigger.textContent()).toBe('old-lamp');
    expect(await trigger.getAttribute('aria-invalid')).toBe('true');

    // A failure can be tried again, and Escape closes the list back onto the field.
    await trigger.click();
    await asked(4);
    await answer(3, { ok: false, message: 'The store is busy. Wait a moment and try again.' });
    await page.getByRole('alert').getByText('The store is busy').waitFor();
    await page.getByRole('button', { name: 'Try again' }).click();
    await asked(5);
    await page.getByRole('searchbox').press('Escape');
    expect(await page.getByRole('searchbox').count()).toBe(0);
    expect(await page.evaluate('window.__stopped')).toContain((await request(4)).id);

    await page.getByRole('button', { name: 'Clear Product' }).click();
    expect(await value()).toBeNull();
    expect(await trigger.textContent()).toBe('Choose a product');
    expect(errors).toEqual([]);
    expect(outside).toEqual([]);
  });
});

/**
 * The Inspector's Shopify product field (#3220), in a real browser: with no store it says where to connect one, with a
 * way there where the editor can open it (#4225), and a Product grid offers only the source its From reads; it lists the
 * store's products through the app, with no picture and no request of its own; a late answer to earlier words is
 * stopped and dropped; a choice is saved as a binding, one of another store is asked for again, and Clear takes it away.
 * Only what the store gave for the words shown is chosen from, the keyboard keeps its place as pages arrive, and, through
 * the whole Inspector and a real project's history, a choice and a Clear are each undone alone.
 */
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { chromium, type Browser, type Locator, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditBatch } from '@shared/ops';
import type { InstanceNode, ListItem, ProjectState } from '@shared/types';
import { P } from '@catalogue/dsl';
import { listThemes } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { appCss, controlHeights } from './control-heights';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => tmpdir(), getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: {},
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {},
  utilityProcess: { fork: () => ({ on: () => undefined, once: () => undefined, postMessage: () => undefined, kill: () => true }) }
}));
const { createStarterState } = await import('@catalogue/starters');
const { installComponent, makeInstance } = await import('@engine/install');
const { ProjectSession } = await import('../../src/main/project/session');

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://shopify-binding.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
const STORE = { connectionId: 'demo', provider: 'shopify', mode: 'mock', shopDomain: 'candles.mock.shop', apiVersion: '2026-10' };

const ENTRY = `
import { createElement as h, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ScalarField } from ${renderer('panels/PropEditors')};
import { Inspector } from ${renderer('panels/Inspector')};
import { useStore } from ${renderer('store')};
import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};
// As the editor does before it first renders.
window.__packs = (list) => registerPacks(list);
const Host = () => {
  const snapshot = useStore((s) => s.snapshot);
  const [value, setValue] = useState(null);
  window.__value = value;
  window.__setValue = (v) => flushSync(() => setValue(v));
  return h(ScalarField, { schema: { type: 'shopify', label: 'Product', bindingKind: 'product', default: null }, value, onChange: setValue, state: snapshot.state });
};
window.__site = (shopify, opening = 'opening-1') => flushSync(() => useStore.setState({ snapshot: { workspaceKey: opening, revision: 1, state: { manifest: {}, site: { shopify }, tokens: { custom: [] }, pages: {}, components: {}, collections: {}, assets: { assets: {} } } } }));
window.__site(undefined);
// Where the editor was sent, and who it is for: a read-only project, a live session's guest.
window.__where = () => ({ leftTab: useStore.getState().leftTab, group: useStore.getState().siteSettingsGroup });
// A guest sees the host's project under a remote opening, as joining puts it.
window.__access = (readOnly, remote) => flushSync(() => useStore.setState((s) => ({ snapshot: { ...s.snapshot, readOnly, workspaceKey: remote ? 'remote:' + remote.joinId : 'opening-1' }, remote: remote ?? { phase: 'idle', ended: null } })));
window.__editing = (editingMode) => flushSync(() => useStore.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, manifest: { editingMode } } } })));
const root = createRoot(document.getElementById('root'));
root.render(h(Host));
// The whole Inspector, over a project of the test's own.
window.__project = (state, revision, selection) => flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'opening-1', revision, state }, ...(selection ? { pageId: state.site.homePageId, selection, leftTab: null, mode: 'edit' } : {}) }));
window.__inspect = () => flushSync(() => root.render(h('div', { id: 'dock-panel-inspect' }, h(Inspector))));
// One node of a component's design selected in Component Studio.
window.__studio = (state, definitionId, nodeId) => flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'opening-1', revision: 1, state }, pageId: state.site.homePageId, definitionMode: { definitionId, returnPageId: state.site.homePageId }, selection: { owner: { kind: 'component', id: definitionId }, instancePath: [], nodeId }, leftTab: null, mode: 'edit' }));
`;

/** The app's side: each listing waits in __asked until the test answers it. */
const BUILDER = `
window.__asked = []; window.__stopped = [];
const known = {
  'project.shopifyCatalogue': (req, opening, id) => new Promise((answer) => window.__asked.push({ req, opening, id, answer })),
  'project.apply': async (batch, opts) => {
    const { result, state, revision } = await window.__apply(batch, opts);
    window.__project(state, revision);
    return result;
  },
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
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'shopify-binding',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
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
      if (new URL(route.request().url()).pathname === '/app.js')
        return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><meta charset="utf-8"><body><div id="root"></div><script src="/app.js"></script>'
      });
    });
  }, 180_000);
  beforeEach(async () => {
    errors.length = outside.length = 0;
    await page.goto(`${SITE}/`);
  });
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  const asked = (n: number) => page.waitForFunction(`window.__asked.length === ${n}`);
  const request = (i: number) =>
    page.evaluate(`(({ req, opening, id }) => ({ req, opening, id }))(window.__asked[${i}])`) as Promise<{
      req: { after: string | null };
      opening: string;
      id: string;
    }>;
  const answer = (i: number, r: unknown) => page.evaluate(`window.__asked[${i}].answer(${JSON.stringify(r)})`);
  const value = () => page.evaluate('window.__value');
  /** Long enough for an answer already given to have been taken in, and drawn. */
  const settled = () => page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done))))');
  const focusOn = async (what: Locator) =>
    vi.waitFor(async () =>
      expect(
        await what.evaluate((el) => el === (el as unknown as { ownerDocument: { activeElement: unknown } }).ownerDocument.activeElement)
      ).toBe(true)
    );
  const rows = () => page.locator('.shopify-catalog-item').allTextContents();
  const open = async () => {
    await page.evaluate(`window.__site(${JSON.stringify(STORE)})`);
    await page.getByRole('button', { name: /^Product: / }).click();
    await asked(1);
  };
  const item = (n: number, title: string) => ({
    id: `gid://shopify/Product/${n}`,
    handle: title.toLowerCase().replaceAll(' ', '-'),
    title
  });

  it('asks for a store, lists its products, saves a choice and takes it away', async () => {
    // Named by the field and what it shows, as the page picker is (#6870).
    const trigger = page.getByRole('button', { name: /^Product: / });
    expect(await trigger.getAttribute('aria-label')).toBe('Product: Choose a product');
    await page.getByText('Connect a Shopify store to the site in Site settings > Shopify store').waitFor();
    expect(await trigger.getAttribute('aria-disabled')).toBe('true');

    // Connected: the way to connect one goes, and the picker works.
    await page.evaluate(`window.__site(${JSON.stringify(STORE)})`);
    expect(await page.getByText('Connect a Shopify store').count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Open Shopify store settings' }).count()).toBe(0);
    expect(await trigger.getAttribute('aria-disabled')).toBeNull();
    await trigger.click();
    await asked(1);
    expect(await request(0)).toMatchObject({ req: { kind: 'product', search: '', after: null }, opening: 'opening-1' });
    await answer(0, { ok: true, connectionId: 'demo', items: [item(1, 'Soy Candle')], cursor: 'next' });
    await page.getByRole('button', { name: /^Soy Candle/ }).waitFor();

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
    await settled();
    expect(await page.getByRole('button', { name: /Candle/ }).count()).toBe(0);
    expect(await page.locator('#root img').count()).toBe(0);

    await page.getByRole('button', { name: /^Night Lamp/ }).click();
    expect(await value()).toEqual({ kind: 'product', connectionId: 'demo', id: 'gid://shopify/Product/3', handle: 'night-lamp' });
    // The product's name, and its handle under it to tell it from another of the same name (#6870).
    expect(await trigger.textContent()).toBe('Night Lamp, night-lamp');
    expect(await trigger.getAttribute('aria-label')).toBe('Product: Night Lamp, night-lamp');
    expect(await page.getByRole('searchbox').count()).toBe(0);
    await focusOn(trigger);
    // The picker grows to show the handle on a second line; Clear keeps a button's height beside it.
    await page.addStyleTag({ content: appCss('panels/ShopifyBindingField.css') });
    const [picker, clear] = await controlHeights(page.locator('.shopify-binding-row'));
    expect(picker).toBeGreaterThan(30);
    expect(clear).toBe(30);

    // One of another store stays, shown as one to choose again.
    await page.evaluate(
      `window.__setValue(${JSON.stringify({ kind: 'product', connectionId: 'old', id: 'gid://shopify/Product/9', handle: 'old-lamp' })})`
    );
    await page.getByText('This product is from another store. Choose it again from candles.mock.shop.').waitFor();
    expect(await trigger.textContent()).toBe('old-lamp');
    expect(await trigger.getAttribute('aria-invalid')).toBe('true');
    expect(await controlHeights(page.locator('.shopify-binding-row'))).toEqual([30, 30]);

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
    await focusOn(trigger);

    await page.getByRole('button', { name: 'Clear Product' }).click();
    expect(await value()).toBeNull();
    expect(await trigger.textContent()).toBe('Choose a product');
    await focusOn(trigger);
    expect(errors).toEqual([]);
    expect(outside).toEqual([]);
  });

  it('says where a store is connected, and goes there, while the site has none (#4225)', async () => {
    const trigger = page.getByRole('button', { name: /^Product: / });
    const words = 'Connect a Shopify store to the site in Site settings > Shopify store, then choose a product.';
    await page.getByText(words).waitFor();
    // The picker is off but keeps its place in the keyboard's order (Open in inspector lands on it, not on a Clear beside
    // it), and a press opens nothing.
    expect(await trigger.getAttribute('aria-disabled')).toBe('true');
    await trigger.focus();
    await focusOn(trigger);
    await trigger.click({ force: true });
    await settled();
    expect(await page.evaluate('window.__asked.length')).toBe(0);
    expect(await trigger.getAttribute('aria-expanded')).toBe('false');
    // The words describe the picker; the way there is a control of its own.
    const described = await page.evaluate(
      `(document.querySelector('.shopify-binding-btn').getAttribute('aria-describedby') || '').split(' ').map((id) => document.getElementById(id)?.textContent)`
    );
    expect(described).toContain(words);
    const go = page.getByRole('button', { name: 'Open Shopify store settings' });
    await go.click();
    expect(await page.evaluate('window.__where()')).toEqual({ leftTab: 'site', group: 'commerce' });
    // A read-only project, or a live session's guest (the store is the host's), is told where and nothing more; Content
    // mode, why Site settings is shut, as Site settings itself says.
    await page.evaluate('window.__access(true)');
    await page.getByText(words).waitFor();
    expect(await go.count()).toBe(0);
    await page.evaluate(`window.__access(false); window.__editing('content')`);
    await page.getByText(`${words} The site’s settings are part of how it is set up.`).waitFor();
    expect(await go.count()).toBe(0);
    await page.evaluate(`window.__editing('design')`);
    await page.evaluate(`window.__access(false, { phase: 'admitted', joinId: 'join-1', role: 'collaborator' })`);
    await page.getByText('Ask the host to connect a Shopify store to the site and choose a product.').waitFor();
    expect(await go.count()).toBe(0);
    await page.evaluate('window.__access(false)');
    await go.waitFor();
    // The press with no store left nothing waiting to open once one is connected.
    await page.evaluate(`window.__site(${JSON.stringify(STORE)})`);
    await settled();
    expect(await page.evaluate('window.__asked.length')).toBe(0);
    expect(await trigger.getAttribute('aria-expanded')).toBe('false');
    expect(errors).toEqual([]);
  });

  it('shows a Product grid’s Collection or its Products as From reads, and adds no product while there is no store (#4225)', async () => {
    const s = createStarterState('blank', 'Riverside Studio', false);
    const def = s.components[installComponent(s, 'shop.product-grid')];
    const grid = makeInstance(def, { source: 'manual', products: [{ id: 'row-1', product: null }] });
    const home = s.pages[s.site.homePageId];
    home.nodes[grid.id] = grid;
    home.rootIds.push(grid.id);
    const selection = { owner: { kind: 'page', id: home.id }, instancePath: [], nodeId: grid.id };
    let revision = 0;
    const show = () =>
      page.evaluate(([state, rev, sel]) => (globalThis as unknown as { __project: (...a: unknown[]) => void }).__project(state, rev, sel), [
        s,
        ++revision,
        selection
      ] as const);
    await page.evaluate((list) => (globalThis as unknown as { __packs: (l: unknown) => void }).__packs(list), listThemes() as unknown);
    await show();
    await page.evaluate('window.__inspect()');
    const field = (prop: string) => page.locator(`#dock-panel-inspect [data-field="${prop}"]`);
    const add = page.getByRole('button', { name: /^Add product/ });
    const row = (grid.props.products as ListItem[])[0].id;
    // Products chosen here, with no store: the list and its row, still removable, and in place of Add, where to connect.
    await field('products').waitFor();
    expect(await field('collection').count()).toBe(0);
    await field('products')
      .getByText('Connect a Shopify store to the site in Site settings > Shopify store, then add a product.')
      .waitFor();
    expect(await field('products').getByRole('button', { name: 'Open Shopify store settings' }).count()).toBe(1);
    expect(await add.count()).toBe(0);
    const remove = field('products').getByRole('button', { name: /^Remove / });
    expect(await remove.count()).toBe(1);
    expect(await remove.getAttribute('aria-disabled')).toBeNull();
    expect(await page.locator(`#list-head-${row}`).count()).toBe(1);
    // A collection: its own field, not the list, whose row is kept for a switch back.
    grid.props.source = 'collection';
    await show();
    await field('collection').waitFor();
    expect(await field('products').count()).toBe(0);
    await page.getByText('Connect a Shopify store to the site in Site settings > Shopify store, then choose a collection.').waitFor();
    // Chosen products again, with a store: a product can be added.
    grid.props.source = 'manual';
    s.site.shopify = STORE as ProjectState['site']['shopify'];
    await show();
    await add.waitFor();
    expect(await add.getAttribute('aria-disabled')).toBeNull();
    expect(await page.locator(`#list-head-${row}`).count()).toBe(1);
    expect(await field('collection').count()).toBe(0);
    expect(errors).toEqual([]);
  });

  it('still adds a row with no store where the row has more to fill than a Shopify choice (#4225)', async () => {
    const s = createStarterState('blank', 'Riverside Studio', false);
    const made = applyOperations(s, [
      {
        type: 'component.createCode',
        name: 'Shelf',
        source: '<script>let { picks, notes } = $props();</script><p>{picks.length}{notes.length}</p>',
        properties: {
          picks: { type: 'list', label: 'Picks', itemLabel: 'Pick', fields: { pick: P.shopify('Choice', 'product') }, default: [] },
          notes: {
            type: 'list',
            label: 'Notes',
            itemLabel: 'Note',
            fields: { pick: P.shopify('Choice', 'product'), words: P.text('Words', '') },
            default: []
          }
        } as never
      }
    ]);
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    const placed = applyOperations(made.state, [
      { type: 'node.insert', owner, parentId: null, definitionId: made.results[0].definitionId as string }
    ]).state;
    const nodeId = placed.pages[owner.id].rootIds.at(-1)!;
    await page.evaluate((list) => (globalThis as unknown as { __packs: (l: unknown) => void }).__packs(list), listThemes() as unknown);
    await page.evaluate(([state, sel]) => (globalThis as unknown as { __project: (...a: unknown[]) => void }).__project(state, 1, sel), [
      placed,
      { owner, instancePath: [], nodeId }
    ] as const);
    await page.evaluate('window.__inspect()');
    // A list of Shopify choices alone offers where to connect a store; one with words to write too still adds a row.
    await page.getByRole('button', { name: /^Add note/ }).waitFor();
    expect(await page.getByRole('button', { name: /^Add pick/ }).count()).toBe(0);
    await page.getByText('Connect a Shopify store to the site in Site settings > Shopify store, then add a pick.').waitFor();
    expect(errors).toEqual([]);
  });

  it('never chooses from what it found for other words, or in another opening', async () => {
    await open();
    await answer(0, { ok: true, connectionId: 'demo', items: [item(1, 'Soy Candle')], cursor: 'next' });
    const candle = page.getByRole('button', { name: /^Soy Candle/ });
    await candle.waitFor();
    await page.getByRole('searchbox').fill('lamp');
    // At once, while the typing still rests, and while the store is asked.
    for (const when of [1, 2]) {
      await asked(when);
      expect(await candle.isDisabled()).toBe(true);
      await candle.evaluate((b) => (b as unknown as { click(): void }).click());
      await page.getByRole('searchbox').press('Tab');
      await page.keyboard.press('Enter');
      expect(await value()).toBeNull();
      expect(await page.getByRole('searchbox').count()).toBe(1);
      expect(await page.getByRole('button', { name: 'Show more' }).count()).toBe(0);
      await page.getByRole('searchbox').focus();
      if (when === 1) await asked(2);
    }
    await answer(1, { ok: true, connectionId: 'demo', items: [item(3, 'Night Lamp')], cursor: null });
    await page.getByRole('button', { name: /^Night Lamp/ }).waitFor();
    // The same store in another opening of a project: its list starts over.
    await page.evaluate(`window.__site(${JSON.stringify(STORE)}, 'opening-2')`);
    expect(await page.getByRole('button', { name: /^Night Lamp/ }).count()).toBe(0);
    await asked(3);
    expect(await request(2)).toMatchObject({ req: { search: '', after: null }, opening: 'opening-2' });
    expect(errors).toEqual([]);
  });

  it('adds a page under the last, says how many there are, and keeps the keyboard’s place', async () => {
    await open();
    const more = page.getByRole('button', { name: 'Show more' });
    const status = page.getByRole('status');
    await answer(0, { ok: true, connectionId: 'demo', items: [item(1, 'Soy Candle')], cursor: 'two' });
    await status.getByText('1 product so far from candles.mock.shop', { exact: true }).waitFor();

    await more.press('Enter');
    await asked(2);
    // It stays, with focus, and asks no second time.
    await focusOn(more);
    expect(await more.getAttribute('aria-disabled')).toBe('true');
    await more.press('Enter');
    await settled();
    expect(await page.evaluate('window.__asked.length')).toBe(2);
    await answer(1, { ok: true, connectionId: 'demo', items: [item(1, 'Soy Candle'), item(2, 'Beeswax Candle')], cursor: 'three' });
    await status.getByText('2 products so far from candles.mock.shop', { exact: true }).waitFor();
    // A handle only where another listed has the same name (#6870); each has its own in its tooltip.
    expect(await rows()).toEqual(['Soy Candle', 'Beeswax Candle']);
    // The keyboard carries on from what was added: the first new row, whether or not more follows (#6870).
    await focusOn(page.getByRole('button', { name: /^Beeswax Candle/ }));

    // A page that fails keeps the rows, and Try again keeps its place.
    await more.press('Enter');
    await asked(3);
    await answer(2, { ok: false, message: 'The store is busy. Wait a moment and try again.' });
    const again = page.getByRole('button', { name: 'Try again' });
    await page.getByRole('alert').waitFor();
    await focusOn(again);
    await again.press('Enter');
    await asked(4);
    expect((await request(3)).req.after).toBe('three');
    await focusOn(again);
    // With the last page there is nothing more to ask for: focus goes to its first row.
    await answer(3, { ok: true, connectionId: 'demo', items: [item(3, 'Night Lamp')], cursor: null });
    await status.getByText('3 products from candles.mock.shop', { exact: true }).waitFor();
    await focusOn(page.getByRole('button', { name: /^Night Lamp/ }));
    expect(await page.getByRole('alert').count()).toBe(0);
    expect(errors).toEqual([]);
  });

  it('says, in the Product template, that Product details left empty shows each page’s own product (#3533)', async () => {
    const s = createStarterState('business', 'Harbour Lane', false);
    s.site.shopify = STORE as ProjectState['site']['shopify'];
    const own = applyOperations(s, [{ type: 'storefront.customize', kind: 'product' }]);
    const definitionId = own.results[0].definitionId as string;
    const details = Object.values(own.state.components[definitionId].tree!.nodes).find((n): n is InstanceNode => n.kind === 'instance')!;
    const studio = (state: ProjectState) =>
      page.evaluate(([st, id, node]) => (globalThis as unknown as { __studio: (...a: unknown[]) => void }).__studio(st, id, node), [
        state,
        definitionId,
        details.id
      ] as const);
    await page.evaluate((list) => (globalThis as unknown as { __packs: (l: unknown) => void }).__packs(list), listThemes() as unknown);
    await studio(own.state);
    await page.evaluate('window.__inspect()');
    await page.getByText('Shows the product of the page: each product’s page shows its own.').waitFor();
    expect(await page.getByText('Each placement chooses its own product in the Inspector.').count()).toBe(0);
    // One chosen in the template shows on every product's page instead.
    const fixed = structuredClone(own.state);
    (fixed.components[definitionId].tree!.nodes[details.id] as InstanceNode).props.product = {
      kind: 'product',
      connectionId: 'demo',
      id: 'gid://shopify/Product/9',
      handle: 'old-lamp'
    };
    await studio(fixed);
    await page.getByText('Shows old-lamp on every product’s page, in place of the page’s own product.').waitFor();
    // One of another store shows on none.
    (fixed.components[definitionId].tree!.nodes[details.id] as InstanceNode).props.product = {
      kind: 'product',
      connectionId: 'old',
      id: 'gid://shopify/Product/9',
      handle: 'old-lamp'
    };
    await studio(fixed);
    await page.getByText('This product is from another store, so no product’s page shows it.').waitFor();
    // The same design, no longer the site's template, is placed like any other.
    const plain = structuredClone(own.state);
    delete plain.site.storefront;
    await studio(plain);
    await page.getByText('Each placement chooses its own product in the Inspector.').waitFor();
    expect(errors).toEqual([]);
  });

  it('is undone a step at a time: a choice, then its Clear, of a property, an object’s field and a list’s', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-shopify-undo-')));
    const s = createStarterState('blank', 'Riverside Studio', false);
    s.site.shopify = STORE as ProjectState['site']['shopify'];
    const properties = {
      product: P.shopify('Product', 'product'),
      promo: { type: 'object', label: 'Promo', fields: { offer: P.shopify('Offer', 'product') }, default: {} },
      picks: { type: 'list', label: 'Picks', itemLabel: 'Pick', fields: { pick: P.shopify('Choice', 'product') }, default: [] }
    };
    const made = applyOperations(s, [
      {
        type: 'component.createCode',
        name: 'Shelf',
        source: '<script>let { product, promo, picks } = $props();</script><p>{product?.handle}{promo.offer?.handle}{picks.length}</p>',
        properties: properties as never
      }
    ]);
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    const placed = applyOperations(made.state, [
      { type: 'node.insert', owner, parentId: null, definitionId: made.results[0].definitionId as string }
    ]).state;
    const nodeId = placed.pages[owner.id].rootIds.at(-1)!;
    const ready = applyOperations(placed, [{ type: 'instance.setProp', owner, nodeId, prop: 'picks', value: [{}] }]).state;
    const session = await ProjectSession.create(dir, ready);
    try {
      const props = () =>
        (session.state.pages[owner.id].nodes[nodeId] as InstanceNode).props as {
          product?: unknown;
          promo?: { offer?: unknown };
          picks: ListItem[];
        };
      const show = (selection?: unknown) =>
        page.evaluate(
          ([state, revision, sel]) => (globalThis as unknown as { __project: (...a: unknown[]) => void }).__project(state, revision, sel),
          [session.state, session.revision, selection ?? null] as const
        );
      await page.exposeFunction('__apply', async (batch: EditBatch, opts: { label?: string; coalesceKey?: string }) => {
        const result = await session.apply(batch, { label: opts.label ?? 'Edit', coalesceKey: opts.coalesceKey, source: 'user' });
        return { result, state: session.state, revision: session.revision };
      });
      await page.evaluate((list) => (globalThis as unknown as { __packs: (l: unknown) => void }).__packs(list), listThemes() as unknown);
      await show({ owner, instancePath: [], nodeId });
      await page.evaluate('window.__inspect()');
      const binding = (n: number, title: string) => ({
        kind: 'product',
        connectionId: 'demo',
        id: item(n, title).id,
        handle: item(n, title).handle
      });
      const fields: Array<[string, () => unknown]> = [
        ['Product', () => props().product ?? null],
        ['Offer', () => props().promo?.offer ?? null],
        ['Choice', () => props().picks[0].pick ?? null]
      ];
      let n = 0;
      for (const [label, saved] of fields) {
        if (label === 'Choice') await page.locator(`#list-head-${props().picks[0].id}`).click();
        const field = page.getByRole('button', { name: new RegExp(`^${label}: `) });
        await field.click();
        await asked(++n);
        await answer(n - 1, { ok: true, connectionId: 'demo', items: [item(1, 'Soy Candle')], cursor: null });
        await page.getByRole('button', { name: /^Soy Candle/ }).click();
        await vi.waitFor(() => expect(saved(), label).toEqual(binding(1, 'Soy Candle')));
        await page.getByRole('button', { name: `Clear ${label}` }).click();
        await vi.waitFor(() => expect(saved(), label).toBeNull());
        expect((await session.undo()).ok).toBe(true);
        expect(saved(), label).toEqual(binding(1, 'Soy Candle'));
        expect((await session.undo()).ok).toBe(true);
        expect(saved(), label).toBeNull();
        await show();
      }
      expect(errors).toEqual([]);
    } finally {
      await session.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

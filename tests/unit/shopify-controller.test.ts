/**
 * Site settings > Shopify through the main process (#3218), with a real project and a fake Storefront API: a store is
 * saved only once a test of it passes, under the connection ID its store keeps (a new store, a new ID); a failed test
 * changes nothing; a saved connection's test never sends a private token kept for another store; Disconnect acts only
 * on the store it was shown, and never leaves an endpoint the developer changed importing what the site stops making;
 * and a demo store's website is not delivered unless a demo of it was allowed, checked again on the very snapshot that
 * would be delivered, so a switch to a demo store landing meanwhile stops it.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ShopifyConnection } from '@shared/shopify/connection';
import { hang, json, shopifyFetch } from './shopify-fake';
import productsPage1 from './fixtures/shopify/list-products.page-1.json';
import listCollections from './fixtures/shopify/list-collections.json';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '', pick: null as null | (() => Promise<string>), catalogue: [] as string[] }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {
    showOpenDialog: async () => (env.pick ? { canceled: false, filePaths: [await env.pick()] } : { canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true })
  },
  utilityProcess: { fork: () => undefined }
}));
// The website build, without SvelteKit: each page module written as the HTML file a static host serves at its address
// (as export-later-edits.test.ts builds).
vi.mock('../../src/main/runtime/manager', async (original) => ({
  ...(await original<typeof import('../../src/main/runtime/manager')>()),
  dependenciesReady: async () => true,
  buildProject: async (dir: string) => {
    const { cpSync, mkdirSync, readdirSync: list, readFileSync: read, writeFileSync: write } = await import('node:fs');
    const { dirname, relative } = await import('node:path');
    const routes = join(dir, 'src/routes');
    const files = existsSync(routes)
      ? list(routes, { recursive: true, withFileTypes: true })
          .filter((e) => e.isFile())
          .map((e) => relative(routes, join(e.parentPath, e.name)).split('\\').join('/'))
      : [];
    const out = join(dir, 'build');
    if (existsSync(join(dir, 'static'))) cpSync(join(dir, 'static'), out, { recursive: true });
    // A route with a parameter makes the pages its entries name, as SvelteKit prerenders them: the store's product and
    // collection pages, from `env.catalogue` (#3605).
    for (const f of files.filter((f) => f.endsWith('+page.svelte') && !f.includes('['))) {
      const html = dirname(f).endsWith('.html') ? join(out, dirname(f)) : join(out, dirname(f), 'index.html');
      mkdirSync(dirname(html), { recursive: true });
      write(html, read(join(routes, f), 'utf8'));
    }
    for (const at of env.catalogue) {
      mkdirSync(join(out, at), { recursive: true });
      write(join(out, at, 'index.html'), `<!doctype html><title>${at}</title>`);
    }
    return { ok: true, logs: [], exited: false };
  }
}));
vi.mock('../../src/main/runtime/stage', async (original) => {
  const stage = await original<typeof import('../../src/main/runtime/stage')>();
  class KeptTools extends stage.KeptTools {
    override take() {
      return Promise.resolve({ keep: async () => undefined });
    }
  }
  return { ...stage, KeptTools };
});

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { installShopifyEndpoints } = await import('../../src/main/project/shopify-endpoints');
const { readLocalEnvValue } = await import('../../src/main/project/endpoint-env');
const { updateSettings } = await import('../../src/main/settings');
const { SHOPIFY_DOMAIN_ENV, SHOPIFY_PRIVATE_TOKEN_ENV, shopifyEndpointFile, SHOPIFY_ENDPOINTS } = await import('@shared/shopify-setup');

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
const OTHER_TOKEN = 'shpss_SENTINEL_TOKEN_OF_ANOTHER_STORE';
const IDENTITY = { data: { shop: { name: 'Harbour Lane' }, localization: { country: { currency: { isoCode: 'NZD' } } } } };

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-shopify-ctl-${name}-`)));
  dirs.push(d);
  return d;
};

beforeEach(() => {
  env.userData = temp('userdata');
  env.pick = null;
  env.catalogue = [];
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

type C = InstanceType<typeof Controller>;
/** The project's session: what Site settings > Shopify's own saves go through, for a test to change the store directly. */
const session = (c: C) => (c as unknown as { session: InstanceType<typeof ProjectSession> }).session;
const connect = (c: C, connection: ShopifyConnection) =>
  session(c).apply(
    { operations: [{ type: 'shopify.connect', connection } as unknown as EditOperation] },
    { label: 'Connect', source: 'user' }
  );

async function openProject(): Promise<{ c: C; dir: string; key: string }> {
  const dir = temp('project');
  await (await ProjectSession.create(dir, createStarterState('business', 'Harbour Lane', false))).close();
  const c = new Controller(() => null);
  c.send = () => undefined;
  partOf(c, 'lifecycle').startRuntime = async () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  return { c, dir, key: c.snapshot()!.workspaceKey };
}

/** A store that answers its catalogue and its name, as the editor's test reads it. */
function store(over: Record<string, unknown> = {}) {
  const f = shopifyFetch({ ListProducts: productsPage1, ListCollections: listCollections, ShopIdentity: IDENTITY, ...over });
  vi.stubGlobal('fetch', f.fetch);
  return f;
}

describe('saving a store', () => {
  it('saves only a store whose test passes, under the ID its store keeps, and a new one for another store', async () => {
    const { c, dir, key } = await openProject();
    store();
    const first = await c.shopifySave(
      { draft: { mode: 'live', shopDomain: 'harbour-lane.myshopify.com', publicToken: LIVE.publicToken } },
      key
    );
    expect(first, JSON.stringify(first)).toMatchObject({ ok: true, check: { state: 'connected-live' } });
    const saved = c.snapshot()!.state.site.shopify!;
    expect(saved).toMatchObject({ mode: 'live', shopDomain: 'harbour-lane.myshopify.com', publicToken: LIVE.publicToken });
    // The same store, no token pasted: the ID and the token it has are kept.
    expect(await c.shopifySave({ draft: { mode: 'live', shopDomain: 'harbour-lane.myshopify.com', publicToken: '' } }, key)).toMatchObject({
      ok: true
    });
    expect(c.snapshot()!.state.site.shopify).toEqual(saved);
    // Another store: a new ID, and nothing of the store before.
    expect(await c.shopifySave({ draft: { mode: 'live', shopDomain: 'riverside.myshopify.com' } }, key)).toMatchObject({ ok: true });
    const other = c.snapshot()!.state.site.shopify!;
    expect(other.connectionId).not.toBe(saved.connectionId);
    expect(other.publicToken).toBeUndefined();

    // A test that fails changes nothing: not the project, not its .env.
    const revision = c.snapshot()!.revision;
    store({ ListProducts: json({ errors: [{ message: 'Unauthorized' }] }, 401), ListCollections: json({}, 401) });
    const refused = await c.shopifySave(
      { draft: { mode: 'live', shopDomain: 'harbour-lane.myshopify.com', publicToken: 'ffffffffffffffffffffffffffffffff' } },
      key
    );
    expect(refused).toMatchObject({ ok: false, check: { state: 'invalid-credentials' } });
    expect(c.snapshot()!.revision).toBe(revision);
    expect(c.snapshot()!.state.site.shopify).toEqual(other);
    expect(existsSync(join(dir, '.env'))).toBe(false);
    // Asked from an opening that is no longer the project's: refused before anything is asked.
    expect(await c.shopifySave({ draft: { mode: 'mock', shopDomain: 'candles.mock.shop' } }, 'another-opening')).toEqual({
      ok: false,
      message: 'No project is open.'
    });
  });

  it('never sends a private token kept for another store with a saved store’s test', async () => {
    const { c, dir, key } = await openProject();
    await connect(c, LIVE);
    // The endpoints set up for another store, its token beside its address: a switch undone, say.
    await installShopifyEndpoints(dir, { domain: 'riverside.myshopify.com', privateToken: OTHER_TOKEN }, async (w) => (await w(), true));
    expect(await readLocalEnvValue(dir, SHOPIFY_PRIVATE_TOKEN_ENV)).toBe(OTHER_TOKEN);
    const f = store();
    expect(await c.shopifyTest({}, key)).toMatchObject({ ok: true });
    expect(f.sent.length).toBeGreaterThan(0);
    for (const s of f.sent) expect(JSON.stringify(s.headers)).not.toContain(OTHER_TOKEN);
    // Set up for this store, with its own token: the test signs in with it.
    const OWN_TOKEN = 'shpss_SENTINEL_TOKEN_OF_THIS_STORE';
    await installShopifyEndpoints(dir, { domain: LIVE.shopDomain, privateToken: OWN_TOKEN }, async (w) => (await w(), true));
    const g = store();
    expect(await c.shopifyTest({}, key)).toMatchObject({ ok: true });
    expect(g.sent.some((s) => s.headers['Shopify-Storefront-Private-Token'] === OWN_TOKEN)).toBe(true);
  });
});

describe('disconnecting', () => {
  it('acts only on the store it was shown, and not over an endpoint the developer changed', async () => {
    const { c, dir, key } = await openProject();
    await connect(c, LIVE);
    expect(await c.shopifyDisconnect({ connectionId: 'shop-other' }, key)).toMatchObject({
      ok: false,
      message: expect.stringContaining('changed since this was shown')
    });
    await installShopifyEndpoints(dir, { domain: LIVE.shopDomain }, async (w) => (await w(), true));
    const cart = join(dir, shopifyEndpointFile(SHOPIFY_ENDPOINTS[2].route));
    writeFileSync(cart, `${readFileSync(cart, 'utf8')}// mine\n`);
    const revision = c.snapshot()!.revision;
    expect(await c.shopifyDisconnect({ connectionId: LIVE.connectionId, endpoints: true }, key)).toMatchObject({
      ok: false,
      message: expect.stringContaining('changed since it was installed')
    });
    expect(c.snapshot()!.revision).toBe(revision);
    expect(c.snapshot()!.state.site.shopify).toEqual(LIVE);
    // Put back as it was: the store goes, with its endpoints and their address.
    writeFileSync(cart, readFileSync(cart, 'utf8').replace('// mine\n', ''));
    // Confirmed with no endpoints to remove, as the panel showed before they were installed: asked again.
    expect(await c.shopifyDisconnect({ connectionId: LIVE.connectionId, endpoints: false }, key)).toMatchObject({
      ok: false,
      message: expect.stringContaining('installed since this was shown')
    });
    expect(existsSync(cart)).toBe(true);
    expect(await c.shopifyDisconnect({ connectionId: LIVE.connectionId, endpoints: true }, key)).toMatchObject({ ok: true });
    expect(c.snapshot()!.state.site.shopify).toBeUndefined();
    expect(existsSync(cart)).toBe(false);
    expect(await readLocalEnvValue(dir, SHOPIFY_DOMAIN_ENV)).toBeNull();
  });

  it('says what is on disk for a site with no server, so Disconnect can take it away', async () => {
    const { c, dir, key } = await openProject();
    await connect(c, LIVE);
    // None installed: confirmed without endpoints, the store goes.
    expect(await c.shopifyStatus(key)).toMatchObject({ ok: true, status: { endpoints: null } });
    expect(await c.shopifyDisconnect({ connectionId: LIVE.connectionId, endpoints: false }, key)).toMatchObject({ ok: true });
    // Installed while it had a server, which it no longer has: still shown, and taken away when confirmed.
    await connect(c, LIVE);
    await installShopifyEndpoints(dir, { domain: LIVE.shopDomain }, async (w) => (await w(), true));
    expect(await c.shopifyStatus(key)).toMatchObject({
      ok: true,
      status: { endpoints: { installed: SHOPIFY_ENDPOINTS.map((e) => shopifyEndpointFile(e.route)) } }
    });
    expect(await c.shopifyDisconnect({ connectionId: LIVE.connectionId, endpoints: true }, key)).toMatchObject({ ok: true });
    expect(existsSync(join(dir, shopifyEndpointFile(SHOPIFY_ENDPOINTS[0].route)))).toBe(false);
  });

  it('never lets an install asked for meanwhile land between the endpoints going and the store going', async () => {
    const { c, dir, key } = await openProject();
    await updateSettings({ developerMode: true });
    expect(
      (
        await session(c).apply(
          { operations: [{ type: 'site.update', deployTarget: 'node' } as EditOperation] },
          { label: 'Server', source: 'user' }
        )
      ).ok
    ).toBe(true);
    await connect(c, LIVE);
    expect(await c.shopifyInstallEndpoints({ connectionId: LIVE.connectionId }, key)).toMatchObject({ ok: true });
    const cart = join(dir, shopifyEndpointFile(SHOPIFY_ENDPOINTS[2].route));
    const [gone, again] = await Promise.all([
      c.shopifyDisconnect({ connectionId: LIVE.connectionId, endpoints: true }, key),
      c.shopifyInstallEndpoints({ connectionId: LIVE.connectionId }, key)
    ]);
    expect(gone).toMatchObject({ ok: true });
    // The install, asked for after it, finds the store gone: no endpoint is left importing what the site no longer makes.
    expect(again).toMatchObject({ ok: false });
    expect(c.snapshot()!.state.site.shopify).toBeUndefined();
    expect(existsSync(cart)).toBe(false);
  });
});

describe('delivering a demo store’s website', () => {
  it('stops one that became a demo store’s after the request was checked, on the snapshot it would deliver', async () => {
    const { c, key } = await openProject();
    const out = temp('out');
    env.pick = async () => out;
    // A switch to a demo store lands just as the snapshot is taken, after the request's own check passed, and is
    // switched back to the live store at once: the open project is a live store's, the snapshot a demo's.
    await connect(c, LIVE);
    const proto = Object.getPrototypeOf((c as unknown as { exports: object }).exports) as {
      snapshotSource: (...a: unknown[]) => Promise<unknown>;
    };
    const take = proto.snapshotSource;
    let switched = false;
    vi.spyOn(proto, 'snapshotSource').mockImplementation(async function (this: unknown, ...args: unknown[]) {
      if (switched) return take.apply(this, args);
      switched = true;
      expect((await connect(c, DEMO)).ok).toBe(true);
      const snap = await take.apply(this, args);
      expect((await connect(c, LIVE)).ok).toBe(true);
      return snap;
    });
    const r = await c.exportStatic('folder');
    expect(switched).toBe(true);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('demo') });
    expect(readdirSync(out)).toEqual([]);
    expect(c.snapshot()!.state.site.shopify).toEqual(LIVE);
    // A live store's website goes out.
    const live = await c.exportStatic('folder');
    expect(live.ok, live.message).toBe(true);
    await connect(c, DEMO);
    // Already a demo store's: stopped before anything is staged, until a demo of it is allowed.
    expect(await c.exportStatic('folder')).toMatchObject({
      ok: false,
      message: expect.stringContaining('Allow publishing a demo website')
    });
    expect(c.shopifyAllowDemo(true, key)).toEqual({ ok: true, demoAllowed: true });
    const allowed = await c.exportStatic('folder');
    expect(allowed.ok, allowed.message).toBe(true);
    // Allowed for that connection alone: another demo store asks again.
    await connect(c, { ...DEMO, connectionId: 'shop-demo2', shopDomain: 'coffee.mock.shop' });
    expect(await c.exportStatic('folder')).toMatchObject({
      ok: false,
      message: expect.stringContaining('Allow publishing a demo website')
    });
  });
});

describe('a store’s pages in what the website export says it published (#3605)', () => {
  it('counts the product and collection pages the build made, apart from the site’s own pages', async () => {
    const { c, dir } = await openProject();
    await connect(c, LIVE);
    const out = temp('out');
    env.pick = async () => out;
    env.catalogue = ['products/linen-throw', 'products/oak-board', 'collections/summer', 'products/care-guide'];
    // A page of the site's own at a product's address is one of its pages.
    expect(
      (await c.apply({ operations: [{ type: 'page.create', pageId: 'pg_care01', title: 'Care guide', route: '/products/care-guide/' }] }))
        .ok
    ).toBe(true);
    // A file of the site's own at a product's address, copied into the build from static/, is not one of them.
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(dir, 'static/products/spare'), { recursive: true });
    writeFileSync(join(dir, 'static/products/spare/index.html'), '<!doctype html><title>Spare</title>');
    const r = await c.exportStatic('folder');
    expect(r).toMatchObject({ ok: true, message: 'Exported 4 pages and the shop, with pages for 2 products and 1 collection.' });
    // A build that made none of them, as when its store didn't answer or the option to build them is off.
    env.catalogue = [];
    expect(await c.exportStatic('folder')).toMatchObject({ ok: true, message: expect.stringMatching(/ 4 pages and the shop\.$/) });
  });

  it('counts the store for the Export dialog with the project’s own connection, and only while it is the same', async () => {
    const { c, key } = await openProject();
    expect(await c.shopifyCatalogueCount(key, 'count')).toEqual({ ok: false, message: 'The site is not connected to a Shopify store.' });
    await connect(c, LIVE);
    const f = store();
    const handles = (nodes: Array<{ handle: string }>) => new Set(nodes.map((n) => n.handle)).size;
    expect(await c.shopifyCatalogueCount(key, 'count')).toEqual({
      ok: true,
      connectionId: LIVE.connectionId,
      products: { count: handles(productsPage1.data.products.nodes), more: false },
      collections: { count: handles(listCollections.data.collections.nodes), more: false }
    });
    expect(f.sent.length).toBeGreaterThan(0);
    expect(f.sent.every((call) => call.url.startsWith('https://harbour-lane.myshopify.com/'))).toBe(true);
    expect(f.problems).toEqual([]);
    expect(await c.shopifyCatalogueCount('another-opening', 'count')).toMatchObject({ ok: false });
    // Stopped when the dialog closes, and outlived by a change of store.
    store({ ListProducts: hang });
    const stopped = c.shopifyCatalogueCount(key, 'closing');
    await vi.waitFor(() =>
      expect((c as unknown as { shopify: { shopifyListings: Map<string, unknown> } }).shopify.shopifyListings.has('closing')).toBe(true)
    );
    c.stopShopifyCatalogue('closing');
    expect(await stopped).toMatchObject({ ok: false, stopped: true });
    // A count the store answers only once the site is connected to another store is that store's no longer.
    let release = () => undefined as void;
    const held = new Promise<void>((done) => (release = done));
    store({ ListProducts: async () => (await held, json(productsPage1)) });
    const changing = c.shopifyCatalogueCount(key, 'changing');
    await connect(c, { ...LIVE, connectionId: 'shop-live2', shopDomain: 'other-lane.myshopify.com' });
    release();
    expect(await changing).toEqual({ ok: false, message: 'The site’s store connection changed before the store answered.' });
  });
});

describe('choosing a product again (#4566)', () => {
  it('refuses a choice that could never be saved before asking the store anything', async () => {
    const { c, key } = await openProject();
    await connect(c, LIVE);
    const f = store({ GetProduct: { data: { product: null } } });
    const from = { kind: 'product', connectionId: 'shop-other', id: 'gid://shopify/Product/1', handle: 'mug' };
    const id = 'gid://shopify/Product/2';
    const remap = (path: unknown[], asked = id) =>
      c.shopifyRemap({ connectionId: LIVE.connectionId, place: { definitionId: 'card', path }, from, id: asked }, key);
    for (const [path, asked] of [
      [[], id],
      [['product', 1.5], id],
      [['product'], `gid://shopify/Product/${'9'.repeat(300)}`]
    ] as const)
      expect(await remap([...path], asked)).toMatchObject({ ok: false, message: 'That product can’t be chosen there.' });
    expect(f.sent).toHaveLength(0);
    // One that could be is looked up in the store.
    await remap(['product']);
    expect(f.ops()).toEqual(['GetProduct']);
  });
});

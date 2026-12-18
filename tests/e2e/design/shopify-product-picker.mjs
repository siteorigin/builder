// Design capture for a Product grid's "Products I choose" in the Inspector (#6870): the rows of the chosen products, and
// the store's picker inside one, as an author builds a range. Connects the Coffee demo store and chooses four products,
// then captures the rows closed, a row open with its picker, a search for "mug" while the chestnut mug is chosen, the
// whole range with two products of the same name, a long title with no picture and a row not chosen yet, a move made
// from the keyboard, the store out of reach, and a range with the same mug twice, a sold-out mug and a product the store
// no longer has, while the store is slow and once it has answered. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/shopify-product-picker.mjs
//
// The demo store is Mock.shop's coffee catalogue, answered in the main process: its product list gains a second
// "Ceramic Mug", a gift set with a long title and no picture, and a sold-out travel mug, and it can be made unreachable
// or slow. Pictures load from
// Shopify's CDN, so this needs the network. Writes `picker-{state}--{theme}.png`, cropped to the dock around the list.
// Every capture is checked after it settles; a state that did not render throws instead of writing a wrong image.
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, showRightPanel } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('shopify product picker capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT) throw new Error('DESIGN_CAPTURE_DIR must be set to a directory outside the repo');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-picker-')));
const { app, win } = await launch(WORK, {}, { viewport: { width: 1440, height: 1000 } });
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];

const STORE = 'coffee.mock.shop';
const CDN = 'https://cdn.shopify.com/s/files/1/0926';
const money = (amount) => ({ amount, currencyCode: 'USD' });
const range = (lo, hi = lo) => ({ minVariantPrice: money(lo), maxVariantPrice: money(hi) });
const product = (id, handle, title, image, price, availableForSale = true) => ({
  id: `gid://shopify/Product/${id}`,
  handle,
  title,
  vendor: 'Coffee',
  availableForSale,
  featuredImage: image ? { id: null, url: image, altText: null, width: 1024, height: 1024 } : null,
  priceRange: range(price),
  compareAtPriceRange: range('0.0')
});
// What the demo store adds to Mock.shop's coffee catalogue: a second product named "Ceramic Mug", and a gift set with a
// long title and no picture.
const EXTRAS = [
  product(990001, 'ceramic-mug-1', 'Ceramic Mug', `${CDN}/5994/1398/files/b68672854a19990768a189c61c51c804.png?v=13060324`, '18.0'),
  product(
    990002,
    'hand-thrown-stoneware-pour-over-gift-set',
    'Hand-Thrown Stoneware Pour-Over Dripper with Matching Carafe and Two Tasting Cups',
    null,
    '120.0'
  ),
  product(
    990003,
    'stoneware-travel-mug',
    'Stoneware Travel Mug',
    `${CDN}/4031/3366/files/6f74c201b46f1be8ff182c74d8767baa.png?v=14679362`,
    '32.0',
    false
  )
];
const IDS = {
  chestnut: { id: 'gid://shopify/Product/3112', handle: 'chestnut-ceramic-mug' },
  doubleWall: { id: 'gid://shopify/Product/3110', handle: 'double-wall-glass-coffee-mug' },
  glassSet: { id: 'gid://shopify/Product/3114', handle: 'glass-pour-over-brewer-set-with-minimalist-stand' },
  terracotta: { id: 'gid://shopify/Product/3115', handle: 'terracotta-pour-over-coffee-set' },
  ceramic: { id: 'gid://shopify/Product/3117', handle: 'ceramic-mug' },
  ceramicTwin: { id: 'gid://shopify/Product/990001', handle: 'ceramic-mug-1' },
  giftSet: { id: 'gid://shopify/Product/990002', handle: 'hand-thrown-stoneware-pour-over-gift-set' },
  travel: { id: 'gid://shopify/Product/990003', handle: 'stoneware-travel-mug' },
  // Chosen once, and no longer in the store.
  retired: { id: 'gid://shopify/Product/990099', handle: 'retired-cold-brew-bottle' }
};

// ---- The store, answered in the main process ----
await app.evaluate(
  async (_electron, { extras }) => {
    const real = globalThis.fetch.bind(globalThis);
    const fake = (globalThis.__soShopifyFake = { offline: false, delay: 0 });
    const known = new Map(extras.map((p) => [p.id, p]));
    const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    globalThis.fetch = async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      const host = url.hostname;
      if (!(host === 'mock.shop' || host.endsWith('.mock.shop'))) return real(input, init);
      if (fake.offline) throw new TypeError('fetch failed');
      if (fake.delay) await new Promise((r) => setTimeout(r, fake.delay));
      let body = null;
      try {
        body = JSON.parse(String(init.body));
      } catch {
        return real(input, init);
      }
      const op = /^(?:query|mutation)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(body?.query ?? '')?.[1];
      const res = await real(input, init);
      if (host !== 'coffee.mock.shop' || (op !== 'ListProducts' && op !== 'GetProductsById' && op !== 'GetProduct')) return res;
      const data = await res.json();
      if (op === 'ListProducts') {
        const products = data?.data?.products;
        if (products && !products.pageInfo?.hasNextPage) products.nodes = [...products.nodes, ...extras];
      } else if (op === 'GetProductsById' && data?.data) {
        const ids = body.variables?.ids ?? [];
        const nodes = data.data.nodes ?? [];
        data.data.nodes = [...nodes, ...ids.filter((id) => known.has(id)).map((id) => known.get(id))];
      } else if (op === 'GetProduct' && data?.data && !data.data.product && known.has(body.variables?.id)) {
        data.data.product = known.get(body.variables.id);
      }
      return json(data);
    };
  },
  { extras: EXTRAS }
);
const offline = (on) => app.evaluate((_e, v) => (globalThis.__soShopifyFake.offline = v), on);
const slow = (ms) => app.evaluate((_e, v) => (globalThis.__soShopifyFake.delay = v), ms);

await win.waitForSelector('.welcome', { timeout: 120000 });
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const insp = win.locator('#dock-panel-inspect');

async function until(check, what, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check().catch(() => false)) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await pause(150);
  }
}
/** Every picture shown in the dock has loaded, or failed. */
const pictures = () =>
  win
    .waitForFunction(
      () => [...document.querySelectorAll('.dock img')].filter((i) => i.getBoundingClientRect().height > 0).every((i) => i.complete),
      null,
      { timeout: 20000 }
    )
    .catch(() => {});

/** Capture the dock's width around `target` (with `pad` above and below), in the given themes; `verify` must hold. */
async function shot(state, target, verify, { themes = LIGHT, pad = 12, mouse = true, scroll = true } = {}) {
  if (scroll)
    await target.first().evaluate((el) => {
      el.scrollIntoView({ block: 'start' });
      let box = el.parentElement;
      while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
      if (!box) return;
      const stuck = [...box.querySelectorAll('*')]
        .filter((x) => getComputedStyle(x).position === 'sticky' && !x.closest('.list-editor-item'))
        .reduce((m, x) => Math.max(m, x.getBoundingClientRect().bottom), box.getBoundingClientRect().top);
      const gap = stuck + 12 - el.getBoundingClientRect().top;
      if (gap > 0) box.scrollTop -= gap;
    });
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await pause(280);
    if (mouse) await win.mouse.move(2, 990);
    await pictures();
    await pause(150);
    if (!(await verify().catch(() => false))) {
      await win.screenshot({ path: join(OUT, `debug-${state}--${theme}.png`) }).catch(() => {});
      throw new Error(`state "${state}" (${theme}) did not render; refusing to write (see debug-${state}--${theme}.png)`);
    }
    const dock = await win.locator('.dock').boundingBox();
    const box = await target.first().boundingBox();
    if (!dock || !box) throw new Error(`state "${state}" (${theme}) has no box; refusing to write`);
    const top = Math.max(dock.y, box.y - pad);
    const bottom = Math.min(dock.y + dock.height, box.y + box.height + pad);
    const path = join(OUT, `picker-${state}--${theme}.png`);
    await win.screenshot({ path, clip: { x: dock.x, y: top, width: dock.width, height: bottom - top } });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
  await pause(100);
}

const apply = (operations, label = 'Seed') =>
  win.evaluate(
    async ({ operations, label }) => {
      const r = await window.builder.project.apply({ operations }, { label });
      if (!r.ok) throw new Error(JSON.stringify(r.error));
      return r;
    },
    { operations, label }
  );
const snapshot = () => win.evaluate(async () => window.builder.project.snapshot());
const blur = () => win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());

// ---- A business site with the Coffee demo store ----
const made = await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Coffee', parentDir: dir, starter: 'business', sampleImages: false }),
  join(WORK, 'sites')
);
if (!made.ok) throw new Error(`could not create the project: ${made.message ?? JSON.stringify(made)}`);
await win.waitForSelector('.editor', { timeout: 120000 });
await pause(1500);
const opening = (await snapshot()).workspaceKey;
const saved = await win.evaluate(
  ({ opening, store }) => window.builder.project.shopifySave({ draft: { mode: 'mock', shopDomain: store } }, opening),
  { opening, store: STORE }
);
if (!saved.ok) throw new Error(`could not connect the demo store: ${saved.message}`);
const st = (await snapshot()).state;
const connectionId = st.site.shopify.connectionId;
const home = { kind: 'page', id: st.site.homePageId };
const inserted = await apply(
  [{ type: 'node.insert', owner: home, parentId: null, index: 1, componentId: 'shop.product-grid' }],
  'Product grid'
);
const gridId = inserted.results?.[0]?.nodeId ?? inserted.results?.[0]?.id;
const grid =
  gridId ??
  Object.values((await snapshot()).state.pages[home.id].nodes).find(
    (n) => n.kind === 'instance' && n.props && 'products' in (n.props ?? {})
  )?.id;
const gridNode = () =>
  snapshot().then((s) =>
    Object.values(s.state.pages[home.id].nodes).find((n) => n.kind === 'instance' && (n.id === grid || 'pageSize' in (n.props ?? {})))
  );
const node = await gridNode();
if (!node) throw new Error('the Product grid was not placed');
const bind = (p) => ({ product: { kind: 'product', connectionId, id: p.id, handle: p.handle } });
const setProps = (props) =>
  apply(Object.entries(props).map(([prop, value]) => ({ type: 'instance.setProp', owner: home, nodeId: node.id, prop, value })));
await setProps({
  heading: 'Brew it at home',
  source: 'manual',
  products: [bind(IDS.chestnut), bind(IDS.doubleWall), bind(IDS.glassSet), bind(IDS.terracotta)]
});

await showRightPanel(win, 'inspect');
await win.evaluate(() => {
  for (const k of Object.keys(localStorage)) if (k.startsWith('section:')) localStorage.removeItem(k);
  localStorage.setItem('section:content', '1');
});
const openRail = async (name) => {
  const b = win.locator(`.rail [aria-label="${name}"]`);
  if ((await b.getAttribute('aria-pressed')) !== 'true') await b.click();
  await pause(250);
};
const list = insp.locator('[data-list="products"]').first();
const rows = list.locator('.list-editor-item');
const heads = list.locator('.list-editor-head button.title');
/** The store's list a row's picker opens. */
const PICKER = ':is(.shopify-picker, .shopify-catalog)';
async function selectGrid() {
  await openRail('Layers');
  await win
    .locator('[role="tree"][aria-label="Layers"] .list-item', { hasText: /Product grid/i })
    .first()
    .click();
  await list.waitFor({ timeout: 30000 });
  await pause(600);
}

// ---- 1. The store out of reach: the chosen rows, and the picker ----
await offline(true);
await selectGrid();
await until(async () => (await rows.count()) === 4, 'four rows');
await pause(1500);
await shot('offline-rows', list, async () => (await rows.count()) === 4);
await heads.nth(0).click();
await pause(400);
await list.locator('.shopify-binding-btn').first().click();
await until(async () => (await list.locator(`${PICKER} [role="alert"], ${PICKER} .field-error`).count()) > 0, 'the picker’s error', 20000);
await pause(300);
await shot('offline-picker', rows.nth(0), async () => (await list.locator(PICKER).count()) === 1);
await win.keyboard.press('Escape');
await pause(300);
await heads.nth(0).click();
await pause(300);
await offline(false);

// Rows read again with the store back: Try again where the list offers it, else Layers away and back.
const again = list.locator('.list-editor-store-note button', { hasText: 'Try again' });
if (await again.count()) await again.click();
else {
  await openRail('Pages');
  await pause(400);
  await selectGrid();
}
await pause(2500);

// ---- 2. Four chosen products, closed ----
await until(async () => (await rows.count()) === 4, 'four rows');
// Try again's answer hands focus to the first row: the rows are captured at rest.
await blur();
await shot('rows', list, async () => (await rows.count()) === 4, { themes: BOTH });

// ---- 3. The first row open, its picker open on the whole catalogue ----
await heads.nth(0).click();
await pause(400);
await list.locator('.shopify-binding-btn').first().click();
const catalog = list.locator(PICKER).first();
await until(async () => (await catalog.locator('.shopify-catalog-item').count()) >= 8, 'the catalogue', 30000);
await pause(400);
await shot('open', rows.nth(0), async () => (await catalog.locator('.shopify-catalog-item').count()) >= 8, { themes: BOTH });

// ---- 4. Searching "mug" while the chestnut mug is chosen here and the glass mug is second ----
await catalog.locator('input[type="search"]').fill('mug');
await until(
  async () => {
    const n = await catalog.locator('.shopify-catalog-item').count();
    return n >= 3 && n <= 5 && !(await catalog.locator('[aria-busy="true"]').count());
  },
  'the mug results',
  30000
);
await pause(500);
await shot('search-mug', rows.nth(0), async () => (await catalog.locator('.shopify-catalog-item').count()) >= 3, { themes: BOTH });

// ---- 5. Searching "pour": two sets in the grid, and a long title with no picture ----
await catalog.locator('input[type="search"]').fill('pour');
await until(
  async () =>
    (await catalog.locator('.shopify-catalog-item', { hasText: 'Hand-Thrown' }).count()) === 1 &&
    !(await catalog.locator('[aria-busy="true"]').count()),
  'the pour-over results',
  30000
);
await pause(500);
await shot('search-pour', rows.nth(0), async () => (await catalog.locator('.shopify-catalog-item').count()) >= 3);
await win.keyboard.press('Escape');
await pause(300);
await heads.nth(0).click();
await pause(400);

// ---- 6. A range with two products of the same name, a long title without a picture, and a row not chosen yet ----
await setProps({
  products: [bind(IDS.chestnut), bind(IDS.ceramic), bind(IDS.ceramicTwin), bind(IDS.giftSet), bind(IDS.glassSet), { product: null }]
});
await pause(2500);
await until(async () => (await rows.count()) === 6, 'six rows');
await shot('rows-varied', list, async () => (await rows.count()) === 6, { themes: BOTH });

// ---- 7. The twin open: which Ceramic Mug this is ----
await heads.nth(2).click();
await pause(600);
await shot('twin-open', rows.nth(2), async () => (await rows.nth(2).getAttribute('data-open')) !== null);
await heads.nth(2).click();
await pause(400);

// ---- 8. A move made from the keyboard: the third product up, focus kept on its move ----
await blur();
await win.mouse.move(2, 990);
await pause(200);
const up = rows.nth(2).locator('.list-editor-head > .icon-btn').first();
await up.focus();
await win.keyboard.press('Enter');
await pause(900);
await shot(
  'moved',
  list,
  async () =>
    (await rows.count()) === 6 &&
    // The twin landed second, and its own move button kept focus.
    (await win.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '')).includes('ceramic-mug-1') &&
    (await rows.nth(1).locator('.list-editor-meta').innerText()).includes('ceramic-mug-1'),
  { mouse: false }
);
await blur();

// ---- 9. The same mug twice, a sold-out mug and one the store no longer has: first while the store is slow ----
await slow(5000);
await setProps({ products: [bind(IDS.chestnut), bind(IDS.travel), bind(IDS.chestnut), bind(IDS.retired), bind(IDS.terracotta)] });
await until(async () => (await rows.count()) === 5, 'five rows');
// The travel mug is known from the whole catalogue listed earlier; the retired bottle is read now, its picture's place
// saying so, and the list saying it to screen readers once it has taken a while.
const waiting = list.locator('.list-editor-store-thumb.is-pending');
const reading = list.locator('.list-editor-store-note .sr-only', { hasText: 'Reading products' });
await until(async () => (await waiting.count()) === 1 && (await reading.count()) === 1, 'the waiting row', 4000);
await shot(
  'rows-reading',
  list,
  async () => (await waiting.count()) === 1 && (await list.locator('.list-editor-name.pending').count()) === 1
);
await slow(0);
await until(
  async () => (await waiting.count()) === 0 && (await list.locator('.list-editor-item .badge', { hasText: 'Sold out' }).count()) === 1,
  'the store’s answer',
  20000
);
await pause(400);
const removeNames = () => list.locator('.list-editor-remove').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label')));
await shot(
  'rows-edge',
  list,
  async () => {
    // Every remove button names a different row, the same mug twice included, and the retired bottle says it's gone.
    const names = await removeNames();
    const gone = await rows.nth(3).innerText();
    const ok = names.length === 5 && new Set(names).size === 5 && gone.includes('The store isn’t showing this product.');
    if (!ok) console.log('rows-edge:', names, JSON.stringify(gone));
    return ok;
  },
  { themes: BOTH }
);

await app.close();
rmSync(WORK, { recursive: true, force: true });
if (errors.length) console.log('page errors:', errors);

const files = readdirSync(OUT).filter((f) => f.endsWith('.png') && !f.startsWith('debug-'));
const missing = written.filter((p) => !files.includes(p.split('/').pop()));
if (missing.length) throw new Error(`missing ${missing.length} captures: ${missing.join(', ')}`);
console.log(`DESIGN_CAPTURE ok: ${written.length} images in ${OUT}`);

// Design capture for reaching a collection's listing page from everywhere the editor offers pages: the Pages list
// (rows, find by menu label, the row's menu), the Collections block, Content's collections and entry list, the
// toolbar's page menu, the command menu, Layers and the Inspector while a listing is in Preview. Opt-in only, never
// part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/collection-navigation.mjs
//
// Drives the real (built) app: a business starter with Insights (a blog in the header menu as Journal), People (in the
// header menu), Services (an index with its own design), Clients (entries with no pages) and Case studies (entry pages
// and no index). Panel captures are cropped to the rail and sidebar; `window-*` is the whole window. Every capture
// checks its state on screen after it settles and throws rather than writing a wrong image. Files are named
// `{state}--{theme}.png`.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('collection navigation capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'collection-navigation');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-collnav-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: 1440, height: 900 });
await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const side = () => win.locator('.side-panel-view:not([hidden])');

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
}
/** The rail and sidebar, widened to any open menu, plus a strip of canvas so the panel's edge reads. */
async function panelClip() {
  const box = await win.locator('.side-panel').boundingBox();
  let right = box.x + box.width + 16;
  for (const sel of ['.menu', '[role="menu"]']) {
    const m = win.locator(sel).first();
    if (await m.isVisible().catch(() => false)) {
      const b = await m.boundingBox();
      if (b) right = Math.max(right, b.x + b.width + 12);
    }
  }
  return { x: 0, y: 0, width: Math.ceil(right), height: 900 };
}
async function shot(state, check, themes = BOTH, { clip = 'panel', keepPointer = false } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    if (!keepPointer) await win.mouse.move(900, 880);
    await pause(200);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, ...(clip === 'full' ? {} : { clip: await panelClip() }) });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}
const apply = async (operations, label) => {
  const r = await win.evaluate(({ operations, label }) => window.builder.project.apply({ operations }, { label }), { operations, label });
  if (!r?.ok) throw new Error(`${label} failed: ${JSON.stringify(r?.error)}`);
  return r;
};
const rail = async (name) => {
  const b = win.locator(`.rail [aria-label="${name}"]`);
  if ((await b.getAttribute('aria-pressed')) !== 'true') await b.click();
  await pause(400);
};
const showInspector = async () => {
  const button = win.locator('.rail-right [data-rail="inspect"]');
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  await win.locator('#dock-panel-inspect').waitFor();
};
const framePath = () => frame.locator('html').evaluate(() => location.pathname);
async function waitPath(path) {
  for (let i = 0; i < 200; i++) {
    if ((await framePath().catch(() => '')) === path) return;
    await pause(150);
  }
  throw new Error(`the preview never reached ${path}`);
}

// ---- Project ----
const sites = join(WORK, 'sites');
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: true }),
  sites
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 90000 });
await frame.locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 30000 });
await pause(1200);

const people = ['Hannah Wells', 'Marcus Lee', 'Aroha Ngata', 'Priya Raman', 'Tom Becker'];
const services = ['Interior design', 'Kitchen planning', 'Colour consultation'];
const insights = [
  ['A garden room that opened up the whole house', '2026-10-28'],
  ['Choosing oak: oiled, lacquered or left alone', '2026-10-14'],
  ['Planning light before you plan furniture', '2026-09-12']
];
await apply(
  [
    { type: 'collection.create', collectionId: 'posts', name: 'Insights', route: '/insights/', addToNavigation: true },
    { type: 'collection.create', collectionId: 'people', name: 'People', kind: 'structured', route: '/people/', addToNavigation: true },
    { type: 'collection.create', collectionId: 'services', name: 'Services', route: '/services/', archiveTemplate: 'start' },
    { type: 'collection.create', collectionId: 'clients', name: 'Clients', pages: { detail: false, archive: false }, hasBody: false },
    {
      type: 'collection.create',
      collectionId: 'cases',
      name: 'Case studies',
      route: '/case-studies/',
      pages: { detail: true, archive: false }
    },
    ...insights.map(([title, publishedAt], i) => ({
      type: 'entry.create',
      collectionId: 'posts',
      entryId: `en_ins0${i}`,
      title,
      publishedAt,
      draft: false,
      body: ['A short note.']
    })),
    ...people.map((title, i) => ({ type: 'entry.create', collectionId: 'people', entryId: `en_ppl0${i}`, title, draft: false })),
    ...services.map((title, i) => ({
      type: 'entry.create',
      collectionId: 'services',
      entryId: `en_svc0${i}`,
      title,
      draft: false,
      body: ['What we do.']
    })),
    { type: 'entry.create', collectionId: 'clients', entryId: 'en_cli01', title: 'Harbourside Café', draft: false },
    {
      type: 'entry.create',
      collectionId: 'cases',
      entryId: 'en_case01',
      title: 'Kōwhai Street apartment',
      draft: false,
      body: ['A calm flat.']
    }
  ],
  'Add the collections'
);
await pause(1500);

// ---- Pages at rest: ordinary pages, then the collection pages with their badge and address ----
await rail('Pages');
await side().locator('[data-collection-page="people"]').waitFor({ timeout: 20000 });
// Get started sits under the Collections block; hide it, as an author past their first steps has.
const hide = side().getByRole('button', { name: 'Hide', exact: true });
if (await hide.count()) {
  await hide.first().click();
  await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await pause(300);
}
await shot('pages-rest', '[data-collection-page="people"]');

// ---- Click People in Pages: the listing opens in Preview ----
await side().locator('[data-collection-page="people"]').click();
await waitPath('/people/');
await pause(1500);
await showInspector();
await pause(600);
await shot('window-people-preview', '[data-collection-page="people"]', BOTH, { clip: 'full' });
await shot('pages-people-active', '[data-collection-page="people"]');

// ---- The Collections block, scrolled into view, with People in the preview ----
const block = side().locator('.pages-collections');
await block.scrollIntoViewIfNeeded();
await pause(300);
await shot('collections-people-active', '.pages-collections');

// ---- Switch to Services from Collections: the sidebar stays where it was clicked ----
await block.getByRole('button', { name: 'View Services page' }).click();
await waitPath('/services/');
await pause(1200);
await shot('collections-services-active', '.pages-collections');
await shot('window-services-preview', '.pages-collections', LIGHT, { clip: 'full' });

// ---- Edit index design from the Inspector: the design open on the canvas is marked in Collections alone ----
await win.locator('.panel-body.insp').getByRole('button', { name: 'Edit index design' }).click();
await win.locator('[data-testid="template-strip"]').waitFor({ timeout: 20000 });
await pause(1500);
await rail('Pages');
await block.scrollIntoViewIfNeeded();
await shot('collections-index-design', '.pages-collection.open', BOTH);
await win.locator('[data-testid="template-strip"] button', { hasText: 'Done' }).click();
await pause(1000);
await block.getByRole('button', { name: 'View Services page' }).click();
await waitPath('/services/');
await pause(1000);

// ---- People's index settings open under its row: the card's own View page and Design index ----
const settingsToggle = block.getByRole('button', { name: 'Index settings of People' });
await settingsToggle.click();
await win.locator('#pages-collection-index-people').waitFor();
await pause(400);
await shot('collections-index-settings', '#pages-collection-index-people', LIGHT);
await settingsToggle.click();
await pause(300);
await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());

// ---- Hover a collection's page link in Collections ----
await block.getByRole('button', { name: 'View Insights page' }).hover();
await pause(900);
await shot('collections-hover-insights', '.pages-collections', LIGHT, { keepPointer: true });

// ---- The narrowest sidebar: the resizer's Home key, checked, then the arrow keys back to its width ----
const handle = win.locator('.seam.left .resizer');
const sideWidth = async () => Math.round((await win.locator('.side-panel').boundingBox()).width);
const before = await sideWidth();
await handle.focus();
await win.keyboard.press('Home');
await pause(400);
await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
if ((await sideWidth()) >= before) throw new Error('the sidebar did not narrow for the narrow capture');
await block.scrollIntoViewIfNeeded();
await shot('collections-narrow', '.pages-collections', BOTH);
await handle.focus();
for (let i = 0; i < 20 && (await sideWidth()) < before; i++) await win.keyboard.press('ArrowRight');
await pause(400);
await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());

// ---- Back to the top of Pages: find by name or menu label ----
await side()
  .locator('.panel-body')
  .first()
  .evaluate((el) => (el.scrollTop = 0));
const find = side().locator('input[placeholder^="Find among"]').first();
if (await find.count()) {
  await find.fill('peo');
  await pause(500);
  await shot('pages-find-people', '[data-collection-page="people"]', LIGHT);
  await find.fill('');
  await pause(300);
}

// ---- A collection page's row menu ----
const peopleRow = side().locator('[data-collection-page="people"]');
await peopleRow.click({ button: 'right' });
await win.locator('[role="menu"]').first().waitFor();
await pause(300);
await shot('pages-row-menu', '[role="menu"]', BOTH, { keepPointer: true });
await win.keyboard.press('Escape');
await pause(300);

// ---- Layers while a listing is in Preview: a ready-made one (People) and a designed one (Services) ----
await side().locator('[data-collection-page="people"]').click();
await waitPath('/people/');
await pause(1000);
await rail('Layers');
await shot('layers-people', '.layers-empty');
await win.locator('.layers-subject').click();
await win.locator('[role="menu"]').first().waitFor();
await pause(300);
await shot('layers-switcher', '[role="menu"]', LIGHT, { keepPointer: true });
await win.keyboard.press('Escape');
await pause(300);

// ---- Toolbar page menu ----
await win.locator('button.toolbar-page').click();
await win.locator('[role="menu"]').first().waitFor();
await pause(400);
await shot('window-toolbar-menu', '[role="menu"]', BOTH, { clip: 'full', keepPointer: true });
await win.keyboard.press('Escape');
await pause(300);

// ---- Command menu searching for a collection ----
await win.keyboard.press(`${MOD}+K`);
await win.locator('.cmdk').waitFor();
await win.keyboard.type('people');
await win.locator('.cmdk [role="listbox"][aria-busy="false"]').waitFor();
await pause(400);
await shot('window-cmdk-people', '.cmdk', BOTH, { clip: 'full', keepPointer: true });
await win.keyboard.press('Escape');
await pause(400);

// ---- Content: the list of collections, then People's entries ----
await rail('Content');
const posts = win.locator('.posts-panel');
if (
  await posts
    .locator('.posts-back')
    .isVisible()
    .catch(() => false)
)
  await posts.locator('.posts-back').click();
await posts.locator('[data-collection]').first().waitFor();
await pause(400);
await shot('content-collections', '.posts-panel [data-collection]');
await posts
  .locator('[data-collection]', { hasText: 'People' })
  .first()
  .click({ position: { x: 40, y: 12 } });
await pause(1000);
await shot('window-content-people', '.entry-list-view-page, .posts-panel', LIGHT, { clip: 'full' });
await shot('content-people-entries', '.posts-panel', BOTH);

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`collection navigation capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');

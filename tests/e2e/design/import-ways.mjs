// Design capture harness for the ways content comes into a project (#5458): Welcome's Import section and its guide to
// other platforms, the Import dialog as each place opens it (the command menu, Pages, a blog, a collection of records),
// its guide to where content is coming from with a route open, the guidance for a file it can't read, the command menu
// searched for a platform, a collection's options, a narrow window, and dark. Opt-in only, never part of
// `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/import-ways.mjs
//
// The project is made through the app's own seam (projects.create and project.apply), and the unreadable file is a real
// HTML file answered to Import's own chooser. Each capture is verified after it settles; a state that did not render
// throws instead of writing a wrong image. Files are named `{state}--{theme}.png`, cropped to the dialog unless they say
// otherwise.
import { mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MOD, answerChoosers, launch, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('import ways capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'import-ways');
mkdirSync(OUT, { recursive: true });
const THEMES = ['light', 'dark'];
const LIGHT = ['light'];

const { WORK, cleanup } = scratch('import-ways');
const { app, win, errors } = await launch(WORK);
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const modal = win.locator('.modal').last();
const importDialog = win.getByRole('dialog', { name: 'Import', exact: true });

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
}
/**
 * Capture a state; `check` must be visible. The crop is the dialog unless `window` (the whole window) or `crop` (a
 * locator) says otherwise.
 */
async function shot(state, check, { themes = THEMES, window = false, crop = null, mouse = true } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    if (mouse) await win.mouse.move(4, 4);
    await pause(200);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) {
      await win.screenshot({ path: join(OUT, `debug-${state}--${theme}.png`) }).catch(() => {});
      throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write (see debug-${state}--${theme}.png)`);
    }
    const path = join(OUT, `${state}--${theme}.png`);
    if (window) await win.screenshot({ path });
    else await (crop ?? modal).screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}
const closeModal = async () => {
  await win.keyboard.press('Escape');
  await win.locator('.modal').first().waitFor({ state: 'detached', timeout: 10000 });
  await pause(200);
};
/** Open each platform in a dialog's guide to where content comes from, when it has one, and capture `names` of them. */
async function routes(prefix, names, { themes = LIGHT } = {}) {
  const guide = modal.locator('[data-testid="import-routes"]');
  if (!(await guide.count())) return false;
  for (const name of names) {
    const row = guide.locator(`[data-route="${name}"] > [aria-expanded]`).first();
    if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click();
    await pause(300);
    await row.scrollIntoViewIfNeeded();
    await shot(`${prefix}-route-${name}`, `[data-testid="import-routes"] [data-route="${name}"] [data-route-detail]`, { themes });
  }
  return true;
}

// ---- Welcome: its Import section, and its guide to other platforms ----
await win.waitForSelector('.welcome');
await pause(800);
await shot('welcome', '.welcome-import', { window: true });
const welcomeMore = win.locator('[data-testid="welcome-import-more"]');
if (await welcomeMore.count()) {
  await welcomeMore.click();
  await modal.locator('[data-testid="import-routes"]').waitFor({ timeout: 10000 });
  await pause(300);
  await shot('welcome-guide', '[data-testid="import-routes"]');
  await routes('welcome', ['ghost', 'framer']);
  await closeModal();
}

// ---- The project: a blog with posts, and an empty collection of records ----
const made = await win.evaluate((o) => window.builder.projects.create(o), {
  name: 'Harbour Lane Studio',
  parentDir: join(WORK, 'sites'),
  starter: 'business',
  sampleImages: false
});
if (!made.ok) throw new Error(`project creation failed: ${made.message ?? JSON.stringify(made)}`);
await win.waitForSelector('.editor', { timeout: 90000 });
const applied = await win.evaluate(() =>
  window.builder.project.apply(
    {
      operations: [
        { type: 'collection.create', collectionId: 'posts' },
        { type: 'entry.create', collectionId: 'posts', entryId: 'en_paint', title: 'Choosing paint for a north-facing room', draft: false },
        {
          type: 'collection.create',
          collectionId: 'team',
          kind: 'structured',
          singularName: 'Team member',
          hasBody: false,
          pages: { detail: false, archive: false },
          fields: { role: { type: 'string', label: 'Role' } }
        }
      ]
    },
    { label: 'Add the blog and Team' }
  )
);
if (!applied?.ok) throw new Error(`could not add the collections: ${JSON.stringify(applied?.error ?? applied)}`);
await pause(1200);
const openTab = async (label) => {
  const b = win.locator(`.rail [aria-label="${label}"]`);
  if ((await b.getAttribute('aria-pressed')) !== 'true') await b.click();
  await pause(400);
};

// ---- Import from the command menu: the site-wide one, as File › Import… opens it ----
async function importFromCommandMenu() {
  await win.keyboard.press(`${MOD}+K`);
  const menu = win.locator('.cmdk');
  await menu.waitFor();
  await menu.locator('input').first().fill('Import');
  await pause(300);
  await win.keyboard.press('Enter');
  await importDialog.waitFor({ timeout: 10000 });
  await pause(400);
}
await importFromCommandMenu();
await shot('import-site', '[data-testid="import-drop"]');
await shot('import-site-window', '[data-testid="import-drop"]', { themes: LIGHT, window: true });
// Keyboard: where focus goes first, then the first control it reaches.
await win.keyboard.press('Tab');
await shot('import-site-focus', '.modal :focus-visible', { themes: LIGHT, mouse: false });
await routes('import', ['ghost', 'webflow', 'squarespace', 'framer']);
// A web page's HTML file, which Import can't read: what it says to do instead.
const html = join(WORK, 'about-us.html');
writeFileSync(html, '<!doctype html>\n<html><head><title>About us</title></head><body><h1>About us</h1></body></html>\n');
await answerChoosers(app, [{ dialog: 'open', selection: 'file', paths: [html] }]);
await importDialog
  .getByRole('button', { name: /Choose a file/ })
  .first()
  .click();
await importDialog.getByTestId('import-message').waitFor({ timeout: 30000 });
const said = await importDialog.getByTestId('import-message').innerText();
if (!/web page/.test(said)) throw new Error(`import-message says: ${said}`);
await importDialog.getByTestId('import-message').scrollIntoViewIfNeeded();
await pause(300);
await shot('import-html', '[data-testid="import-message"]');
await closeModal();
// A hand-over keeps the route it was for: Webflow's CMS items go into Team, its CSV route's chooser focused there.
await importFromCommandMenu();
await modal.locator('[data-route="webflow"] > [aria-expanded]').first().click();
await pause(300);
await modal.getByRole('button', { name: 'Import into Team…' }).click();
await importDialog.waitFor({ timeout: 10000 });
await pause(500);
await shot('import-handover-webflow', '.modal [data-autofocus]:focus', { themes: LIGHT, mouse: false });
await closeModal();

// ---- Import from Pages' options: the site's pages, a website's folder and a page's address ----
await openTab('Pages');
await win.getByRole('button', { name: 'Pages options' }).click();
await win.getByRole('menuitem', { name: /^Import…/ }).click();
await importDialog.waitFor({ timeout: 10000 });
await pause(400);
await shot('import-pages', '[data-testid="import-drop"]');
await win.setViewportSize({ width: 720, height: 680 });
await pause(500);
await shot('import-pages-narrow', '[data-testid="import-drop"]', { window: true });
await win.setViewportSize({ width: 1440, height: 900 });
await pause(400);
await closeModal();

// ---- Import from Content: the blog, then Team, a collection of records ----
await openTab('Content');
const panel = win.locator('.posts-panel');
async function listCollection(id) {
  const options = win.locator(`[data-testid="collection-options-${id}"]`);
  for (let i = 0; i < 4 && !(await options.isVisible().catch(() => false)); i++) {
    const row = panel.locator(`.content-collection[data-collection="${id}"]`);
    if (await row.isVisible().catch(() => false)) await row.click();
    else await panel.locator('.posts-back').click();
    await pause(400);
  }
  await options.waitFor({ timeout: 10000 });
  await pause(300);
  return options;
}
const blogOptions = await listCollection('posts');
await blogOptions.click();
await win.getByRole('menuitem', { name: /^Import…/ }).click();
await importDialog.waitFor({ timeout: 10000 });
await pause(400);
await shot('import-blog', '[data-testid="import-drop"]');
await routes('import-blog', ['ghost']);
// The same web page, from the blog's Import: where it is imported instead, one step away.
await answerChoosers(app, [{ dialog: 'open', selection: 'file', paths: [html] }]);
await importDialog
  .getByRole('button', { name: /Choose a file/ })
  .first()
  .click();
await importDialog.getByTestId('import-message').waitFor({ timeout: 30000 });
await importDialog.getByTestId('import-message').scrollIntoViewIfNeeded();
await pause(300);
await shot('import-blog-html', '[data-testid="import-message"]', { themes: LIGHT });
// Imported into the site instead: the same page read there, its site's ways in beside it and focused.
await importDialog.getByRole('button', { name: /site’s Import|into the site/ }).click();
await win.locator('[data-testid="import-next"] button:focus').waitFor({ timeout: 30000 });
await pause(300);
await shot('import-blog-html-site', '[data-testid="import-next"]', { themes: LIGHT, mouse: false });
await closeModal();

const teamOptions = await listCollection('team');
// An empty collection offers a connection beside Import, where its first entry is added (#5458).
await win.getByTestId('entry-list-connect').waitFor({ timeout: 10000 });
await teamOptions.click();
await pause(300);
await shot('team-options', '[role="menu"]', { themes: LIGHT, window: true });
await win.getByRole('menuitem', { name: /^Import…/ }).click();
await importDialog.waitFor({ timeout: 10000 });
await pause(400);
await shot('import-records', '[data-testid="import-drop"]');
await routes('import-records', ['notion']);
await closeModal();

// ---- The command menu, searched for a platform ----
await win.keyboard.press(`${MOD}+K`);
const cmdk = win.locator('.cmdk');
await cmdk.waitFor();
await cmdk.locator('input').first().fill('ghost');
await pause(500);
await shot('cmdk-ghost', '.cmdk', { crop: cmdk });
// Its first answer, chosen: Import, opened at that platform when the menu has one for it.
const ghostRow = cmdk.locator('[role="option"]').first();
if (/Ghost/.test((await ghostRow.innerText().catch(() => '')) ?? '')) {
  await win.keyboard.press('Enter');
  await importDialog.waitFor({ timeout: 10000 });
  await pause(500);
  await shot('cmdk-ghost-import', '[data-testid="import-routes"] [data-route="ghost"] [data-route-detail]', { themes: LIGHT });
  await closeModal();
} else {
  await win.keyboard.press('Escape');
  await pause(300);
}

// ---- Verify ----
await app.close();
const pngs = readdirSync(OUT).filter((f) => f.endsWith('.png') && !f.startsWith('debug-'));
const missing = written.filter((p) => !pngs.includes(p.split('/').pop()));
if (missing.length) throw new Error(`missing captures: ${missing.join(', ')}`);
if (errors.length) console.log('page errors:', errors);
console.log(`${written.length} captures in ${OUT}`);
cleanup?.();

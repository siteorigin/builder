// The Themes view (#5145) in the built app: Welcome's side rail opens it over the whole window with every design, the
// installed theme's and the large signed catalogue's (tests/e2e/fixtures/gallery-catalogue.ts); a design opens its
// preview and Back returns to its card; "Start with this design" opens New project on naming the site, and the project
// made from it opens in the editor with the view gone. Over the open project, File → Browse Themes… and the command
// menu open it again, and closing it leaves the project as it was.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { chooseMenu, eventually, launch, MOD, scratch, step } from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('themes-view');

step('the gallery catalogue, written for this run');
const fixture = join(WORK, 'catalogue');
// tsx's CLI run by this Node with no shell, so a WORK path with spaces reaches it whole on every platform.
const made = spawnSync(
  process.execPath,
  [join('node_modules', 'tsx', 'dist', 'cli.mjs'), '--tsconfig', 'tsconfig.node.json', 'tests/e2e/fixtures/gallery-catalogue.ts', fixture],
  { encoding: 'utf8', timeout: 120000 }
);
assert.equal(made.status, 0, `the catalogue is written: ${made.error?.message ?? made.stderr}`);

const { app, win, errors } = await launch(WORK, { SITEORIGIN_CATALOGUE_FIXTURE: fixture });
const themes = win.getByRole('dialog', { name: 'Themes' });
const cards = themes.locator('.design-grid .design-card');
const focusedDesign = () => win.evaluate(() => document.activeElement?.getAttribute('data-design') ?? null);

step('Welcome’s side rail opens the Themes view over the whole window');
await win.locator('.welcome-side').getByRole('button', { name: 'Themes', exact: true }).click();
await themes.waitFor();
const size = win.viewportSize();
assert.deepEqual(await themes.boundingBox(), { x: 0, y: 0, width: size.width, height: size.height }, 'it fills the window');
await eventually(async () =>
  assert.equal(await win.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Search designs', 'it opens on the search')
);
// The installed theme's designs, and the catalogue's, which download their theme when a site is made from them.
await eventually(async () => assert.ok((await cards.count()) >= 30, 'the catalogue’s designs are listed'), 30000);
const installedCard = cards.filter({ has: win.locator('.badge', { hasText: 'Installed' }) }).first();
const catalogueCard = cards.filter({ has: win.locator('.badge', { hasText: 'Download' }) }).first();
assert.ok((await installedCard.count()) === 1, 'an installed design is listed');
assert.ok((await catalogueCard.count()) === 1, 'a design from the catalogue is listed');
await win.screenshot({ path: join(SHOTS, 'themes-view-gallery.png') });

step('a design from the catalogue opens its preview, and Back returns to its card');
const catalogueKey = await catalogueCard.getAttribute('data-design');
const catalogueName = await catalogueCard.locator('strong').innerText();
await catalogueCard.click();
await themes.getByRole('heading', { name: catalogueName, level: 3 }).waitFor();
assert.equal(await win.locator('.themes-view').getAttribute('data-step'), 'preview');
assert.equal(
  await themes.getByText(/theme is downloaded when you create your site/).count(),
  1,
  'it says its theme is downloaded when a site is made'
);
await win.screenshot({ path: join(SHOTS, 'themes-view-preview.png') });
await themes.getByRole('button', { name: 'Back to designs' }).click();
await eventually(async () => assert.equal(await focusedDesign(), catalogueKey, 'focus is back on its card'));

step('an installed design starts a project on New project’s naming step');
const installedName = await installedCard.locator('strong').innerText();
await installedCard.click();
await themes.getByRole('heading', { name: installedName, level: 3 }).waitFor();
await themes.getByRole('button', { name: 'Start with this design' }).click();
const newProject = win.getByRole('dialog', { name: 'New project' });
await newProject.waitFor();
assert.equal(await newProject.getByText('Step 2 of 2: Name your site').count(), 1, 'it opens on naming the site');
// Once it is checked to be still on offer, the design chosen is summed up above the name.
await newProject.locator('.np-summary-name', { hasText: installedName }).waitFor({ timeout: 30000 });
// Back returns to the preview it came from.
await newProject.getByRole('button', { name: 'Back', exact: true }).click();
await newProject.waitFor({ state: 'detached' });
await themes.getByRole('heading', { name: installedName, level: 3 }).waitFor();
await themes.getByRole('button', { name: 'Start with this design' }).click();
await newProject.waitFor();
await newProject.getByLabel('Project name').fill('Harbour Rooms');
await newProject.getByRole('button', { name: 'Create project' }).click();
await win.waitForSelector('.editor', { timeout: 180000 });
await themes.waitFor({ state: 'detached', timeout: 60000 });
assert.equal(await win.getByRole('dialog').count(), 0, 'the view went with New project');

step('File → Browse Themes… opens it over the open project, and closing it leaves the project as it was');
// The window's title names the open project.
const before = await win.title();
assert.match(before, /Harbour Rooms/, 'the new project is the one open');
await chooseMenu(app, ['File', 'Browse Themes…']);
await themes.waitFor();
await eventually(async () => assert.ok((await cards.count()) >= 30, 'every design is listed over the project'), 30000);
await win.keyboard.press('Escape');
await themes.waitFor({ state: 'detached' });
assert.equal(await win.locator('.editor').count(), 1, 'the editor is still there');
assert.equal(await win.title(), before, 'with the same project open');

step('the command menu opens it too');
await win.keyboard.press(`${MOD}+K`);
const cmdk = win.locator('.cmdk');
await cmdk.waitFor();
const input = cmdk.getByRole('combobox');
await eventually(async () => assert.equal(await input.evaluate((el) => el === document.activeElement), true, 'the search has the cursor'));
await win.keyboard.type('Browse themes');
await eventually(async () => assert.equal(await input.inputValue(), 'Browse themes'));
await win.keyboard.press('Enter');
await themes.waitFor();
await themes.getByRole('button', { name: 'Close', exact: true }).click();
await themes.waitFor({ state: 'detached' });

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\nthemes-view: passed');

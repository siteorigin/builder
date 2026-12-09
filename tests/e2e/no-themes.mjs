// Running with no theme installed (#5060): a fresh install has none. With no theme catalogue either, there are no designs
// to lead Welcome with (#5151), so the app starts on Welcome with its own first-run picture and nothing reported as
// damage, App settings opens on every tab, its Themes tab sends a person to the Themes view for the theme catalog's
// themes (#5148), and New project says a theme is needed and
// installs the first one from a theme file. Installing the first theme and removing the last update every open
// surface at once, and a project whose theme has gone opens read-only, Site styles saying why, until it is back.
// The launch leaves out the committed releases (SITEORIGIN_SKIP_BUNDLED_PACKS); theme-packs.mjs is the control.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { answerChoosers, createProject, eventually, launch, scratch, showRightPanel, step } from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('no-themes');
const root = process.cwd();

step('a theme file that brings data only, to install');
const sopack = join(WORK, 'studio.sopack');
const made = spawnSync('npx', ['tsx', '--tsconfig', 'tsconfig.node.json', 'tests/e2e/fixtures/data-theme.ts', sopack], {
  cwd: root,
  encoding: 'utf8',
  shell: process.platform === 'win32'
});
assert.equal(made.status, 0, `the theme file is made: ${made.stderr}`);

step('the app starts as a fresh install does: no theme, and nothing reported as damage');
const { app, win, errors } = await launch(WORK, { SITEORIGIN_SKIP_BUNDLED_PACKS: '1' });
const installed = () => win.evaluate(async () => (await window.builder.app.catalogue()).packs.map((p) => p.id));
assert.deepEqual(await installed(), [], 'no theme is loaded');
assert.deepEqual(await win.evaluate(async () => (await window.builder.app.catalogue()).refused), [], 'no theme is reported missing');
const hero = win.locator('.welcome-hero');
await hero.waitFor();
assert.equal(await win.locator('.welcome-packs').count(), 0, 'Welcome lists no theme that could not be loaded');
// No theme and no catalogue: no design to show (#5151), so the first run's picture is the app's own drawing, once the
// catalogue has been read and found to have none.
await hero.locator('.hero-art svg.sketch-pic').waitFor();
assert.equal(await hero.locator('.welcome-design, .welcome-design-place').count(), 0, 'no design is shown, or waited for');
assert.equal(await hero.locator('.hero-art img').count(), 0, 'and borrows no theme’s picture');
await win.screenshot({ path: join(SHOTS, 'no-themes-welcome.png') });

step('App settings opens on every tab, and Themes says no theme is installed');
const settings = win.getByRole('dialog', { name: 'App settings' });
const openThemes = async () => {
  await win.locator('.welcome-foot').getByRole('button', { name: 'App settings' }).click();
  await settings.waitFor();
  await settings.getByRole('tab', { name: 'Themes' }).click();
};
await win.locator('.welcome-foot').getByRole('button', { name: 'App settings' }).click();
await settings.waitFor();
const tabs = await settings.getByRole('tab').all();
assert.ok(tabs.length >= 4, 'App settings has its tabs');
for (const tab of tabs) {
  await tab.click();
  assert.equal(await tab.getAttribute('aria-selected'), 'true', `${await tab.innerText()} opens`);
}
await settings.getByRole('tab', { name: 'Themes' }).click();
await settings.getByText('No themes are installed yet.', { exact: false }).waitFor();
assert.equal(await settings.getByText('Comes with SiteOrigin Builder').count(), 0, 'no theme is said to come with the app');
assert.equal(await settings.getByText('Available themes').count(), 0, 'the theme catalog’s themes are not listed in Settings');

step('Browse themes closes App settings for the Themes view, and closing that returns to where Settings was opened');
await settings.getByRole('button', { name: 'Browse themes' }).click();
await settings.waitFor({ state: 'detached' });
const themesView = win.getByRole('dialog', { name: 'Themes' });
await themesView.waitFor();
// No theme and no catalogue: no design, so no search (galleryControls); the view starts on its gallery, which says so.
await eventually(async () =>
  assert.equal(
    await win.evaluate(() => document.activeElement?.classList.contains('np-gallery') ?? false),
    true,
    'the view starts on its empty gallery'
  )
);
await win.keyboard.press('Escape');
await themesView.waitFor({ state: 'detached' });
await eventually(async () =>
  assert.equal(
    await win
      .locator('.welcome-foot')
      .getByRole('button', { name: 'App settings' })
      .evaluate((el) => el === document.activeElement),
    true,
    'focus is back on App settings'
  )
);

step('New project says a theme is needed, and installs the first one from a file');
const dialog = win.getByRole('dialog', { name: 'New project' });
// The gallery says no theme is installed, whether the catalogue can be reached (its designs download their theme) or
// not, and offers a theme file either way.
const noTheme = dialog.locator('[data-notice="none-installed"], [data-notice="no-theme"]');
await hero.getByRole('button', { name: 'New project' }).click();
await noTheme.waitFor();
assert.match(await noTheme.innerText(), /No theme is installed yet|A theme has to be downloaded/, 'it says a theme is needed');
assert.equal(await dialog.getByRole('button', { name: 'Start from a blank site' }).count(), 0, 'nothing can be made yet');
await win.waitForTimeout(400);
await win.screenshot({ path: join(SHOTS, 'no-themes-new-project.png') });
await answerChoosers(app, [{ dialog: 'open', paths: [sopack] }]);
await dialog.getByRole('button', { name: 'Install theme from file…' }).click();
// The same dialog offers what the theme makes: it is there to make a project with.
await dialog.getByRole('button', { name: 'Start from a blank site' }).waitFor();
assert.equal(await noTheme.count(), 0, 'the note that no theme is installed has gone');
assert.deepEqual(await installed(), ['studio'], 'the theme is installed');
await win.keyboard.press('Escape');
await dialog.waitFor({ state: 'detached' });

step('App settings shows the first theme at once, and removing the last brings New project’s offer back');
await openThemes();
const row = settings.locator('.my-theme', { hasText: 'Studio' });
await row.waitFor();
assert.equal(await settings.getByText('No themes are installed yet.', { exact: false }).count(), 0, 'the empty note has gone');
await row.getByRole('button', { name: 'Remove Studio' }).click();
await win.getByRole('dialog', { name: 'Remove Studio?' }).getByRole('button', { name: 'Remove', exact: true }).click();
await settings.getByText('No themes are installed yet.', { exact: false }).waitFor();
assert.equal(await settings.locator('.my-theme').count(), 0, 'the removed theme is not listed');
await win.keyboard.press('Escape');
await settings.waitFor({ state: 'detached' });
await hero.getByRole('button', { name: 'New project' }).click();
await noTheme.waitFor();
await win.keyboard.press('Escape');
await dialog.waitFor({ state: 'detached' });

step('a project made with the theme opens read-only once the last theme is removed, and to edit once it is back');
await answerChoosers(app, [{ dialog: 'open', paths: [sopack] }]);
assert.equal((await win.evaluate(() => window.builder.app.installTheme())).ok, true, 'the theme is installed again');
const parentDir = join(WORK, 'sites');
await createProject(win, { name: 'Studio Site', parentDir, themeId: 'studio', starter: 'blank' });
const dir = join(parentDir, 'studio-site');
// The open project's theme is never removed from under it.
assert.equal((await win.evaluate(() => window.builder.app.removeTheme('studio'))).ok, false, 'the open project’s theme stays');
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');
assert.equal((await win.evaluate(() => window.builder.app.removeTheme('studio'))).ok, true, 'the last theme is removed');
assert.deepEqual(await installed(), [], 'no theme is loaded');
const opened = await win.evaluate((d) => window.builder.projects.open(d), dir);
assert.ok(opened.ok, `the project opens: ${JSON.stringify(opened)}`);
await win.waitForSelector('.editor');
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
assert.match((await snapshot())?.readOnly?.reason ?? '', /is not installed/, 'it is open read-only for want of its theme');
await showRightPanel(win, 'styles');
await win.locator('#dock-panel-styles').getByText('This site’s theme isn’t installed', { exact: false }).waitFor();
await showRightPanel(win, 'inspect');
// Every panel shows the project as it is, with nothing of a theme to read: none stops working.
const stopped = win.getByText(/stopped working/);
for (const id of await win.locator('.rail:not(.rail-right) [data-rail]').evaluateAll((bs) => bs.map((b) => b.dataset.rail))) {
  const button = win.locator(`.rail:not(.rail-right) [data-rail="${id}"]`);
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  await win.waitForTimeout(300);
  assert.equal(await stopped.count(), 0, `the ${id} panel works`);
}
for (const id of ['inspect', 'styles']) {
  await showRightPanel(win, id);
  await win.waitForTimeout(300);
  assert.equal(await stopped.count(), 0, `the ${id} panel works`);
}
await win.screenshot({ path: join(SHOTS, 'no-themes-read-only.png') });
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');
await answerChoosers(app, [{ dialog: 'open', paths: [sopack] }]);
assert.equal((await win.evaluate(() => window.builder.app.installTheme())).ok, true, 'the theme is installed again');
const again = await win.evaluate((d) => window.builder.projects.open(d), dir);
assert.ok(again.ok, `the project opens again: ${JSON.stringify(again)}`);
await win.waitForSelector('.editor');
await eventually(async () => assert.equal((await snapshot())?.readOnly ?? null, null, 'it is open to edit'));

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\nno-themes: passed');

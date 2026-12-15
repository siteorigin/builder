// The Themes view (#5145) in the built app: Welcome's first run leads with the catalogue's designs, one opening its
// preview in place with Back going Home (#5151); Welcome's rail opens Browse themes in the pane, the rail kept beside
// it, with every design, the installed theme's and the large signed catalogue's (tests/e2e/fixtures/gallery-catalogue.ts);
// a design opens its preview and Back returns to its card; a design whose pages the catalogue renders whole is shown
// on a stage, the page scrolled top to bottom under a bar that stays, its pages and devices chosen by keyboard (#5147),
// and Escape returns to its card; "Start with <design>" opens New project on naming the site, and the project made from
// it opens in the editor with the view gone. Over the open project, File → Browse Themes and the command menu open it
// as a dialog, and closing it leaves the project as it was.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { unlinkSync } from 'node:fs';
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
// On Welcome the view is a place in the pane; over a project, a dialog. The same view either way.
const themes = win.locator('.themes-view');
const cards = themes.locator('.design-grid .design-card');
const focusedDesign = () => win.evaluate(() => document.activeElement?.getAttribute('data-design') ?? null);
const assertFlicking = (card) =>
  eventually(async () => {
    const moving = await card.evaluate((el) => {
      const frame = el.querySelector('.kit-flick[data-visible]');
      const page = frame?.querySelector('canvas');
      if (!page || !frame) return false;
      const top = frame.getBoundingClientRect().top;
      return page.getBoundingClientRect().top < top - 20 && page.width < 2560;
    });
    assert.ok(moving, 'the card-sized copy moves up inside the cover');
  });

step('Welcome leads with the catalogue’s designs, and one opens its preview in place, Back going Home (#5151)');
const showcase = win.locator('.welcome-hero .welcome-design');
// In the catalogue's Hot order, featured designs first, passing over the featured design no release on offer has (Harbor's Gallery): as
// many of them as the pane has rows for.
const featured = [
  'atlas\nconference',
  'harbor\nrestaurant',
  'quill\nmagazine',
  'meadow\nwedding',
  'cinder\nphotographer',
  'juniper\narchitect'
];
// Wait for Welcome to measure the grid and for the cover we're about to hover to be on screen.
await eventually(async () => {
  const leading = await showcase.evaluateAll((els) => els.map((el) => el.getAttribute('data-design')));
  assert.ok(leading.length >= 3, 'a row of designs leads the first run');
  assert.deepEqual(leading, featured.slice(0, leading.length), 'the featured designs lead, in their order');
  assert.ok(await showcase.nth(1).evaluate((el) => el.querySelector('.kit-cover img')?.naturalWidth));
}, 30000);
await win.screenshot({ path: join(SHOTS, 'welcome-showcase.png') });
const welcomeKey = await showcase.nth(1).getAttribute('data-design');
const welcomeName = await showcase.nth(1).locator('strong').innerText();
step('hovering the caption on Home browses just this design, and what it and the stage fetched is drawn again without fetching');
await win.emulateMedia({ reducedMotion: 'no-preference' });
assert.equal(await win.locator('.kit-flick').count(), 0);
await showcase.nth(1).locator('.design-copy').hover();
await assertFlicking(showcase.nth(1));
assert.equal(await win.locator('.kit-flick').count(), 1);
await showcase.nth(1).click();
await themes.getByRole('heading', { name: welcomeName, level: 3 }).waitFor();
const stageWhole = themes.locator('.kit-stage-full:not([aria-hidden])');
await stageWhole.waitFor();
// A card is filled by a smaller copy than the stage (#5652), so each fetched its own.
// The fixture serves each request from disk. Removing this picture in every size it comes in means that from here on
// the card and the stage can only draw it from what the editor holds.
const home = await win.evaluate(async () => {
  const catalogue = await window.builder.app.themeCatalogue();
  const offers = catalogue.themes.find((t) => t.id === 'harbor').releases[0].offers;
  const { renders } = await window.builder.app.cataloguePreviews(offers.previews.sha256);
  const render = renders.find((r) => r.kit === 'restaurant' && r.page === 'home' && r.viewport === 'desktop');
  return [render, ...render.sizes].map((s) => s.sha256);
});
for (const sha256 of home) unlinkSync(join(fixture, 'images', sha256));
assert.equal(await themes.getAttribute('data-step'), 'preview', 'it opens on the design’s preview');
assert.equal(await win.locator('.welcome-side').isVisible(), true, 'beside the rail, which stays');
assert.equal(await themes.getByRole('button', { name: 'Back to Home' }).count(), 1, 'Back says it goes Home');
// In a narrower pane the related designs are folded under the stage.
const details = themes.getByRole('button', { name: 'Design details' });
if (await details.isVisible()) await details.click();
const bakery = themes.locator('.np-more-card', { hasText: 'Bakery' });
await bakery.hover();
await assertFlicking(bakery);
assert.equal(
  await themes.getByRole('heading', { name: welcomeName, level: 3 }).count(),
  1,
  'hovering a related design leaves the stage alone'
);
await win.mouse.move(10, 200);
await bakery.locator('.kit-flick').waitFor({ state: 'detached' });
// Escape goes back to where it was opened: Home, on the design.
await win.keyboard.press('Escape');
await themes.waitFor({ state: 'detached' });
await eventually(async () =>
  assert.equal(
    await win.evaluate(() => document.activeElement?.closest('.welcome-design')?.getAttribute('data-design') ?? null),
    welcomeKey,
    'focus is back on the design on Welcome'
  )
);
// Browsed and opened again, with none of its files left to fetch.
const gone = await win.evaluate((all) => Promise.all(all.map((sha256) => window.builder.app.catalogueImage(sha256))), home);
assert.ok(
  gone.every((g) => g.state !== 'ready'),
  'no size of the page can be fetched any more'
);
await showcase.nth(1).locator('.design-copy').hover();
await assertFlicking(showcase.nth(1));
await showcase.nth(1).click();
await stageWhole.waitFor();
await win.mouse.move(10, 200);
await win.keyboard.press('Escape');
await themes.waitFor({ state: 'detached' });

step('Welcome’s rail opens Browse themes in the pane, the rail kept beside it');
const browse = win.locator('.welcome-side').getByRole('button', { name: 'Browse themes', exact: true });
await browse.click();
await themes.waitFor();
assert.equal(await browse.getAttribute('aria-current'), 'page', 'the rail says Themes is on show');
const side = await win.locator('.welcome-side').boundingBox();
const view = await themes.boundingBox();
assert.ok(view.x >= side.x + side.width - 1, 'it sits in the pane, beside the rail');
await eventually(async () =>
  assert.equal(
    await win.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    'Search theme designs',
    'it opens on the search'
  )
);
// The installed theme's designs, and the catalogue's, which download their theme when a site is made from them.
await eventually(async () => assert.ok((await cards.count()) >= 30, 'the catalogue’s designs are listed'), 30000);
const installedCard = cards.filter({ has: win.locator('.badge', { hasText: 'Installed' }) }).first();
// A catalogue design carries no badge of its own (#5152): it is the one that isn't marked Installed.
const catalogueCard = cards.filter({ hasNot: win.locator('.badge', { hasText: 'Installed' }) }).first();
assert.ok((await installedCard.count()) === 1, 'an installed design is listed');
assert.ok((await catalogueCard.count()) === 1, 'a design from the catalogue is listed');
await win.screenshot({ path: join(SHOTS, 'themes-view-gallery.png') });

step('Downloads lists installed themes and those to save, and the gallery follows the connection');
// The Installed badges are intentionally hidden once every visible design is installed.
const keys = (rows) => rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-design')).sort());
const installedKeys = await keys(cards.filter({ has: win.locator('.badge', { hasText: 'Installed' }) }));
await themes.getByRole('button', { name: 'Manage themes' }).click();
await win.getByRole('menuitem', { name: 'Downloads…' }).click();
const settings = win.getByRole('dialog', { name: 'App settings' });
await settings.getByRole('tab', { name: 'Downloads', selected: true }).waitFor();
await settings.getByText('Installed on this computer.', { exact: false }).first().waitFor();
await settings.getByRole('button', { name: 'Download Atlas' }).waitFor();
// The packaged app carries the tools. A build from source can prepare them here before the first project.
if ((await win.evaluate(() => window.builder.projects.websiteTools())) !== 'local')
  await settings.getByRole('button', { name: 'Download Website tools', exact: true }).click();
await settings.getByText('Ready to start a site offline').waitFor({ timeout: 150000 });
const search = settings.getByRole('searchbox', { name: 'Search themes to download' });
await search.fill('Conference');
assert.equal(await settings.getByRole('button', { name: 'Download Atlas' }).count(), 1, 'a design finds its theme');
assert.equal(await settings.getByRole('button', { name: 'Download Harbor' }).count(), 0);
await search.clear();
await settings.getByRole('button', { name: 'Download Harbor' }).waitFor();
const fonts = settings.getByRole('button', { name: 'Choose fonts…' });
assert.equal(await fonts.isEnabled(), true);
await win.context().setOffline(true);
await settings.getByText(/You’re offline/).waitFor();
assert.equal(await fonts.count(), 0, 'new online fonts wait for the internet');
await settings.getByRole('button', { name: 'Browse fonts…' }).click();
const library = win.getByRole('dialog', { name: 'Font library' });
await library.getByRole('radio', { name: 'Included', checked: true }).waitFor();
assert.equal(await library.getByRole('radio', { name: 'All of Fontsource' }).isDisabled(), true);
await library.getByRole('button', { name: 'Done' }).click();
await library.waitFor({ state: 'detached' });
assert.equal(await settings.getByRole('button', { name: 'Download Atlas' }).count(), 0);
await settings.getByRole('button', { name: 'Manage themes' }).click();
await settings.getByRole('tab', { name: 'Themes', selected: true }).waitFor();
await settings.getByRole('button', { name: 'Close', exact: true }).last().click();
await settings.waitFor({ state: 'detached' });
const local = themes.getByRole('button', { name: 'On this computer' });
await eventually(async () => assert.equal(await local.getAttribute('aria-pressed'), 'true'));
assert.deepEqual(await keys(cards), installedKeys, 'offline browsing starts with all and only installed designs');
await win.context().setOffline(false);
await eventually(async () => assert.equal(await catalogueCard.count(), 1, 'online designs return without reopening the gallery'));
await local.click();
await eventually(async () => assert.deepEqual(await keys(cards), installedKeys, 'the local filter also works on a slow connection'));
await local.click();
await eventually(async () => assert.equal(await catalogueCard.count(), 1));

step('a design from the catalogue opens its preview, and Back returns to its card');
const catalogueKey = await catalogueCard.getAttribute('data-design');
const catalogueName = await catalogueCard.locator('strong').innerText();
await catalogueCard.click();
await themes.getByRole('heading', { name: catalogueName, level: 3 }).waitFor();
assert.equal(await win.locator('.themes-view').getAttribute('data-step'), 'preview');
assert.equal(
  await // Beside the design's details where the pane is roomy, under its name where it is not.
  themes.getByText(/(Not installed yet: it downloads|theme downloads).* when you create your site/).count(),
  1,
  'it says its theme is downloaded when a site is made'
);
await win.screenshot({ path: join(SHOTS, 'themes-view-preview.png') });
await themes.getByRole('button', { name: 'Back to themes' }).click();
await eventually(async () => assert.equal(await focusedDesign(), catalogueKey, 'focus is back on its card'));

step('a design rendered whole is shown on a stage, its page scrolled under a bar that stays, its pages and devices by keyboard');
const rendered = cards.filter({ has: win.locator('strong', { hasText: /^Garden club$/ }) });
const renderedKey = await rendered.getAttribute('data-design');
await rendered.locator('.kit-cover').hover();
await assertFlicking(rendered);
await win.emulateMedia({ reducedMotion: 'reduce' });
await rendered.locator('.kit-flick').waitFor({ state: 'detached' });
await win.mouse.move(10, 200);
await rendered.hover();
assert.equal(await rendered.locator('.kit-flick').count(), 0, 'reduced motion leaves the cover still');
await win.emulateMedia({ reducedMotion: 'no-preference' });
await rendered.click();
await themes.getByRole('heading', { name: 'Garden club', level: 3 }).waitFor();
const bar = themes.locator('.np-stage-bar');
// The page on show: another is readied out of sight in a layer of its own until it is drawn.
const onShow = themes.locator('.kit-stage-layer:not([data-hidden])');
const pane = onShow.locator('.kit-stage-pane');
// The whole of Home, fetched from the catalogue and checked against its index, drawn as wide as the room allows.
await onShow.locator('.kit-stage-full').waitFor({ timeout: 30000 });
assert.equal(await pane.getAttribute('data-mode'), 'scroll', 'the page scrolls in its pane');
const whole = await pane.evaluate((el) => ({
  scrolls: el.scrollHeight > el.clientHeight,
  width: el.getBoundingClientRect().width,
  stageWidth: el.closest('.kit-stage-layer').getBoundingClientRect().width
}));
assert.ok(whole.scrolls, 'the whole page is taller than the window');
assert.ok(whole.width > whole.stageWidth * 0.8, 'the page takes the stage’s width beside the design details');
// Settled: the rest of the page faded in under its cover (#5519).
await onShow.locator('.kit-stage-sheet:not([data-fading]) > .kit-stage-full').waitFor();
await win.screenshot({ path: join(SHOTS, 'themes-view-stage.png') });
const barTop = (await bar.boundingBox()).y;
await pane.evaluate((el) => el.scrollTo(0, el.scrollHeight));
await eventually(async () => assert.ok((await pane.evaluate((el) => el.scrollTop)) > 0, 'scrolled to its foot'));
assert.equal((await bar.boundingBox()).y, barTop, 'the bar stays where it was, over the page');
// Another page, from the switcher, by keyboard.
const pages = bar.getByRole('combobox', { name: 'Page' });
await pages.focus();
await pages.selectOption({ label: 'Events' });
// Home stays on show until Events is drawn, then Events alone.
await onShow.locator('.kit-stage-full[alt*="Events" i]').waitFor({ timeout: 30000 });
await eventually(async () => assert.equal(await themes.locator('.kit-stage-layer').count(), 1, 'Events alone is on the stage'));
// The device, by keyboard: Tab to the toggle, the arrows to Phone, then side by side.
await win.keyboard.press('Tab');
// Its name, in words on a wide bar and on its icon's label on a compact one.
await eventually(async () =>
  assert.equal(
    await win.evaluate(() => document.activeElement?.textContent || document.activeElement?.getAttribute('aria-label')),
    'Desktop'
  )
);
await win.keyboard.press('ArrowRight');
await eventually(async () => assert.equal(await pane.getAttribute('data-viewport'), 'phone', 'on a phone'));
await win.keyboard.press('ArrowRight');
await eventually(async () => assert.equal(await pane.count(), 2, 'on both, side by side'));
await win.screenshot({ path: join(SHOTS, 'themes-view-stage-both.png') });
// A tooltip the keyboard opened on the device takes the first Escape (#4594); the next steps back to the card.
const tip = win.locator('[role="tooltip"]');
if ((await tip.count()) > 0) {
  await win.keyboard.press('Escape');
  await tip.first().waitFor({ state: 'detached' });
}
await win.keyboard.press('Escape');
await eventually(async () => assert.equal(await focusedDesign(), renderedKey, 'Escape returns to its card'));

step('an installed design starts a project on New project’s naming step');
const installedName = await installedCard.locator('strong').innerText();
await installedCard.click();
await themes.getByRole('heading', { name: installedName, level: 3 }).waitFor();
await themes.getByRole('button', { name: `Start with ${installedName}` }).click();
const newProject = win.getByRole('dialog', { name: 'New project' });
await newProject.waitFor();
assert.equal(await newProject.getByText('Step 2 of 2: Name your site').count(), 1, 'it opens on naming the site');
// Once it is checked to be still on offer, the design chosen is summed up above the name.
await newProject.locator('.np-summary-name', { hasText: installedName }).waitFor({ timeout: 30000 });
// Back returns to the preview it came from.
await newProject.getByRole('button', { name: 'Back', exact: true }).click();
await newProject.waitFor({ state: 'detached' });
await themes.getByRole('heading', { name: installedName, level: 3 }).waitFor();
step('losing the connection in an installed preview leaves the prepared design ready to create');
// Keep loopback working for the local preview server. setOffline(true) also cuts Chromium off from localhost.
const connection = await win.context().newCDPSession(win);
await connection.send('Network.enable');
await connection.send('Network.overrideNetworkState', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
await eventually(async () => assert.equal(await win.evaluate(() => navigator.onLine), false));
await themes.getByRole('button', { name: `Start with ${installedName}` }).click();
await newProject.waitFor();
await newProject.getByLabel('Site name').fill('Harbour Rooms');
await newProject.getByRole('button', { name: 'Create project' }).click();
await win.waitForSelector('.editor', { timeout: 180000 });
await themes.waitFor({ state: 'detached', timeout: 60000 });
assert.equal(await win.getByRole('dialog').count(), 0, 'the view went with New project');
await connection.send('Network.overrideNetworkState', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
await connection.detach();

step('File → Browse Themes opens it over the open project, and closing it leaves the project as it was');
// The window's title names the open project.
const before = await win.title();
assert.match(before, /Harbour Rooms/, 'the new project is the one open');
await chooseMenu(app, ['File', 'Browse Themes']);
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

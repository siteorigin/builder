// The Components tab in the left rail, against the real app (#3469): in a Business starter it lists the theme's
// components the site uses and the author's own, each found by search, with how far it reaches. Opening a card (#3470)
// opens the author's own in Component Studio with the list still beside it, and Done comes back to the same card; a
// theme component the site hasn't placed opens on its own over the canvas, read-only and live, and Insert here puts it
// on the page. Edit with AI on a card of the author's own opens it in Component Studio with the composer focused and its
// reach on the chip, and the studio's band does the same, keeping what is written (#3471), with no provider call. The
// command menu opens the tab too, and locking the design (Content mode) while it is open takes it away with Insert, back
// to Pages.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MOD, createProject, eventually, launch, scratch, step } from './harness.mjs';

const { WORK, cleanup } = scratch('components-view');
const { app, win, errors } = await launch(WORK);
await createProject(win, { name: 'Harbour Works', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });

const snapshot = () => win.evaluate(async () => (await window.builder.project.snapshot()).state);
const apply = (operations, label) =>
  win.evaluate(
    async ([operations, label]) => {
      const r = await window.builder.project.apply({ operations, label });
      if (!r.ok) throw new Error(`${label}: ${r.error?.message}`);
      return r.results;
    },
    [operations, label]
  );
const rail = (name) => win.getByRole('toolbar', { name: 'Panels' }).getByRole('button', { name, exact: true });
const panel = win.locator('.side-panel-view:not([hidden]) .components-panel');
// A group's list, or its lists: the theme group lists what the site has and each catalogue category apart ("Theme components: On this site").
const group = (name) =>
  panel
    .locator('.cmp-group')
    .filter({ has: win.locator('.cmp-group-label', { hasText: new RegExp(`^${name}$`) }) })
    .getByRole('list');
const card = (list, name) => group(list).locator('.cmp-card', { has: win.locator('strong', { hasText: new RegExp(`^${name}$`) }) });
const search = panel.getByRole('searchbox', { name: 'Search components' });

step('the Components tab sits beside Insert and Assets, and lists the theme’s components the site uses');
const tools = await win
  .getByRole('group', { name: 'Page tools', exact: true })
  .getByRole('button')
  .evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')));
assert.deepEqual(tools, ['Pages', 'Layers', 'Insert', 'Components', 'Assets'], 'the rail’s page tools');
await rail('Components').click();
await panel.waitFor();
const st = await snapshot();
const homeId = st.site.homePageId;
// A theme component placed on Home, as the starter placed it.
const placed = new Set(
  Object.values(st.pages[homeId].nodes)
    .filter((n) => n.kind === 'instance')
    .map((n) => n.definitionId)
);
const themeDef = Object.values(st.components).find((d) => d.owner === 'theme' && d.category !== 'shell' && placed.has(d.id));
assert.ok(themeDef, 'the starter places a theme component on Home');
await search.fill(themeDef.name);
await card('Theme components', themeDef.name).waitFor();
assert.match(
  await card('Theme components', themeDef.name).locator('.cmp-reach').textContent(),
  /^(On \d+ pages?|On every page|\d+ placements,? on (\d+ pages?|every page))$/,
  'its reach line'
);
// The rest of the theme's catalogue is listed after it, a category at a time, each closed until opened.
await search.fill('');
const categories = panel.locator('.cmp-group[data-group="theme"] .cmp-section-toggle');
assert.ok((await categories.count()) > 0, 'the theme’s catalogue is listed by category');
assert.equal(await group('Theme components').locator('.cmp-card[data-source="catalog"]').count(), 0, 'its categories start closed');
await categories.first().click();
await eventually(async () =>
  assert.ok(
    (await group('Theme components').locator('.cmp-card[data-source="catalog"]').count()) > 0,
    'a category opened lists its components'
  )
);
await categories.first().click();
assert.ok((await group('Header and footer').locator('.cmp-card').count()) > 0, 'the header and footer are listed');

step('a component of the author’s own is listed under Your components, and opens in Component Studio beside the list');
// None of the author's own yet: the tab offers to make one.
await panel
  .locator('.cmp-group[data-group="own"] .cmp-empty')
  .getByRole('button', { name: /^(Start blank|New component)$/ })
  .waitFor();
// A section selected in Layers stays selected here, where the empty group offers to make a component of it (#4160).
// Not the first, so what is made is seen to be the one selected.
const sectionId = st.pages[homeId].rootIds[1];
await rail('Layers').click();
await win.locator(`.layers-tree [data-node="${sectionId}"]`).click();
await rail('Components').click();
await panel.getByRole('button', { name: 'Create from selection…' }).click();
const dialog = win.getByRole('dialog');
await dialog.getByLabel('Component name').fill('Harbour band');
await dialog.getByRole('button', { name: 'Create component', exact: true }).click();
await dialog.waitFor({ state: 'detached' });
assert.ok(!(await snapshot()).pages[homeId].rootIds.includes(sectionId), 'the selected section is what became the component');
await search.fill('harbour band');
const mine = card('Your components', 'Harbour band');
await mine.waitFor();
assert.equal(await mine.locator('.cmp-reach').textContent(), 'On 1 page', 'its reach line');
await mine.click();
const done = win.locator('.mode-band-done');
await done.waitFor();
await eventually(async () => assert.equal(await mine.getAttribute('aria-pressed'), 'true', 'its card stays chosen beside the studio'));
assert.equal(await rail('Components').getAttribute('aria-pressed'), 'true', 'the Components tab stays open');
await eventually(async () =>
  assert.match(
    (await win.locator('.frame-wrap iframe').first().getAttribute('src')) ?? '',
    /\/__siteorigin\/component\//,
    'the canvas shows the component on its own'
  )
);
await done.click();
await eventually(async () => assert.equal(await win.locator('.mode-band-done').count(), 0, 'the studio is left'));
await eventually(async () =>
  assert.equal(
    await win.evaluate(() => document.activeElement?.closest('.cmp-card')?.querySelector('strong')?.textContent ?? null),
    'Harbour band',
    'focus is back on its card'
  )
);

step('a theme component the site hasn’t placed opens on its own, read-only, and Insert here puts it on the page');
await search.fill('');
await panel.locator('.cmp-group[data-group="theme"] .cmp-section-toggle').first().click();
const catalogueCard = group('Theme components').locator('.cmp-card[data-source="catalog"]').first();
const catalogueKey = await catalogueCard.getAttribute('data-key');
const catalogueName = await catalogueCard.locator('strong').textContent();
const catalogueId = catalogueKey.slice('theme:'.length);
await catalogueCard.click();
const preview = win.getByTestId('component-preview');
await preview.waitFor();
assert.equal(await preview.getByRole('heading', { level: 2 }).textContent(), catalogueName, 'the preview names it');
assert.equal(await preview.locator('.cmp-preview-kind').textContent(), 'Read-only preview of a theme component');
assert.equal(await preview.locator('.cmp-preview-where').textContent(), 'Not on this site yet');
// Live: its isolated preview loads at the editor's width, and the page under it is out of reach.
await eventually(
  async () =>
    assert.match((await preview.locator('iframe').getAttribute('src')) ?? '', /\/__siteorigin\/component\//, 'its live preview loads'),
  30000
);
await eventually(async () => assert.equal(await preview.locator('.cmp-preview-state').count(), 0, 'and shows'), 30000);
assert.equal(await win.locator('.canvas-scroll').getAttribute('inert'), '', 'the canvas under it is out of reach');
const homeNodes = async () => {
  const now = await snapshot();
  return Object.values(now.pages[now.site.homePageId].nodes);
};
const placedBefore = (await homeNodes()).filter((n) => n.kind === 'instance' && n.definitionId === catalogueId).length;
await preview.locator('[data-preview-insert]').click();
await eventually(async () => assert.equal(await preview.count(), 0, 'the preview goes once it lands'));
await eventually(async () =>
  assert.equal(
    (await homeNodes()).filter((n) => n.kind === 'instance' && n.definitionId === catalogueId).length,
    placedBefore + 1,
    'it is placed on Home'
  )
);
const installed = await snapshot();
assert.equal(installed.components[catalogueId]?.owner, 'theme', 'the theme component is installed, read-only');
// Its card now reads as the theme component the site uses, and is still the one chosen.
await eventually(async () =>
  assert.equal(
    await panel.locator(`.cmp-card[data-key="def:${catalogueId}"]`).getAttribute('aria-pressed'),
    'true',
    'its card stays chosen'
  )
);

step('opening another card lets the preview go, and so does closing the tab');
await panel.locator(`.cmp-card[data-key="def:${catalogueId}"]`).click();
await preview.waitFor();
await win.keyboard.press('Escape');
await eventually(async () => assert.equal(await preview.count(), 0, 'Escape closes it'));
await eventually(async () =>
  assert.equal(
    await win.evaluate(() => document.activeElement?.getAttribute('data-key') ?? null),
    `def:${catalogueId}`,
    'focus is back on its card'
  )
);
// From inside the live frame too: the key is forwarded by the main process.
await panel.locator(`.cmp-card[data-key="def:${catalogueId}"]`).click();
await preview.waitFor();
await eventually(async () => assert.equal(await preview.locator('.cmp-preview-state').count(), 0, 'its live preview shows'), 30000);
await preview.locator('iframe').click({ position: { x: 20, y: 20 } });
await eventually(async () =>
  assert.equal(await win.evaluate(() => document.activeElement?.tagName), 'IFRAME', 'focus is in the live frame')
);
// Pressed at the main process, as a real key press reaches the forwarder (injected page input never does), in the
// editor's own window (a thumbnail being photographed has a window of its own).
await app.evaluate(({ BrowserWindow }, url) => {
  const wc = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL() === url).webContents;
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
}, win.url());
await eventually(async () => assert.equal(await preview.count(), 0, 'Escape from inside the frame closes it'));
await panel.locator(`.cmp-card[data-key="def:${catalogueId}"]`).click();
await preview.waitFor();
await rail('Layers').click();
await eventually(async () => assert.equal(await preview.count(), 0, 'closing the tab lets it go'));
await rail('Components').click();
await panel.waitFor();
assert.equal(await preview.count(), 0, 'and opening the tab again does not bring it back');

step('Edit with AI on the card opens the component in Component Studio, the composer focused and its reach on the chip');
// The tab is shown already: its rail button would hide it.
if ((await rail('Components').getAttribute('aria-pressed')) !== 'true') await rail('Components').click();
await panel.waitFor();
await search.fill('harbour band');
await mine.waitFor();
const composer = win.getByRole('textbox', { name: 'Message' });
const chip = win.locator('.composer .composer-target .scope-chip');
await mine.hover();
await panel.getByRole('button', { name: 'Edit Harbour band with AI', exact: true }).click();
const band = win.getByRole('region', { name: 'Harbour band in Component Studio' });
await band.waitFor();
await composer.waitFor();
await eventually(async () => assert.equal(await composer.evaluate((el) => el === document.activeElement), true, 'the composer has focus'));
await eventually(async () =>
  assert.match(await chip.getAttribute('aria-label'), /: Harbour band, 1 placement on 1 page$/, 'the chip says how far a change reaches')
);
const mode = win.locator('.composer .composer-mode');
assert.equal(await mode.getAttribute('aria-label'), 'What your next message does: Edit', 'the chat is in Edit');

step('Edit with AI in the studio’s band, from Ask, goes back to Edit on the whole component, keeping the draft');
await composer.fill('Make it warmer');
await mode.click();
await win.getByRole('menuitemradio', { name: /^Ask/ }).click();
await eventually(async () => assert.equal(await mode.getAttribute('aria-label'), 'What your next message does: Ask, a read-only question'));
await band.getByRole('button', { name: 'Edit with AI', exact: true }).click();
await eventually(async () => assert.equal(await composer.evaluate((el) => el === document.activeElement), true, 'the composer has focus'));
assert.equal(await composer.inputValue(), 'Make it warmer', 'the draft is kept');
assert.equal(await mode.getAttribute('aria-label'), 'What your next message does: Edit', 'back in Edit');
assert.match(await chip.getAttribute('aria-label'), /: Harbour band, 1 placement on 1 page$/, 'about the whole component');
await composer.fill('');
await band.getByRole('button', { name: 'Done editing', exact: true }).click();
await eventually(async () => assert.equal(await win.locator('.mode-band').count(), 0, 'the studio is closed'));

step('the command menu shows the Components panel');
await rail('Pages').click();
await win.keyboard.press(`${MOD}+K`);
await win.locator('.cmdk').waitFor();
await win.keyboard.type('show the components panel');
await win.locator('[role="option"]', { hasText: 'Show the Components panel' }).first().click();
await panel.waitFor();
assert.equal(await rail('Components').getAttribute('aria-pressed'), 'true', 'the Components tab is open');

step('locking the design with Components open goes back to Pages, and the rail leaves Components out');
const opening = await win.evaluate(async () => (await window.builder.project.snapshot()).workspaceKey);
const locked = await win.evaluate((key) => window.builder.project.setEditingMode(key, 'content'), opening);
assert.equal(locked.ok, true, 'the design is locked');
await eventually(async () => assert.equal(await rail('Components').count(), 0, 'no Components tab in Content mode'));
await eventually(async () => assert.equal(await rail('Pages').getAttribute('aria-pressed'), 'true', 'Pages takes its place'));
assert.equal(await rail('Insert').count(), 0, 'nor Insert');

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\ncomponents-view: passed');

// The Components tab in the left rail, against the real app (#3469): in a Business starter it lists the theme's
// components the site uses and the author's own, each found by search, with how far it reaches; selecting a card
// selects it there and leaves the page and the editor's mode alone. Edit with AI on a card of the author's own opens it
// in Component Studio with the composer focused and its reach on the chip, and the studio's band does the same, keeping
// what is written (#3471), with no provider call. The command menu opens the tab too, and locking the design (Content
// mode) while it is open takes it away with Insert, back to Pages.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MOD, createProject, eventually, launch, scratch, step } from './harness.mjs';

const { WORK, cleanup } = scratch('components-view');
const { app, win, errors } = await launch(WORK);
await createProject(win, { name: 'Harbour Works', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });

const snapshot = () => win.evaluate(async () => (await window.builder.project.snapshot()).state);
const apply = (operations, label) =>
  win.evaluate(async ([operations, label]) => {
    const r = await window.builder.project.apply({ operations, label });
    if (!r.ok) throw new Error(`${label}: ${r.error?.message}`);
    return r.results;
  }, [operations, label]);
const rail = (name) => win.getByRole('toolbar', { name: 'Panels' }).getByRole('button', { name, exact: true });
const panel = win.locator('.side-panel-view:not([hidden]) .components-panel');
const group = (name) => panel.getByRole('list', { name, exact: true });
const card = (list, name) => group(list).locator('.cmp-card', { has: win.locator('strong', { hasText: new RegExp(`^${name}$`) }) });
const search = panel.getByRole('searchbox', { name: 'Search components' });

step('the Components tab sits beside Insert and Assets, and lists the theme’s components the site uses');
const tools = await win.getByRole('group', { name: 'Page tools', exact: true }).getByRole('button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')));
assert.deepEqual(tools, ['Pages', 'Layers', 'Insert', 'Components', 'Assets'], 'the rail’s page tools');
await rail('Components').click();
await panel.waitFor();
const st = await snapshot();
const homeId = st.site.homePageId;
// A theme component placed on Home, as the starter placed it.
const placed = new Set(Object.values(st.pages[homeId].nodes).filter((n) => n.kind === 'instance').map((n) => n.definitionId));
const themeDef = Object.values(st.components).find((d) => d.owner === 'theme' && d.category !== 'shell' && placed.has(d.id));
assert.ok(themeDef, 'the starter places a theme component on Home');
await search.fill(themeDef.name);
await card('Theme components', themeDef.name).waitFor();
assert.match(await card('Theme components', themeDef.name).locator('.cmp-reach').textContent(), /placements? on \d+ pages?|shown on every page/, 'its reach line');
// The rest of the theme's catalogue is listed with it.
await search.fill('');
assert.ok((await group('Theme components').locator('.cmp-card[data-source="catalog"]').count()) > 0, 'the theme’s catalogue is listed');
assert.ok((await group('Header and footer').locator('.cmp-card').count()) > 0, 'the header and footer are listed');

step('a component of the author’s own is listed under Your components, and selecting it changes nothing else');
// None of the author's own yet: the tab offers to make one.
await panel.locator('.cmp-group[data-group="own"] .cmp-empty').getByRole('button', { name: 'New component' }).waitFor();
const section = Object.values(st.pages[homeId].nodes).find((n) => n.kind === 'instance' && st.pages[homeId].rootIds.includes(n.id));
const [made] = await apply([{ type: 'component.createFromNode', owner: { kind: 'page', id: homeId }, nodeId: section.id, name: 'Harbour band' }], 'Create component Harbour band');
assert.ok(made.definitionId, 'the component is made');
await search.fill('harbour band');
const mine = card('Your components', 'Harbour band');
await mine.waitFor();
assert.equal(await mine.locator('.cmp-reach').textContent(), '1 placement on 1 page', 'its reach line');
const before = await win.evaluate(() => ({ mode: document.querySelector('.editor')?.className }));
await mine.click();
await eventually(async () => assert.equal(await mine.getAttribute('aria-pressed'), 'true', 'the card is selected'));
assert.deepEqual(await win.evaluate(() => ({ mode: document.querySelector('.editor')?.className })), before, 'the editor stays as it was');
assert.equal(await win.locator('.mode-band').count(), 0, 'nothing opens for editing');

step('Edit with AI on the card opens the component in Component Studio, the composer focused and its reach on the chip');
const composer = win.getByRole('textbox', { name: 'Message' });
const chip = win.locator('.composer .composer-target .scope-chip');
await mine.hover();
await panel.getByRole('button', { name: 'Edit Harbour band with AI', exact: true }).click();
const band = win.getByRole('region', { name: 'Harbour band in Component Studio' });
await band.waitFor();
await composer.waitFor();
await eventually(async () => assert.equal(await composer.evaluate((el) => el === document.activeElement), true, 'the composer has focus'));
await eventually(async () => assert.match(await chip.getAttribute('aria-label'), /: Harbour band · 1 placement on 1 page$/, 'the chip says how far a change reaches'));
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
assert.match(await chip.getAttribute('aria-label'), /: Harbour band · 1 placement on 1 page$/, 'about the whole component');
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

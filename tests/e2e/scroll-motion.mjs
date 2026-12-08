// Scroll motion from the Inspector (#5054), against the real app: a container picked in Layers is given Rise under
// Advanced, its distance changed, and the rise removed, each one edit that Edit → Undo takes back and Redo puts back.
// In Preview the saved rise plays: the container sits below its place as it starts to come into view and rises into
// it as the page scrolls. With an entrance of its own it is offered no rise until that entrance is cleared.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProject, eventually, launch, openInspector, scratch, step } from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('scroll-motion');
const { app, win, errors } = await launch(WORK);
const frame = await createProject(win, { name: 'Rise Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });

const snapshot = () => win.evaluate(async () => (await window.builder.project.snapshot()).state);
const history = () =>
  win.evaluate(async () => (await window.builder.project.snapshot()).history.entries.filter((e) => e.applied).map((e) => e.label));
const apply = (operations, label) =>
  win.evaluate(
    async ([operations, label]) => {
      const r = await window.builder.project.apply({ operations, label });
      if (!r.ok) throw new Error(`${label}: ${r.error?.message}`);
      return r.results;
    },
    [operations, label]
  );
/** Edit → Undo or Redo, as a click on the menu item does (no window has focus while headless; see undo.mjs). */
const menu = (id) =>
  app.evaluate(({ Menu }, id) => {
    const item = Menu.getApplicationMenu()
      .items.find((i) => i.label === 'Edit')
      ?.submenu?.items.find((i) => i.id === id);
    if (!item) throw new Error(`No ${id} item in the Edit menu`);
    item.click({}, undefined, undefined);
  }, id);
/** Undo or Redo for the project: nothing in the Inspector holds the keyboard. */
const project = async (id) => {
  await win.evaluate(() => document.activeElement?.blur?.());
  await menu(id);
};

const pageId = (await snapshot()).site.homePageId;
const owner = { kind: 'page', id: pageId };
const DEFAULT = { preset: 'rise', distance: 24, start: 0, end: 80 };
const motionOf = async (id) => (await snapshot()).pages[pageId].nodes[id].scrollMotion;
const holds = (id, want, what) => eventually(async () => assert.deepEqual(await motionOf(id), want, what), 15000);

step('a container at the foot of Home, picked in Layers');
const [{ nodeId: box }] = await apply([{ type: 'node.insert', owner, parentId: null, primitive: 'container' }], 'Insert container');
await apply([{ type: 'node.insert', owner, parentId: box, primitive: 'heading', text: 'Rising into view' }], 'Insert heading');
await frame.getByText('Rising into view', { exact: true }).waitFor();
if ((await win.locator('.rail [aria-label="Layers"]').getAttribute('aria-pressed')) !== 'true')
  await win.locator('.rail [aria-label="Layers"]').click();
const row = win.locator(`.layers-tree [data-node="${box}"]`);
await row.waitFor();
await row.click();
await openInspector(win);
const advanced = win.locator('.dock [data-section="prim-advanced"] .section-head');
if ((await advanced.getAttribute('aria-expanded')) === 'false') await advanced.click();
const inspector = win.locator('#dock-panel-inspect');
const motion = inspector.getByRole('combobox', { name: 'Scroll motion', exact: true });
const distance = inspector.getByRole('textbox', { name: 'Distance (px)', exact: true });
await motion.waitFor();

step('Rise sets the default rise in one edit, which Undo and Redo take back and put back');
let applied = (await history()).length;
await motion.selectOption('rise');
await holds(box, DEFAULT, 'the container rises by default');
assert.deepEqual((await history()).slice(applied), ['Set scroll motion for Stack on Home'], 'one edit, named for History');
await project('edit-undo');
await holds(box, undefined, 'Undo takes the rise back');
await project('edit-redo');
await holds(box, DEFAULT, 'Redo puts it back');

step('Distance is one edit, taken back and put back the same way');
applied = (await history()).length;
await distance.fill('40');
await distance.press('Enter');
await holds(box, { ...DEFAULT, distance: 40 }, 'the rise travels 40px');
assert.equal((await history()).length, applied + 1, 'one edit');
await project('edit-undo');
await holds(box, DEFAULT, 'Undo takes the distance back');
await eventually(async () => assert.equal(await distance.inputValue(), '24', 'the field shows the saved distance'));
await project('edit-redo');
await holds(box, { ...DEFAULT, distance: 40 }, 'Redo puts it back');
await win.locator('#dock-panel-inspect').screenshot({ path: join(SHOTS, 'scroll-motion-inspector.png') });

step('Preview plays the saved rise as the page scrolls');
await win.getByRole('radio', { name: 'Preview' }).first().click();
const content = await (await win.locator('.frame-box iframe').elementHandle()).contentFrame();
await eventually(
  async () =>
    assert.equal(
      await content.evaluate(() => document.readyState === 'complete' && !document.documentElement.hasAttribute('data-so-editing')),
      true,
      'the page is in Preview'
    ),
  20000
);
/** Scrolls so `progress` of the container's entry has passed (0 its top at the screen's bottom edge), then reads how far down it sits. */
const at = (progress) =>
  content.evaluate(
    async ([id, progress]) => {
      const el = document.querySelector(`.so-n-${id}`);
      const shift = () => Number((getComputedStyle(el).translate.split(' ')[1] ?? '0px').replace('px', '')) || 0;
      const top = el.getBoundingClientRect().top + scrollY - shift();
      scrollTo({ top: top - innerHeight + progress * el.offsetHeight, behavior: 'instant' });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return { animation: getComputedStyle(el).animationName, dy: shift() };
    },
    [box, progress]
  );
await eventually(async () => assert.match((await at(0.4)).animation, /rise/, 'the container has its rise'), 20000);
const early = await at(0.05);
const later = await at(0.5);
const done = await at(2);
assert.ok(early.dy > later.dy && later.dy > done.dy - 0.5, `it rises as the page scrolls (${early.dy}, ${later.dy}, ${done.dy})`);
assert.ok(early.dy > 30 && early.dy <= 40, `it starts most of its 40px below its place (${early.dy})`);
assert.ok(Math.abs(done.dy) < 0.5, `once in view it sits in its place (${done.dy})`);
await win.screenshot({ path: join(SHOTS, 'scroll-motion-preview.png') });
await win.getByRole('radio', { name: 'Edit' }).first().click();

step('None removes the rise in one edit, which Undo takes back');
await openInspector(win);
await row.click();
await motion.waitFor();
await motion.selectOption('');
await holds(box, undefined, 'the rise is removed');
await project('edit-undo');
await holds(box, { ...DEFAULT, distance: 40 }, 'Undo brings it back');
await project('edit-redo');
await holds(box, undefined, 'Redo removes it again');

step('a container with an entrance of its own is offered no rise until the entrance is cleared');
await apply([{ type: 'node.setContent', owner, nodeId: box, field: 'appear', value: 'lift' }], 'Set entrance');
await eventually(async () => assert.equal(await motion.locator('option[value="rise"]').isDisabled(), true, 'Rise is off'));
await inspector.getByRole('button', { name: 'Clear entrance', exact: true }).click();
await eventually(async () => assert.equal(await motion.locator('option[value="rise"]').isDisabled(), false, 'Rise is offered again'));
assert.equal((await snapshot()).pages[pageId].nodes[box].appear, undefined, 'the entrance is cleared');

assert.deepEqual(errors, [], 'no page errors');
await app.close();
cleanup();
console.log('scroll-motion: ok');

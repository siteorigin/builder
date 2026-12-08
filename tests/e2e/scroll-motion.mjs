// Scroll motion from the Inspector (#5054), against the real app: a container picked in Layers is given Rise under
// Advanced, its distance changed, and the rise removed, each one edit that Edit → Undo takes back and Redo puts back.
// In Preview the saved rise plays: the container sits below its place as it starts to come into view and rises into
// it as the page scrolls, and Start, Midpoint and End scroll Preview to those points of it (#5056). With an entrance of
// its own it is offered no rise until that entrance is cleared.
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
await eventually(async () => assert.equal(await distance.inputValue(), '40', 'the field shows the distance put back'));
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
/**
 * Scrolls so about `progress` of the container's entry has passed (0 its top at the screen's bottom edge, 1 its bottom),
 * then reads where the scroll actually put it and how far below its place it sits.
 */
const at = (progress) =>
  content.evaluate(
    async ([id, progress]) => {
      const el = document.querySelector(`.so-n-${id}`);
      const shift = () => {
        const t = getComputedStyle(el).translate;
        if (t === 'none') return 0;
        const m = /^(-?[\d.]+)px(?: (-?[\d.]+)px)?$/.exec(t);
        if (!m) throw new Error(`unexpected translate: ${t}`);
        return Number(m[2] ?? 0);
      };
      const place = () => el.getBoundingClientRect().top - shift();
      scrollTo({ top: place() + scrollY - innerHeight + progress * el.offsetHeight, behavior: 'instant' });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return {
        animation: getComputedStyle(el).animationName,
        distance: getComputedStyle(el).getPropertyValue('--so-rise-distance').trim(),
        reached: (innerHeight - place()) / el.offsetHeight,
        dy: shift()
      };
    },
    [box, progress]
  );
// The rise as the saved one draws it: 40px below its place until its entry starts, in place from 80% of it on.
const expected = (reached) => 40 * (1 - Math.min(1, Math.max(0, reached / 0.8)));
await content.evaluate(() => document.fonts.ready);
await eventually(async () => {
  const r = await at(0.4);
  assert.match(r.animation, /rise/, 'the container has its rise');
  assert.equal(r.distance, '40px', 'the preview has the saved distance');
}, 20000);
await eventually(async () => {
  const samples = [];
  for (const progress of [-0.5, 0.1, 0.5, 2, 0.5]) samples.push(await at(progress));
  for (const r of samples)
    assert.ok(
      Math.abs(r.dy - expected(r.reached)) < 2,
      `at ${r.reached.toFixed(2)} of its entry it sits ${r.dy}px down, not ${expected(r.reached)}`
    );
  assert.ok(samples[0].dy > 38, `before its entry it waits its whole distance down (${samples[0].dy})`);
  assert.ok(Math.abs(samples[3].dy) < 0.5, `once in view it sits in its place (${samples[3].dy})`);
  assert.ok(Math.abs(samples[4].dy - samples[2].dy) < 1, 'scrolled back up, it follows the scroll the other way');
}, 15000);
await win.screenshot({ path: join(SHOTS, 'scroll-motion-preview.png') });
await win.getByRole('radio', { name: 'Edit' }).first().click();

step('Start, Midpoint and End scroll Preview to those points of the rise, the container still selected');
await openInspector(win);
await row.click();
await motion.waitFor();
const jumpTo = (name) => inspector.getByRole('button', { name, exact: true });
const jumpSaid = () =>
  inspector
    .locator('.field', { has: win.getByRole('group', { name: 'Preview at', exact: true }) })
    .last()
    .innerText();
/** How far below its place the container sits in the page, in pixels. */
const sitsBelow = () =>
  content.evaluate((id) => {
    const t = getComputedStyle(document.querySelector(`.so-n-${id}`)).translate;
    const m = /^(-?[\d.]+)px(?: (-?[\d.]+)px)?$/.exec(t);
    return t === 'none' || !m ? 0 : Number(m[2] ?? 0);
  }, box);
for (const [name, words, below] of [
  ['Start', /At its start, it sits 40 px below its place\./, 40],
  ['Midpoint', /At its midpoint, it sits (19|20|21) px below its place\./, 20],
  ['End', /At its end, it sits in its place\./, 0]
]) {
  await jumpTo(name).click();
  await eventually(async () => assert.match(await jumpSaid(), words, `${name} says what the page shows there`), 15000);
  assert.equal(await win.getByRole('radio', { name: 'Preview' }).first().isChecked(), true, 'the canvas shows Preview');
  assert.ok(Math.abs((await sitsBelow()) - below) < 1.5, `at its ${name.toLowerCase()} the container sits ${below}px down`);
  assert.equal(await win.evaluate(() => document.activeElement?.textContent), name, `${name} keeps the keyboard focus`);
}
assert.equal(await motion.inputValue(), 'rise', 'the Inspector still shows the container');
/** Where the container's top shows in the frame, and how far the page is scrolled. */
const placed = () =>
  content.evaluate((id) => ({ top: document.querySelector(`.so-n-${id}`).getBoundingClientRect().top, y: scrollY }), box);
// Back at the midpoint, clear of the page's foot (where Edit's page, a few pixels shorter, would move it), for Edit.
await jumpTo('Midpoint').click();
await eventually(async () => assert.match(await jumpSaid(), /At its midpoint/, 'Midpoint again'), 15000);
const atMidpoint = await placed();
await win.getByRole('radio', { name: 'Edit' }).first().click();
await eventually(
  async () => assert.equal(await content.evaluate(() => document.documentElement.hasAttribute('data-so-editing')), true, 'back in Edit'),
  15000
);
await motion.waitFor();
assert.equal(await motion.inputValue(), 'rise', 'the container is still selected in Edit');
const inEdit = await placed();
assert.ok(Math.abs(inEdit.y - atMidpoint.y) < 2, `the page stays where the jump left it (${atMidpoint.y}), not ${inEdit.y}`);
await eventually(async () => assert.ok(Math.abs(await sitsBelow()) < 0.5, 'in Edit it holds still in its place'));

step('None removes the rise in one edit, which Undo takes back');
await openInspector(win);
await row.click();
await motion.waitFor();
await motion.selectOption('');
await holds(box, undefined, 'the rise is removed');
await eventually(async () => assert.equal(await motion.inputValue(), '', 'the Inspector shows no scroll motion'));
assert.equal(await distance.count(), 0, 'and no distance');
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

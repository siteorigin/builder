// The next text after a new site's first heading (#6366), at a laptop's 1440 × 900: one click typed into the heading,
// but once that edit ends, with Enter or with Done, one click on other text only selects it. The selection's toolbar
// then says how to type there, in words, until the author has begun an edit that way. The click still selects, the right
// panel stays closed and the page keeps its scale; what cannot be typed into never says so.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MOD, clickPreview, createProject, eventually, launch, previewPoint, scratch, step } from './harness.mjs';
import { inputReachesFrame } from '../unit/frame-input.ts';

const { WORK, SHOTS, cleanup } = scratch('next-text-edit');
const { app, win, errors } = await launch(WORK);
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
/** The home page's first section, as the project has it. */
const hero = async () => {
  const s = await snapshot();
  const page = s.state.pages[s.state.site.homePageId];
  return { owner: { kind: 'page', id: s.state.site.homePageId }, nodeId: page.rootIds[0], props: page.nodes[page.rootIds[0]].props };
};
const zoomLabel = () => win.locator('.zoom-btn').getAttribute('aria-label');
const hint = win.getByTestId('chip-type-hint');
const chipName = win.locator('.ov-chip .label').first();
const dock = win.locator('#editor-dock');

/** Whether all of the hint shows, not a clipped end. */
const hintWhole = () =>
  hint.evaluate((e) => {
    const r = e.getBoundingClientRect();
    const name = e.closest('.name').getBoundingClientRect();
    return r.width > 0 && r.right <= name.right + 1;
  });

/** A new Business site whose heading is rewritten from one click, the edit ended by `end`; then one click on the lead. */
async function headingThenLead(name, end, settle) {
  const frame = await createProject(win, { name, parentDir: join(WORK, 'sites'), starter: 'business' });
  const h1 = frame.locator('h1').first();
  const lead = frame.locator('[data-so-text="lead"]').first();
  await lead.waitFor();
  await eventually(async () => assert.match(await zoomLabel(), /^Zoom: fit to window, \d+%$/));
  await eventually(async () => assert.match(await win.locator('.get-started-toggle').innerText(), /0 of\s*\/?5/));
  const zoom = await zoomLabel();
  // A frame just opened can miss the one press this is about: pressed once the page takes the pointer.
  const canvas = await (await win.locator('.frame-box iframe').elementHandle()).contentFrame();
  await inputReachesFrame(win, canvas, await previewPoint(win, h1));
  await clickPreview(win, h1);
  await eventually(async () => assert.equal(await h1.getAttribute('contenteditable'), 'plaintext-only', 'the heading is being edited'));
  await win.keyboard.press(`${MOD}+a`);
  await win.keyboard.type('Waterwise gardens');
  assert.equal(await hint.count(), 0, 'nothing to say while the heading is typed in');
  await end();
  await eventually(async () => assert.equal((await hero()).props.heading, 'Waterwise gardens', 'the heading is saved'));
  await eventually(async () => assert.equal(await h1.getAttribute('contenteditable'), null, 'the edit has ended'));
  // Right away, the click may wait for the heading's save to reach the page: it says the same.
  if (settle) await win.waitForTimeout(1500);
  await clickPreview(win, lead);
  await eventually(async () => assert.equal(await chipName.innerText(), 'Supporting text', 'the click selects the paragraph'));
  await hint.waitFor();
  assert.equal(await hint.innerText(), 'Double-click text to type');
  assert.ok(await hintWhole(), 'the hint shows whole');
  assert.equal(await lead.getAttribute('contenteditable'), null, 'a click still only selects');
  assert.equal(await dock.isVisible(), false, 'the right panel stays closed');
  assert.equal(await zoomLabel(), zoom, 'the page keeps its scale');
  return { frame, h1, lead };
}

step('the heading ended with Enter: one click on the paragraph says how to type in it');
await win.waitForSelector('.welcome');
const first = await headingThenLead('Kloof Gardens', () => win.keyboard.press('Enter'), true);
await win.screenshot({ path: join(SHOTS, 'next-text-edit.png') });

step('it shows whole over a phone’s frame too');
const size = (name) => win.getByRole('radio', { name }).first().click();
await size(/^Phone/);
await win.waitForTimeout(1000);
await eventually(async () => assert.ok(await hintWhole(), 'whole over the narrow frame'));
await win.screenshot({ path: join(SHOTS, 'next-text-edit-phone.png') });
await size(/^Desktop/);
await win.waitForTimeout(1000);

step('text that cannot be typed into, and a picture, say nothing');
const { owner, nodeId } = await hero();
const setLocked = (locked) =>
  win.evaluate(
    ([operations, label]) => window.builder.project.apply({ operations }, { label }),
    [[{ type: 'node.setLocked', owner, nodeId, locked }], 'Lock']
  );
await setLocked(true);
await eventually(async () => assert.equal(await hint.count(), 0, 'locked, the paragraph no longer offers typing'));
await win.waitForTimeout(1500);
await clickPreview(win, first.lead);
await win.waitForTimeout(800);
assert.equal(await hint.count(), 0, 'nor when it is clicked');
await setLocked(false);
await win.waitForTimeout(1500);
// The picture fills the hero's other half, beside the paragraph.
const section = first.frame.locator('section', { has: first.h1 }).first();
const side = await section.evaluate((e) => ({ x: e.clientWidth * 0.75, y: e.clientHeight / 2 }));
await clickPreview(win, section, { position: side });
await eventually(async () => assert.notEqual(await chipName.innerText(), 'Supporting text', 'the picture is selected'));
assert.equal(await hint.count(), 0, 'a picture has nothing to type');

step('a double-click types there, and the lesson is over');
await clickPreview(win, first.lead);
await hint.waitFor();
const at = await previewPoint(win, first.lead);
await win.mouse.dblclick(at.x, at.y);
await eventually(async () => assert.notEqual(await first.lead.getAttribute('contenteditable'), null, 'the paragraph is being edited'));
await win.keyboard.press(`${MOD}+a`);
await win.keyboard.type('We plant gardens');
await win.locator('.ov-chip.editing').getByRole('button', { name: /Done/ }).click();
await eventually(async () => assert.equal((await hero()).props.lead, 'We plant gardens', 'the paragraph is saved'));
await win.waitForTimeout(1500);
await clickPreview(win, first.h1);
await eventually(async () => assert.equal(await chipName.innerText(), 'Heading'));
await win.waitForTimeout(500);
assert.equal(await hint.count(), 0, 'the author knows the gesture now');

step('the heading ended with Done: the same, in another new site');
const second = await headingThenLead('Harbour Lane Studio', () =>
  win.locator('.ov-chip.editing').getByRole('button', { name: /Done/ }).click()
);
await win.locator('.ov-chip').getByRole('button', { name: 'Edit text', exact: true }).click();
await eventually(async () => assert.notEqual(await second.lead.getAttribute('contenteditable'), null, 'the pencil edits it too'));
await win.keyboard.press('Escape');
await eventually(async () => assert.equal(await second.lead.getAttribute('contenteditable'), null));
await clickPreview(win, second.h1);
await eventually(async () => assert.equal(await chipName.innerText(), 'Heading'));
await win.waitForTimeout(500);
assert.equal(await hint.count(), 0, 'Edit text ends the lesson as well');

assert.deepEqual(errors, [], 'no page errors');
await app.close();
cleanup();
console.log('\nnext-text-edit: passed');

// The first edit on a new site (#4994), at a laptop's 1440 × 900: the Welcome screen promises that a click on the
// main heading puts the caret in it. The project opens with the right panel waiting for a pick (#3765), and a click on
// the heading's words begins its edit on the page, at the scale the page opened at: no panel opens to shrink it. One
// Undo takes the edit back. Get started's Rewrite the main heading selects the heading's words on the page to type over.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MOD, clickPreview, createProject, eventually, launch, scratch, step } from './harness.mjs';

const { WORK, cleanup } = scratch('first-edit');
const { app, win, errors } = await launch(WORK);
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
/** The home page's first section's heading, as the project has it. */
const savedHeading = async () => {
  const s = await snapshot();
  const page = s.state.pages[s.state.site.homePageId];
  return page.nodes[page.rootIds[0]].props.heading;
};
const zoomLabel = () => win.locator('.zoom-btn').getAttribute('aria-label');
const dock = win.locator('#editor-dock');
const count = win.locator('.get-started-toggle');

step('a new Business site at 1440 × 900');
await win.waitForSelector('.welcome');
const frame = await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business' });
const h1 = frame.locator('h1').first();
const original = await savedHeading();
assert.equal(typeof original, 'string');
await eventually(async () => assert.match(await zoomLabel(), /^Zoom: fit to window, \d+%$/));
const fit = Number((await zoomLabel()).match(/(\d+)%$/)[1]);
assert.ok(fit >= 75, `the page opens at a readable scale (${fit}%)`);
assert.equal(await dock.isVisible(), false, 'the right panel waits for a pick');
await eventually(async () => assert.match(await count.innerText(), /0 of\s*\/?5/));

step('one click on the main heading puts the caret in it, at the same scale');
await clickPreview(win, h1);
await eventually(async () => assert.equal(await h1.getAttribute('contenteditable'), 'plaintext-only', 'the heading is being edited'));
const caret = await h1.evaluate((el) => {
  const s = getSelection();
  return { inside: !!s.anchorNode && el.contains(s.anchorNode), collapsed: s.isCollapsed, focused: document.activeElement === el };
});
assert.deepEqual(caret, { inside: true, collapsed: true, focused: true }, 'a caret in the heading, where it was clicked');
assert.equal(await dock.isVisible(), false, 'no right panel opened to shrink the page');
assert.equal(await zoomLabel(), `Zoom: fit to window, ${fit}%`, 'the page keeps its scale');
await win.keyboard.press(`${MOD}+a`);
await win.keyboard.type('Rooms that work as hard as you do');
await win.keyboard.press('Enter');
await eventually(async () => assert.equal(await savedHeading(), 'Rooms that work as hard as you do', 'the heading is saved'));
await eventually(async () => assert.match(await count.innerText(), /1 of\s*\/?5/, 'Get started ticks the step'));

step('one Undo takes the edit back');
await eventually(async () => assert.equal(await h1.getAttribute('contenteditable'), null, 'the edit has ended'));
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.equal(await savedHeading(), original, 'the heading is as the starter wrote it'));
await eventually(async () => assert.match(await count.innerText(), /0 of\s*\/?5/));

step('the next press selects as any press does');
// The edit left the heading selected, so the press keeps it selected, and begins no edit of its own.
await clickPreview(win, h1);
await eventually(async () =>
  assert.equal(await win.locator('.ov-chip .label').first().innerText(), 'Heading', 'the heading stays selected')
);
await win.waitForTimeout(800);
assert.equal(await h1.getAttribute('contenteditable'), null, 'no edit begins');

step('Get started selects the heading’s words on the page, to type over');
await win.locator('.gs-step', { hasText: 'main heading' }).click();
await eventually(async () => assert.equal(await h1.getAttribute('contenteditable'), 'plaintext-only', 'the heading is being edited'));
await eventually(async () =>
  assert.equal(
    await h1.evaluate(() => getSelection().toString().replace(/\s+/g, ' ').trim()),
    original.replace(/\s+/g, ' ').trim(),
    'its words are selected'
  )
);
assert.equal(await dock.isVisible(), false, 'no right panel opened to shrink the page');
assert.equal(await zoomLabel(), `Zoom: fit to window, ${fit}%`, 'the page keeps its scale');
assert.equal(await win.locator('.get-started').isVisible(), true, 'the list stays in view');
await win.keyboard.type('Calm rooms for busy lives');
await win.keyboard.press('Enter');
await eventually(async () => assert.equal(await savedHeading(), 'Calm rooms for busy lives', 'the heading is saved'));

step('the Inspector is one click away');
await win.locator('.rail-right').getByRole('button', { name: 'Inspector', exact: true }).click();
await dock.waitFor();

step('a first insert by keyboard follows the Inspector only when it replaces Insert');
const insertTestimonials = async () => {
  await win.locator('.rail [data-rail="insert"]').click();
  const search = win.locator('.insert-search input:visible');
  await search.fill('testimonials');
  await win.locator('.insert-result.active', { hasText: /Testimonials/i }).waitFor();
  const count = async () => {
    const s = (await snapshot()).state;
    return s.pages[s.site.homePageId].rootIds.length;
  };
  const before = await count();
  await search.press('Enter');
  await eventually(async () => assert.equal(await count(), before + 1));
  return search;
};
const wide = await insertTestimonials();
assert.ok(await wide.evaluate((el) => document.activeElement === el), 'the open search stays focused for another insert');

await win.setViewportSize({ width: 920, height: 640 });
await createProject(win, { name: 'Compact Studio', parentDir: join(WORK, 'sites'), starter: 'studio' });
const compact = await insertTestimonials();
await eventually(async () => {
  assert.equal(await compact.isVisible(), false, 'the Inspector took the sidebar’s place');
  assert.ok(await win.locator('#dock-panel-inspect .section-body :focus').count(), 'the new section is ready to edit');
});

assert.deepEqual(errors, [], 'no page errors');
await app.close();
cleanup();
console.log('\nfirst-edit: passed');

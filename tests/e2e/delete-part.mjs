// Deleting one optional part of a placed section (#3356), against the real app: a hero's eyebrow from the canvas menu
// and its heading with Backspace leave the page, each one change its notice's Undo takes back, while the section stays
// with the field empty in the Inspector. A testimonial's quote is required: its menu offers no Delete, and Backspace
// says why.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { clickPreview, createProject, eventually, launch, openInspector, scratch, step } from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('delete-part');
const { app, win, errors } = await launch(WORK);
const frame = await createProject(win, { name: 'Part Studio', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });

const snapshot = () => win.evaluate(async () => (await window.builder.project.snapshot()).state);
const menu = win.getByRole('menu');
const toastFor = (text) => win.locator('.toast').filter({ hasText: text });
const pageId = (await snapshot()).site.homePageId;
const props = async (id) => (await snapshot()).pages[pageId].nodes[id].props;

step('a hero and testimonials');
await win.evaluate(async (pageId) => {
  const owner = { kind: 'page', id: pageId };
  const r = await window.builder.project.apply({
    operations: [
      {
        type: 'node.insert',
        newNodeId: 'n_hero',
        owner,
        componentId: 'hero.centered',
        props: { eyebrow: 'Kind words for rooms', heading: 'Rooms that work' }
      },
      { type: 'node.insert', newNodeId: 'n_quotes', owner, componentId: 'testimonials.grid' }
    ],
    label: 'Fill the page'
  });
  if (!r.ok) throw new Error(r.error?.message);
}, pageId);
const eyebrow = frame.getByText('Kind words for rooms', { exact: true });
const heading = frame.getByText('Rooms that work', { exact: true });
await eyebrow.waitFor();
/** Click until the selection's chip names the part: the first click takes its section, the next steps in. Never two fast enough to double-click. */
const pick = (locator, name) =>
  eventually(async () => {
    await win.waitForTimeout(700);
    await clickPreview(win, locator);
    await win.waitForTimeout(300);
    assert.match(await win.locator('.ov-chip').first().innerText(), new RegExp(name), `${name} is selected`);
  }, 30000);

step('the eyebrow goes from its menu');
await pick(eyebrow, 'Eyebrow');
await clickPreview(win, eyebrow, { button: 'right' });
await menu.getByRole('menuitem', { name: /^Delete/ }).waitFor();
await win.waitForTimeout(400);
await win.screenshot({ path: join(SHOTS, 'delete-part-menu.png') });
await menu.getByRole('menuitem', { name: /^Delete/ }).click();
await eventually(async () => assert.equal((await props('n_hero')).eyebrow, '', 'the eyebrow is empty'));
await eventually(async () => assert.equal(await frame.locator('.hero__eyebrow').count(), 0, 'and its element is off the page'));
await toastFor('Deleted Eyebrow').waitFor();
await openInspector(win);
// The section is selected, and its empty field is there to fill in again.
await eventually(async () =>
  assert.equal(
    await win.locator('.insp').getByRole('textbox', { name: 'Eyebrow', exact: true }).inputValue({ timeout: 2000 }),
    '',
    'the Inspector offers the empty field'
  )
);
await win.screenshot({ path: join(SHOTS, 'delete-part-after.png') });
await toastFor('Deleted Eyebrow').getByRole('button', { name: 'Undo' }).click();
await eyebrow.waitFor();
assert.equal((await props('n_hero')).eyebrow, 'Kind words for rooms', 'Undo brings the text back');

step('the heading goes with Backspace, and the section stays');
await pick(heading, 'Heading');
await win.keyboard.press('Backspace');
await eventually(async () => assert.equal((await props('n_hero')).heading, '', 'the heading is empty'));
await eventually(async () => assert.equal(await frame.locator('.hero__heading').count(), 0, 'and its element is off the page'));
assert.ok((await snapshot()).pages[pageId].nodes.n_hero, 'the hero stays');
await toastFor('Deleted Heading').getByRole('button', { name: 'Undo' }).click();
await heading.waitFor();

step('the Layers row’s menu deletes it, and focus goes on to the section');
await win.getByRole('button', { name: 'Layers', exact: true }).first().click();
const row = win.locator('.layers-tree [data-node="n_hero"]');
await row.waitFor();
await row.focus();
await win.keyboard.press('ArrowRight');
const part = win.locator('.layers-tree .layer-part').filter({ hasText: 'Eyebrow' }).first();
await part.click({ button: 'right' });
await menu.getByRole('menuitem', { name: /^Delete/ }).click();
await eventually(async () => assert.equal((await props('n_hero')).eyebrow, '', 'the eyebrow is empty'));
await eventually(async () =>
  assert.equal(await win.evaluate(() => document.activeElement?.getAttribute('data-node')), 'n_hero', 'the section’s row has the focus')
);
await toastFor('Deleted Eyebrow').getByRole('button', { name: 'Undo' }).click();
await eyebrow.waitFor();
await eventually(async () => assert.equal(await win.locator('.toast').count(), 0, 'no notice is left to take the next Escape'));

step('a quote is required: no Delete, and Backspace says why');
const quote = frame.locator('.testimonials__quote').nth(1);
const words = await quote.textContent();
await pick(quote, 'Quote');
await clickPreview(win, quote, { button: 'right' });
await menu.getByRole('menuitem', { name: 'Inspect' }).waitFor();
assert.equal(await menu.getByRole('menuitem', { name: /^Delete/ }).count(), 0, 'its menu offers no Delete');
await win.keyboard.press('Escape');
await menu.waitFor({ state: 'hidden' });
await win.keyboard.press('Backspace');
await toastFor('Quote is required').waitFor();
assert.equal(await quote.textContent(), words, 'the quote stays');

assert.deepEqual(errors, [], 'no page errors');
await app.close();
cleanup();
console.log('\ndelete-part: all checks passed');

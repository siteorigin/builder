// Moving from one text being edited on the canvas to another with a single press (#5297): the press saves the first
// text and puts the caret in the one pressed, where it landed, so typing (a space included) goes on there instead of
// scrolling the page. Back again the same way, then Enter ends the edit as usual.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MOD, clickPreview, createProject, eventually, launch, scratch, step } from './harness.mjs';

const { WORK, cleanup } = scratch('inline-edit-hop');
const { app, win, errors } = await launch(WORK);
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
/** The home page's first section's own words, as the project has them. */
const hero = async () => {
  const s = await snapshot();
  const page = s.state.pages[s.state.site.homePageId];
  return page.nodes[page.rootIds[0]].props;
};
/** Whether `el` is the text being edited, with the keyboard and a caret in it. */
const editing = (el) =>
  el.evaluate((e) => {
    const s = getSelection();
    return {
      editable: e.getAttribute('contenteditable') !== null,
      focused: document.activeElement === e && document.hasFocus(),
      caret: !!s.anchorNode && e.contains(s.anchorNode)
    };
  });
const typing = { editable: true, focused: true, caret: true };
const scrollTop = () => frame.locator('body').evaluate((b) => b.ownerDocument.scrollingElement.scrollTop);

step('a new Business site, its main heading edited with one press');
await win.waitForSelector('.welcome');
const frame = await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business' });
const h1 = frame.locator('h1').first();
// The supporting paragraph right under the heading, in the same section.
const lead = frame.locator('[data-so-text="lead"]').first();
await lead.waitFor();
assert.ok((await lead.innerText()).trim().length > 0, 'the heading has a paragraph under it');
await clickPreview(win, h1);
await eventually(async () => assert.deepEqual(await editing(h1), typing, 'the heading is being edited'));
await win.keyboard.press(`${MOD}+a`);
await win.keyboard.type('Rooms that work');

step('a press on the paragraph saves the heading and carries the editing there, through the heading’s update');
await clickPreview(win, lead);
await eventually(async () => assert.deepEqual(await editing(lead), typing, 'the paragraph is being edited'), 5000, 20);
assert.equal(await h1.getAttribute('contenteditable'), null, 'the heading is no longer edited');
// Typed at once, while the heading's save is still on its way to the page, which re-renders the section around it.
const top = await scrollTop();
await win.keyboard.press(`${MOD}+a`);
await win.keyboard.type('Calm rooms');
await win.keyboard.press('Space');
await win.keyboard.type('for busy lives');
await eventually(async () => assert.equal((await hero()).heading, 'Rooms that work', 'the heading is saved'));
// Long enough for the page to show the heading's save.
await win.waitForTimeout(1500);
assert.equal(await lead.innerText(), 'Calm rooms for busy lives', 'every key, Space included, typed into the paragraph');
assert.equal(await scrollTop(), top, 'Space leaves the page where it was');
assert.deepEqual(await editing(lead), typing, 'the paragraph is still being edited');
await win.keyboard.type('!');
assert.equal(await lead.innerText(), 'Calm rooms for busy lives!', 'the caret stayed at the end of what was typed');

step('a press back on the heading saves the paragraph and edits the heading again');
await clickPreview(win, h1);
await eventually(async () => assert.deepEqual(await editing(h1), typing, 'the heading is being edited'), 5000, 20);
assert.equal(await lead.getAttribute('contenteditable'), null, 'the paragraph is no longer edited');
await win.keyboard.press(`${MOD}+a`);
await win.keyboard.type('Rooms that work hard');
await eventually(async () => assert.equal((await hero()).lead, 'Calm rooms for busy lives!', 'the paragraph is saved'));
await win.waitForTimeout(1500);
assert.deepEqual(await editing(h1), typing, 'the heading is still being edited');
await win.keyboard.press('Enter');
await eventually(async () => assert.equal((await hero()).heading, 'Rooms that work hard', 'the heading is saved again'));
await eventually(async () => assert.equal(await h1.getAttribute('contenteditable'), null, 'Enter ends the edit'));

step('a press after the edit ended selects, as any press does');
await clickPreview(win, lead);
await win.waitForTimeout(800);
assert.equal(await lead.getAttribute('contenteditable'), null, 'no edit begins');

assert.deepEqual(errors, [], 'no page errors');
await app.close();
cleanup();
console.log('\ninline-edit-hop: passed');

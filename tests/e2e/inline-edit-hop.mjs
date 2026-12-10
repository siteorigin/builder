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
// The page settled at its scale, as a new site opens, so the press lands where it is aimed.
await eventually(async () => assert.match(await win.locator('.zoom-btn').getAttribute('aria-label'), /^Zoom: fit to window, \d+%$/));
await eventually(async () => assert.match(await win.locator('.get-started-toggle').innerText(), /0 of\s*\/?5/));
await clickPreview(win, h1);
await eventually(async () => assert.deepEqual(await editing(h1), typing, 'the heading is being edited'));
await win.keyboard.press(`${MOD}+a`);
await win.keyboard.type('Rooms that work');

step('a press on the paragraph saves the heading and carries the editing there, through the heading’s update');
const canvas = await (await win.locator('.frame-box iframe').elementHandle()).contentFrame();
// The page holds the heading's update until the test lets it go (Vite waits on its beforeUpdate listeners), so the
// paragraph is typed into before the update renders the section, and the paragraph with it, again.
await canvas.evaluate(async () => {
  const { createHotContext } = await import('/@vite/client');
  window.__soHeld = false;
  window.__soHold = new Promise((resolve) => (window.__soRelease = resolve));
  createHotContext('/@siteorigin-test/hold-probe').on('vite:beforeUpdate', () => {
    if (!window.__soHold) return;
    window.__soHeld = true;
    return window.__soHold;
  });
});
await clickPreview(win, lead);
await eventually(async () => assert.deepEqual(await editing(lead), typing, 'the paragraph is being edited'), 5000, 20);
assert.equal(await h1.getAttribute('contenteditable'), null, 'the heading is no longer edited');
const [collapsed, caret, length] = await lead.evaluate((e) => {
  const s = getSelection();
  const r = document.createRange();
  r.setStart(e, 0);
  r.setEnd(s.anchorNode, s.anchorOffset);
  return [s.isCollapsed, r.toString().length, e.textContent.length];
});
assert.ok(collapsed && caret > 0 && caret < length, `a caret where the paragraph was pressed (${caret} of ${length})`);
const top = await scrollTop();
await lead.evaluate((e) => (window.__soTyped = e));
await win.keyboard.press(`${MOD}+a`);
await win.keyboard.type('Calm rooms');
await win.keyboard.press('Space');
await win.keyboard.type('for busy');
let released = false;
try {
  await eventually(
    async () => assert.equal(await canvas.evaluate(() => window.__soHeld), true, 'the heading’s update reached the page, held'),
    30000
  );
} finally {
  await canvas.evaluate(() => {
    window.__soHold = null;
    window.__soRelease();
  });
  released = true;
}
assert.ok(released);
await eventually(async () =>
  assert.equal(
    await lead.evaluate((e) => window.__soTyped !== e && !window.__soTyped.isConnected),
    true,
    'the update rendered the paragraph again'
  )
);
await eventually(async () => assert.equal((await hero()).heading, 'Rooms that work', 'the heading is saved'));
assert.deepEqual(await editing(lead), typing, 'the paragraph is still being edited');
await win.keyboard.press('Space');
await win.keyboard.type('lives');
assert.equal(await lead.innerText(), 'Calm rooms for busy lives', 'every key, Space included, typed into the paragraph');
assert.equal(await scrollTop(), top, 'Space leaves the page where it was');

step('a press back on the heading saves the paragraph and edits the heading again');
await clickPreview(win, h1);
await eventually(async () => assert.deepEqual(await editing(h1), typing, 'the heading is being edited'), 5000, 20);
assert.equal(await lead.getAttribute('contenteditable'), null, 'the paragraph is no longer edited');
await win.keyboard.press(`${MOD}+a`);
await win.keyboard.type('Rooms that work hard');
await eventually(async () => assert.equal((await hero()).lead, 'Calm rooms for busy lives', 'the paragraph is saved'));
await win.waitForTimeout(1500);
assert.deepEqual(await editing(h1), typing, 'the heading is still being edited');
await win.keyboard.press('Enter');
await eventually(async () => assert.equal((await hero()).heading, 'Rooms that work hard', 'the heading is saved again'));
await eventually(async () => assert.equal(await h1.getAttribute('contenteditable'), null, 'Enter ends the edit'));
// The page shows the save before the next press, which it would otherwise hold.
await win.waitForTimeout(1500);

step('a press after the edit ended selects, as any press does');
await clickPreview(win, lead);
await win.waitForTimeout(800);
assert.equal(await lead.getAttribute('contenteditable'), null, 'no edit begins');

assert.deepEqual(errors, [], 'no page errors');
await app.close();
cleanup();
console.log('\ninline-edit-hop: passed');

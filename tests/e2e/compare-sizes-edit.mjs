// Selecting and editing from Compare sizes (#5506): a press on a size's page puts that size on the canvas, styles it,
// and selects what was pressed, outlined in every size; a double-click on text there edits it on the canvas at that
// width, and every size shows the edit once it is saved; Undo and Redo take it back and forth everywhere. The size the
// canvas shows is marked as the one being edited. In Preview, a press on a size picks nothing.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createProject, eventually, launch, MOD, openInspector, scratch, step } from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('compare-sizes-edit');
const { app, win, errors } = await launch(WORK);
const frame = await createProject(win, {
  name: 'Copper Lane Studio',
  parentDir: join(WORK, 'sites'),
  starter: 'business',
  sampleImages: false
});
const dir = join(WORK, 'sites', 'copper-lane-studio');
const pageDoc = (id) => JSON.parse(readFileSync(join(dir, `siteorigin/pages/${id}.json`), 'utf8'));

const home = await win.evaluate(async () => {
  const s = await window.builder.project.snapshot();
  const page = s.state.pages[s.state.site.homePageId];
  const hero = page.rootIds.find(
    (id) => page.nodes[id].kind === 'instance' && s.state.components[page.nodes[id].definitionId]?.name === 'Split hero'
  );
  return { pageId: page.id, hero };
});
assert.ok(home.hero, 'Business Home has a Split hero');
const savedHeading = () => pageDoc(home.pageId).nodes[home.hero].props.heading;
const original = savedHeading();
const heading = `[data-so-ctx="page:${home.pageId}"][data-so-node="${home.hero}"] [data-so-text="heading"]`;

const SIZES = ['desktop', 'tablet', 'phone'];
const card = (size) => win.locator(`.size-compare-card[data-size="${size}"]`);
const sizeFrame = (size) => win.frameLocator(`.size-compare-card[data-size="${size}"] iframe`);
const canvasWidth = () => frame.locator('html').evaluate((el) => el.ownerDocument.defaultView.innerWidth);
const sizeRadio = (name) => win.locator('.toolbar').getByRole('radio', { name, exact: true });
const inspector = win.locator('#dock-panel-inspect');
const scopeRadio = (name) => inspector.getByRole('radiogroup', { name: 'Edit styles for' }).getByRole('radio', { name, exact: true });
/** The Style section open, so its sizes show. */
async function openStyle() {
  if ((await inspector.getByRole('radiogroup', { name: 'Edit styles for' }).count()) === 0)
    await inspector.locator('[data-section="style"]').getByRole('button').first().click();
  await inspector.getByRole('radiogroup', { name: 'Edit styles for' }).waitFor();
}
/** The element the editor has selected, as the canvas says it. */
const selected = async () => JSON.parse((await win.locator('.canvas').getAttribute('data-selected-ref')) ?? 'null');
const sectionOf = (ref) => (ref ? (ref.instancePath[0] ?? ref.nodeId) : null);
/** The sizes marked as the one being edited. */
const active = () =>
  win.evaluate(() => [...document.querySelectorAll('.size-compare-card[aria-current="true"].active')].map((c) => c.dataset.size));
/**
 * Where, in the editor window, a size's page shows the first `selector` on it, `dx` page pixels in from its left: the
 * frame is laid out at its size's width and drawn scaled, so its own boxes are scaled into the card.
 */
async function pointIn(size, selector, dx = 12) {
  const box = await win.locator(`.size-compare-card[data-size="${size}"] iframe`).boundingBox();
  const inner = await sizeFrame(size)
    .locator(selector)
    .first()
    .evaluate((el, dx) => {
      const r = el.getBoundingClientRect();
      return { x: r.x + Math.min(dx, r.width / 2), y: r.y + r.height / 2, width: innerWidth };
    }, dx);
  const scale = box.width / inner.width;
  return { x: box.x + inner.x * scale, y: box.y + inner.y * scale };
}
/** Where, in the editor window, a size's page shows `word` in the first `selector` on it. */
async function wordIn(size, selector, word) {
  const box = await win.locator(`.size-compare-card[data-size="${size}"] iframe`).boundingBox();
  const inner = await sizeFrame(size)
    .locator(selector)
    .first()
    .evaluate((el, word) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const i = n.nodeValue.indexOf(word);
        if (i < 0) continue;
        const r = document.createRange();
        r.setStart(n, i);
        r.setEnd(n, i + word.length);
        const b = r.getBoundingClientRect();
        return { x: b.x + b.width / 2, y: b.y + b.height / 2, width: innerWidth };
      }
      return null;
    }, word);
  assert.ok(inner, `${size} shows “${word}”`);
  const scale = box.width / inner.width;
  return { x: box.x + inner.x * scale, y: box.y + inner.y * scale };
}
/** The heading on the canvas, in every size and in the project, once each says `text`. */
async function headingEverywhere(text, what) {
  await eventually(() => assert.equal(savedHeading(), text, `${what}: saved`));
  await eventually(
    async () => assert.equal((await frame.locator(heading).first().innerText()).trim(), text, `${what}: on the canvas`),
    20000
  );
  for (const size of SIZES)
    await eventually(
      async () => assert.equal((await sizeFrame(size).locator(heading).first().innerText()).trim(), text, `${what}: at ${size}`),
      20000
    );
}

step('open Compare sizes from Zoom’s menu: Desktop, Tablet and Phone beside the canvas');
await openInspector(win);
await win.locator('.toolbar .zoom-btn').click();
await win.getByRole('menuitemcheckbox', { name: /Compare sizes/ }).click();
await eventually(async () => assert.equal(await win.locator('.size-compare-page[data-state="ready"]').count(), 3), 60000);
for (const size of SIZES) await sizeFrame(size).locator(heading).first().waitFor({ timeout: 30000 });
assert.deepEqual(await active(), ['desktop'], 'the canvas shows Desktop, so Desktop is the size being edited');

step('a press on the hero’s heading in Phone: Phone on the canvas, styled, and the hero selected and outlined in every size');
const atPhone = await pointIn('phone', heading);
await win.mouse.click(atPhone.x, atPhone.y);
await eventually(async () => assert.equal(await canvasWidth(), 390, 'the canvas is laid out at the phone’s width'));
assert.equal(await sizeRadio('Phone').getAttribute('aria-checked'), 'true', 'the toolbar says Phone');
await eventually(async () => assert.equal(sectionOf(await selected()), home.hero, 'the hero is selected'));
await openStyle();
await eventually(async () => assert.equal(await scopeRadio('Phone').getAttribute('aria-checked'), 'true', 'Style edits Phone'));
await eventually(async () => assert.deepEqual(await active(), ['phone'], 'Phone is the size being edited, and the only one'));
for (const size of SIZES)
  await eventually(async () =>
    assert.ok((await card(size).locator('.size-compare-selected').count()) > 0, `the selection is outlined at ${size}`)
  );
await win.screenshot({ path: join(SHOTS, 'compare-sizes-picked.png') });

step('a double-click on a word of the heading in Tablet edits it on the canvas at the tablet’s width, from that word');
const pressed = original.split(/\s+/)[1].replace(/\W+$/, '');
assert.ok(pressed.length > 2, `the heading has a second word (${original})`);
const atTablet = await wordIn('tablet', heading, pressed);
await win.mouse.dblclick(atTablet.x, atTablet.y);
await eventually(async () => assert.equal(await canvasWidth(), 834, 'the canvas is laid out at the tablet’s width'));
await eventually(async () => assert.equal(await scopeRadio('Tablet').getAttribute('aria-checked'), 'true', 'Style edits Tablet'));
assert.deepEqual(await active(), ['tablet']);
const canvasHeading = frame.locator(heading).first();
await eventually(async () =>
  assert.match((await canvasHeading.getAttribute('contenteditable')) ?? '', /^(true|plaintext-only)$/, 'the heading is being edited')
);
const word = await frame.locator('html').evaluate(() => getSelection().toString());
assert.equal(word, pressed, 'the word pressed is selected, to type over');
await win.screenshot({ path: join(SHOTS, 'compare-sizes-editing.png') });
// Typed over that word alone: the rest of the heading stays.
const typed = original.replace(pressed, 'thoughtful');
await win.keyboard.insertText('thoughtful');
await win.keyboard.press('Enter');
await headingEverywhere(typed, 'the edit');
await win.screenshot({ path: join(SHOTS, 'compare-sizes-edited.png') });

step('Undo and Redo take the edit back and forth, on the canvas and in every size');
await win.keyboard.press(`${MOD}+z`);
await headingEverywhere(original, 'Undo');
await win.keyboard.press(`${MOD}+Shift+z`);
await headingEverywhere(typed, 'Redo');

step('in Preview a press on a size picks nothing, and no size is marked as being edited');
await sizeRadio('Desktop').click();
await eventually(async () => assert.equal(await canvasWidth(), 1280));
// Nothing selected: a selection made while previewing is the one Edit comes back with, so a press that picked in Preview
// would show there.
for (let i = 0; i < 3 && (await selected()); i++) {
  await win.keyboard.press('Escape');
  await new Promise((r) => setTimeout(r, 300));
}
await eventually(async () => assert.equal(await selected(), null, 'nothing is selected'));
const editRadio = win.locator('.toolbar').getByRole('radio', { name: 'Edit', exact: true });
await win.locator('.toolbar').getByRole('radio', { name: 'Preview', exact: true }).click();
await eventually(async () => assert.deepEqual(await active(), []));
// The hero's button: a press that picked in Preview would select it, or the hero, and show the phone's width.
const inPreview = await pointIn('phone', `[data-so-ctx="page:${home.pageId}"][data-so-node="${home.hero}"] a`);
await win.mouse.click(inPreview.x, inPreview.y);
await new Promise((r) => setTimeout(r, 600));
assert.equal(await canvasWidth(), 1280, 'the canvas keeps its width');
await editRadio.click();
await eventually(async () => assert.deepEqual(await active(), ['desktop']));
await new Promise((r) => setTimeout(r, 300));
assert.equal(await selected(), null, 'nothing was picked in Preview');

assert.deepEqual(errors, [], 'no page errors');
await app.close();
cleanup();
console.log('\ncompare-sizes-edit: passed');

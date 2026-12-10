// Width, height and corner handles on the canvas (#4896): a heading's measure dragged by its right edge previews on
// the page, Escape puts it back with nothing saved, and a release saves one Max width edit that one Undo takes back;
// an image's corner keeps its shape (saving its width alone) and, with Shift, snaps to 16:9 and saves its width and
// shape as one edit; a stack's bottom edge drags its min height, from the pointer and from the keyboard. No size
// handle covers another handle or the move grip. A part that declares no size or spacing has none (#4900): a Split
// hero's picture, whose Image container is what is sized, and a card's title. Content with image's picture, a code
// component's part that declares Aspect ratio alone, has a bottom edge that sets its shape and no other handle, saved
// as one edit to the placement's styles for the part.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProject, eventually, launch, scratch, step } from './harness.mjs';

const { WORK, SHOTS: OUT, cleanup } = scratch('size-handles');
const { app, win, errors } = await launch(WORK);
const frame = await createProject(win, { name: 'Size Studio', parentDir: join(WORK, 'sites'), starter: 'business' });

const ids = await win.evaluate(async () => {
  const home = (await window.builder.project.snapshot()).state.site.homePageId;
  const owner = { kind: 'page', id: home };
  const apply = async (operations, label) => {
    const r = await window.builder.project.apply({ operations }, { label });
    if (!r.ok) throw new Error(r.error?.message);
    return r.results.map((x) => x.nodeId);
  };
  const [box] = await apply([{ type: 'node.insert', owner, parentId: null, index: 0, primitive: 'container' }], 'Place a container');
  const [heading, image, stack] = await apply(
    [
      { type: 'node.insert', owner, parentId: box, index: 0, primitive: 'heading', text: 'Sized heading' },
      { type: 'node.insert', owner, parentId: box, index: 1, primitive: 'image' },
      { type: 'node.insert', owner, parentId: box, index: 2, primitive: 'stack' }
    ],
    'Fill the container'
  );
  await apply(
    [
      { type: 'node.insert', owner, parentId: stack, index: 0, primitive: 'paragraph', text: 'Inside the stack' },
      { type: 'node.setStyle', owner, nodeId: image, scope: 'base', property: 'width', value: '400px' },
      { type: 'node.setStyle', owner, nodeId: image, scope: 'base', property: 'aspectRatio', value: '4/3' },
      { type: 'node.rename', owner, nodeId: box, name: 'Size box' },
      { type: 'node.rename', owner, nodeId: heading, name: 'Lead heading' },
      { type: 'node.rename', owner, nodeId: image, name: 'Photo' },
      { type: 'node.rename', owner, nodeId: stack, name: 'Tall stack' }
    ],
    'Size the image'
  );
  return { home, box, heading, image, stack };
});

const snap = () => win.evaluate(() => window.builder.project.snapshot());
const stylesOf = (s, id) => s.state.pages[ids.home].nodes[id].styles?.base ?? {};
const applied = (s) => s.history.entries.filter((e) => e.applied).map((e) => e.id);
const landed = (after, check) =>
  eventually(async () => {
    const s = await snap();
    assert.ok(s.revision > after.revision, 'the save has landed');
    check(s);
    return s;
  }, 15000);
const previews = () => frame.locator('style[data-so-spacing]').count();
const hud = win.getByTestId('spacing-hud');
const zoom = async () => {
  const box = await win.locator('.frame-box iframe').boundingBox();
  const inner = await frame.locator('html').evaluate(() => innerWidth);
  return box.width / inner;
};
const centre = async (testId) => {
  const b = await win.getByTestId(testId).boundingBox();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
/** Press a handle and move it `dx` across and `dy` down, in page pixels, in a few steps; the mouse stays down. */
async function dragBy(testId, dx, dy = 0, { shift = false } = {}) {
  const { x, y } = await centre(testId);
  const z = await zoom();
  await win.mouse.move(x, y);
  await win.mouse.down();
  if (shift) await win.keyboard.down('Shift');
  await win.mouse.move(x + (dx * z) / 2, y + (dy * z) / 2, { steps: 6 });
  await win.mouse.move(x + dx * z, y + dy * z, { steps: 6 });
  return { x: x + dx * z, y: y + dy * z };
}
const node = (id) => frame.locator(`[data-so-node="${id}"]`).first();
const size = (id) =>
  node(id).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { width: Math.round(r.width), height: Math.round(r.height) };
  });
const undo = () => win.locator('[aria-label^="Undo"]').first().click();
/** Select a layer by name through Layers, opening the box it sits in first: a click on the page picks the outer box. */
async function selectLayer(name) {
  const tree = win.locator('[role="tree"][aria-label="Layers"]');
  const row = tree.locator('.list-item', { hasText: name }).first();
  if (!(await row.isVisible())) await tree.locator('.list-item', { hasText: 'Size box' }).first().locator('.tree-toggle').click();
  await row.click();
  await eventually(async () => assert.match(await win.locator('.ov-chip').first().innerText(), new RegExp(name)));
}
/** Run a Command Menu entry by its label. */
async function command(label) {
  await win.keyboard.press('ControlOrMeta+k');
  const menu = win.getByRole('dialog', { name: 'Command menu' });
  await menu.waitFor();
  await win.keyboard.type(label);
  await menu
    .getByRole('option', { name: new RegExp(label) })
    .first()
    .click();
  await menu.waitFor({ state: 'detached' });
}
/** Every handle on the selection, and the move grip, each covers none of the others; a size handle no Add button. */
async function apart() {
  const boxes = [];
  for (const el of await win.locator('.ov-space-handle, [data-testid="canvas-move-grip"], .ov-add').all()) {
    const b = await el.boundingBox();
    const add = (await el.getAttribute('class')).includes('ov-add');
    if (b)
      boxes.push({ id: add ? `add ${await el.getAttribute('aria-label')}` : ((await el.getAttribute('data-testid')) ?? '?'), add, ...b });
  }
  const size = (b) => b.id.startsWith('layout-size-');
  for (const [i, p] of boxes.entries())
    for (const q of boxes.slice(i + 1).filter((q) => !(p.add || q.add) || size(p) || size(q)))
      assert.ok(
        p.x + p.width <= q.x + 0.5 || q.x + q.width <= p.x + 0.5 || p.y + p.height <= q.y + 0.5 || q.y + q.height <= p.y + 0.5,
        `${p.id} and ${q.id} overlap: ${JSON.stringify([p, q])}`
      );
  return boxes.filter((b) => !b.add).map((b) => b.id);
}

try {
  step('select the heading: a max width handle on its right edge, clear of its padding, margin and move handles');
  await win.locator('.rail [aria-label="Layers"]').click();
  await node(ids.heading).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await selectLayer('Lead heading');
  await win.getByTestId('layout-size-width-right').waitFor();
  assert.ok((await apart()).includes('layout-size-width-right'));
  const startHeading = await size(ids.heading);
  const before = await snap();

  step('Escape mid-drag puts the heading back and saves nothing');
  await dragBy('layout-size-width-right', -200);
  await eventually(async () => assert.match(await hud.innerText(), /Max width\s*\d+px/));
  await eventually(async () =>
    assert.ok((await size(ids.heading)).width < startHeading.width - 150, 'the page shows the narrower heading while dragging')
  );
  await win.keyboard.press('Escape');
  await win.mouse.up();
  await eventually(async () => assert.deepEqual(await size(ids.heading), startHeading, 'the heading is back as it was'));
  assert.equal(await previews(), 0, 'no preview is left on the page');
  await win.waitForTimeout(500);
  assert.equal((await snap()).revision, before.revision, 'nothing is saved');

  step('release: one Max width edit, which one Undo takes back');
  await dragBy('layout-size-width-right', -200);
  await eventually(async () => assert.ok((await size(ids.heading)).width < startHeading.width - 150));
  await win.screenshot({ path: join(OUT, 'heading-width.png') });
  await win.mouse.up();
  const measured = await landed(before, (s) => assert.match(String(stylesOf(s, ids.heading).maxWidth), /^\d+px$/));
  assert.equal(applied(measured).length, applied(before).length + 1, 'one history entry');
  assert.match(measured.history.undoLabel, /^Set max width/);
  await eventually(async () => assert.equal(await previews(), 0, 'the preview is handed over to the saved style'), 15000);
  await undo();
  await landed(measured, (s) => assert.equal(stylesOf(s, ids.heading).maxWidth, undefined));
  await eventually(async () => assert.deepEqual(await size(ids.heading), startHeading));

  step('with the column grid shown and Snap to grid on, the right edge snaps to a column’s edge and lights it (#4901)');
  await command('Show the column grid');
  await win.getByTestId('column-grid').waitFor();
  await command('Turn on snap to grid');
  await selectLayer('Lead heading');
  await win.getByTestId('layout-size-width-right').waitFor();
  // The column edges on screen, and the heading's right edge, in window pixels.
  const colEdges = (
    await Promise.all((await win.locator('[data-testid="column-grid"] .ov-grid-col').all()).map((el) => el.boundingBox()))
  ).flatMap((b) => [b.x, b.x + b.width]);
  const frameX = (await win.locator('.frame-box iframe').boundingBox()).x;
  const z = await zoom();
  const rightEdge = async () => frameX + (await node(ids.heading).evaluate((el) => el.getBoundingClientRect().right)) * z;
  const startRight = await rightEdge();
  // A column edge well inside the heading: the edge is dragged to 5 page pixels short of it, inside the magnet.
  const target = colEdges.filter((x) => x < startRight - 150 * z).at(-1);
  assert.ok(target !== undefined, 'a column edge to snap to');
  const held = await dragBy('layout-size-width-right', (target - startRight) / z - 5);
  await eventually(async () => assert.ok(Math.abs((await rightEdge()) - target) <= 1.5 * z, 'the edge is on the column’s edge'));
  const guide = win.getByTestId('grid-guide');
  await eventually(async () => {
    const g = await guide.boundingBox();
    assert.ok(g && Math.abs(g.x + g.width / 2 - target) <= 1.5, 'the guide lights that edge');
  });
  assert.match(await hud.innerText(), /Max width\s*(\d+ cols? \(\d+ px\)|\d+px)/);
  await win.screenshot({ path: join(OUT, 'heading-grid-snap.png') });

  step('Alt or Option during the same drag lets it go off the grid to the pixel; let go, it snaps back, and a release saves it');
  await win.keyboard.down('Alt');
  // The pointer from 5 page pixels short of the column's edge to 2 past it: exact, the edge follows it there.
  await win.mouse.move(held.x + 7 * z, held.y, { steps: 2 });
  await eventually(async () => assert.equal(await guide.count(), 0, 'no guide while exact'));
  await eventually(async () => assert.match(await hud.innerText(), /Exact pixels/));
  await eventually(async () => {
    const off = ((await rightEdge()) - target) / z;
    assert.ok(Math.abs(off - 2) <= 1, `the edge is 2px past the column’s edge (${off})`);
  });
  await win.keyboard.up('Alt');
  await eventually(async () => assert.equal(await guide.count(), 1, 'the guide is back without Alt'));
  await eventually(async () => assert.ok(Math.abs((await rightEdge()) - target) <= 1.5 * z, 'back on the column’s edge'));
  const unsnapped = await snap();
  await win.mouse.up();
  const snapped = await landed(unsnapped, (s) => assert.match(String(stylesOf(s, ids.heading).maxWidth), /^\d+px$/));
  assert.equal(applied(snapped).length, applied(unsnapped).length + 1, 'one history entry');
  await eventually(async () => assert.equal(await previews(), 0), 15000);
  assert.ok(Math.abs((await rightEdge()) - target) <= 1.5 * z, 'saved on the column’s edge');
  await undo();
  await landed(snapped, (s) => assert.equal(stylesOf(s, ids.heading).maxWidth, undefined));
  await eventually(async () => assert.deepEqual(await size(ids.heading), startHeading, 'the heading is back as it was'));

  step('with the grid hidden, the same drag snaps as it did without it');
  await command('Hide the column grid');
  const hidden = await snap();
  await win.getByTestId('column-grid').waitFor({ state: 'detached' });
  await selectLayer('Lead heading');
  await win.getByTestId('layout-size-width-right').waitFor();
  await dragBy('layout-size-width-right', (target - startRight) / z - 5);
  await eventually(async () => assert.match(await hud.innerText(), /was /));
  assert.doesNotMatch(await hud.innerText(), /\bcols?\b/, 'no columns named without the grid');
  assert.equal(await guide.count(), 0, 'no guide without the grid');
  await win.keyboard.press('Escape');
  await win.mouse.up();
  await eventually(async () => assert.deepEqual(await size(ids.heading), startHeading));
  await win.waitForTimeout(300);
  const unmeasured = await snap();
  assert.equal(unmeasured.revision, hidden.revision, 'nothing is saved');

  step('select the image: a corner, a right edge and a bottom edge, none over another handle');
  await selectLayer('Photo');
  await win.getByTestId('layout-size-corner-right').waitFor();
  const imageHandles = await apart();
  for (const id of ['layout-size-corner-right', 'layout-size-width-right', 'layout-size-height-bottom'])
    assert.ok(imageHandles.includes(id), `${id} is drawn: ${imageHandles}`);
  assert.deepEqual(await size(ids.image), { width: 400, height: 300 });

  step('drag the corner out and down: the image keeps its 4:3 shape, and only its width is saved');
  await dragBy('layout-size-corner-right', 80, 60);
  await eventually(async () => assert.match(await hud.innerText(), /Size\s*480 × 360/));
  await eventually(async () => assert.deepEqual(await size(ids.image), { width: 480, height: 360 }));
  await win.screenshot({ path: join(OUT, 'image-corner.png') });
  await win.mouse.up();
  const grown = await landed(unmeasured, (s) => assert.equal(stylesOf(s, ids.image).width, '480px'));
  assert.equal(applied(grown).length, applied(unmeasured).length + 1, 'one history entry');
  assert.equal(stylesOf(grown, ids.image).aspectRatio, '4/3', 'its shape is as it was');
  assert.equal(stylesOf(grown, ids.image).height, undefined, 'no height is written');
  await eventually(async () => assert.equal(await previews(), 0), 15000);
  await undo();
  const shrunk = await landed(grown, (s) => assert.equal(stylesOf(s, ids.image).width, '400px'));
  await eventually(async () => assert.deepEqual(await size(ids.image), { width: 400, height: 300 }));

  step('with Shift the corner goes free and snaps to 16:9: width and shape are one edit, and one Undo');
  await dragBy('layout-size-corner-right', 80, -30, { shift: true });
  await eventually(async () => assert.match(await hud.innerText(), /480 × 270, 16:9/));
  await eventually(async () => assert.deepEqual(await size(ids.image), { width: 480, height: 270 }));
  await win.mouse.up();
  await win.keyboard.up('Shift');
  const shaped = await landed(shrunk, (s) => assert.equal(stylesOf(s, ids.image).aspectRatio, '16/9'));
  assert.equal(stylesOf(shaped, ids.image).width, '480px');
  assert.equal(applied(shaped).length, applied(shrunk).length + 1, 'one history entry for both');
  await eventually(async () => assert.equal(await previews(), 0), 15000);
  await undo();
  const unshaped = await landed(shaped, (s) => {
    assert.equal(stylesOf(s, ids.image).aspectRatio, '4/3');
    assert.equal(stylesOf(s, ids.image).width, '400px');
  });
  await eventually(async () => assert.deepEqual(await size(ids.image), { width: 400, height: 300 }));

  step('select the stack: its bottom edge drags its min height');
  await selectLayer('Tall stack');
  await win.getByTestId('layout-size-height-bottom').waitFor();
  await apart();
  const startStack = await size(ids.stack);
  await dragBy('layout-size-height-bottom', 0, 100);
  await eventually(async () => assert.match(await hud.innerText(), /Min height\s*\d+px/));
  await eventually(async () => assert.ok((await size(ids.stack)).height > startStack.height + 80, 'the stack shows taller'));
  await win.mouse.up();
  const tall = await landed(unshaped, (s) => assert.match(String(stylesOf(s, ids.stack).minHeight), /^\d+px$/));
  assert.equal(applied(tall).length, applied(unshaped).length + 1, 'one history entry');
  await eventually(async () => assert.equal(await previews(), 0), 15000);
  await undo();
  const back = await landed(tall, (s) => assert.equal(stylesOf(s, ids.stack).minHeight, undefined));
  await eventually(async () => assert.deepEqual(await size(ids.stack), startStack));

  step('from the keyboard: arrows step the min height by 8px, Escape cancels, Home takes a step back, Enter saves one edit');
  const handle = win.getByTestId('layout-size-height-bottom');
  await handle.focus();
  await win.keyboard.press('ArrowUp');
  await win.keyboard.press('ArrowUp');
  const twoUp = (Math.floor(startStack.height / 8) + 2) * 8;
  await eventually(async () => assert.equal((await size(ids.stack)).height, twoUp, 'two 8px steps up'));
  await win.keyboard.press('Escape');
  await eventually(async () => assert.deepEqual(await size(ids.stack), startStack));
  await win.waitForTimeout(300);
  assert.equal((await snap()).revision, back.revision, 'nothing is saved');
  // Home goes to the least the stack's content gives it, which takes back a step still pending: Enter saves nothing.
  await handle.focus();
  await win.keyboard.press('ArrowUp');
  await eventually(async () => assert.ok((await size(ids.stack)).height > startStack.height));
  await win.keyboard.press('Home');
  await eventually(async () => assert.deepEqual(await size(ids.stack), startStack, 'Home puts it back'));
  await win.keyboard.press('Enter');
  await win.waitForTimeout(500);
  assert.equal((await snap()).revision, back.revision, 'nothing is saved after Home');
  await handle.focus();
  await win.keyboard.press('ArrowUp');
  await win.keyboard.press('Enter');
  const stepped = await landed(back, (s) => assert.match(String(stylesOf(s, ids.stack).minHeight), /^\d+px$/));
  assert.equal(applied(stepped).length, applied(back).length + 1, 'one history entry');

  step('a part that declares no size or spacing of its own has no handles: a Split hero’s picture, and a card’s title');
  const heroId = await win.evaluate(async (home) => {
    const s = (await window.builder.project.snapshot()).state;
    const p = s.pages[home];
    return p.rootIds.find((id) => s.components[p.nodes[id].definitionId]?.componentId === 'hero.split');
  }, ids.home);
  assert.ok(heroId, 'the starter has a Split hero');
  const heroPicture = frame.locator(`[data-so-node="${heroId}"] .so-part--media`).first();
  await heroPicture.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  // Alt-click picks the element itself, not its section.
  await heroPicture.click({ modifiers: ['Alt'] });
  await eventually(async () => assert.match(await win.locator('.ov-chip').first().innerText(), /Image/));
  await win.waitForTimeout(500);
  assert.equal(await win.locator('.ov-space-handle').count(), 0, 'no handles on the hero’s picture');
  const gridId = await win.evaluate(async (home) => {
    const s = (await window.builder.project.snapshot()).state;
    const p = s.pages[home];
    return p.rootIds.find((id) => s.components[p.nodes[id].definitionId]?.componentId === 'features.grid');
  }, ids.home);
  const cardTitle = frame.locator(`[data-so-node="${gridId}"] .so-part--cardTitle`).first();
  await cardTitle.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  // At its centre as the canvas shows the page, at its zoom.
  const at = await cardTitle.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  const shown = await win.locator('.frame-box iframe').boundingBox();
  const scale = await zoom();
  await win.keyboard.down('Alt');
  await win.mouse.click(shown.x + at.x * scale, shown.y + at.y * scale);
  await win.keyboard.up('Alt');
  await eventually(async () => assert.match(await win.locator('.ov-chip').first().innerText(), /Card title/i));
  await win.waitForTimeout(500);
  assert.equal(await win.locator('.ov-space-handle').count(), 0, 'no handles on it');

  step('Content with image’s picture, a code component’s part declaring Aspect ratio alone (#4900): its bottom edge sets its shape');
  await win.locator('.toolbar-page').click();
  await win.locator('[role="menu"] [role^="menuitem"]', { hasText: /^About/ }).click();
  await win.locator('[role="menu"]').waitFor({ state: 'detached' });
  await eventually(async () => assert.match(await win.locator('.toolbar-page').innerText(), /About/, 'About is open'));
  const about = await win.evaluate(async () => {
    const s = (await window.builder.project.snapshot()).state;
    const page = Object.values(s.pages).find((p) => p.title === 'About');
    return { id: page.id, mediaId: page.rootIds.find((id) => s.components[page.nodes[id].definitionId]?.componentId === 'content.media') };
  });
  assert.ok(about.mediaId, 'About has a Content with image section');
  const sectionPart = (part) => frame.locator(`[data-so-node="${about.mediaId}"] .so-part--${part}`).first();
  await sectionPart('media').waitFor();
  const extent = (loc) =>
    loc.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { width: Math.round(r.width), height: Math.round(r.height) };
    });
  const mediaShape = (s) => s.state.pages[about.id].nodes[about.mediaId].overrides?.media?.base?.aspectRatio;
  const media = sectionPart('media');
  await media.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  // Alt-click picks the element itself, not its section.
  await media.click({ modifiers: ['Alt'] });
  await win.getByTestId('layout-size-ratio-bottom').waitFor({ timeout: 15000 });
  const mediaHandles = await apart();
  // Its one declared size gives it one handle: no width, height, corner or spacing handle beside it.
  assert.deepEqual(
    mediaHandles.filter((id) => id.startsWith('layout-') || id.startsWith('spacing-')),
    ['layout-size-ratio-bottom'],
    `the ratio handle alone: ${mediaHandles}`
  );
  const startMedia = await extent(media);
  const beforeMedia = await snap();
  await dragBy('layout-size-ratio-bottom', 0, 120);
  await eventually(async () => assert.match(await hud.innerText(), /Aspect ratio\s*\d+ × \d+/));
  await eventually(async () => assert.ok((await extent(media)).height > startMedia.height + 80, 'the page shows the taller picture'));
  assert.equal((await extent(media)).width, startMedia.width, 'its width stays');
  await win.keyboard.press('Escape');
  await win.mouse.up();
  await eventually(async () => assert.deepEqual(await extent(media), startMedia, 'the picture is back as it was'));
  assert.equal(await previews(), 0, 'no preview is left on the page');
  await win.waitForTimeout(500);
  assert.equal((await snap()).revision, beforeMedia.revision, 'nothing is saved');

  step('release: one Aspect ratio edit to the placement’s styles for its picture, which one Undo takes back');
  await dragBy('layout-size-ratio-bottom', 0, 120);
  await eventually(async () => assert.ok((await extent(media)).height > startMedia.height + 80));
  await win.screenshot({ path: join(OUT, 'code-part-ratio.png') });
  await win.mouse.up();
  const reshaped = await landed(beforeMedia, (s) => assert.match(String(mediaShape(s)), /^\d+(\.\d+)?\/\d+(\.\d+)?$/));
  assert.equal(applied(reshaped).length, applied(beforeMedia).length + 1, 'one history entry');
  assert.match(reshaped.history.undoLabel, /^Set aspect ratio/);
  await eventually(async () => assert.equal(await previews(), 0, 'the preview is handed over to the saved style'), 15000);
  assert.ok((await extent(media)).height > startMedia.height + 80, 'the page keeps the saved shape');
  await undo();
  await landed(reshaped, (s) => assert.equal(mediaShape(s), undefined));
  await eventually(async () => assert.deepEqual(await extent(media), startMedia));

  assert.deepEqual(errors, [], 'no page errors');
  console.log('\nsize-handles: ok');
} finally {
  await app.close().catch(() => undefined);
  cleanup();
}

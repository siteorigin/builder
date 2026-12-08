// Foundation's sections on the site's 12-column grid (#4903), on a new Studio site at the Desktop width: with the column
// grid shown, the Split hero's copy and picture and the Content with image section's copy and picture start and end on
// the grid's column edges (copy across columns 1 to 5, the picture 6 to 12). The Split hero's Copy part has a span
// handle on its end edge, which saves the columns it spans, and its Image container part a bottom edge that saves its
// height (#4900), each one edit to the placement's styles for the part that one Undo takes back.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProject, eventually, launch, scratch, step } from './harness.mjs';

const { WORK, SHOTS: OUT, cleanup } = scratch('grid-sections');
const { app, win, errors } = await launch(WORK);
const frame = await createProject(win, { name: 'Grid Studio', parentDir: join(WORK, 'sites'), starter: 'studio' });

const snap = () => win.evaluate(() => window.builder.project.snapshot());
const applied = (s) => s.history.entries.filter((e) => e.applied).map((e) => e.id);
const landed = (after, check) =>
  eventually(async () => {
    const s = await snap();
    assert.ok(s.revision > after.revision, 'the save has landed');
    check(s);
    return s;
  }, 15000);
const previews = () => frame.locator('style[data-so-spacing]').count();
const undo = () => win.locator('[aria-label^="Undo"]').first().click();
const iframe = win.locator('.frame-box iframe');
/** Screen pixels per page pixel: the frame is drawn scaled to fit the canvas. */
const zoom = async () => (await iframe.boundingBox()).width / (await frame.locator('html').evaluate(() => innerWidth));
/** A page box's left and right edges and its height, in window pixels. */
const onScreen = async (loc) => {
  const r = await loc.evaluate((el) => {
    const b = el.getBoundingClientRect();
    return { left: b.left, right: b.right, height: b.height };
  });
  const f = await iframe.boundingBox();
  const z = await zoom();
  return { left: f.x + r.left * z, right: f.x + r.right * z, height: r.height * z };
};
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
/** The grid's columns on screen, left to right, in window pixels. */
const columns = async () =>
  (await Promise.all((await win.locator('[data-testid="column-grid"] .ov-grid-col').all()).map((el) => el.boundingBox())))
    .filter((b) => b && b.width > 0)
    .map((b) => ({ left: b.x, right: b.x + b.width }))
    .sort((a, b) => a.left - b.left);
/** `box` starts on column `from`'s left edge and ends on column `to`'s right edge (1-based), to within a pixel and a half. */
function spans(box, cols, from, to, what) {
  const near = (a, b) => Math.abs(a - b) <= 1.5;
  assert.ok(near(box.left, cols[from - 1].left), `${what} starts on column ${from} (${box.left} vs ${cols[from - 1].left})`);
  assert.ok(near(box.right, cols[to - 1].right), `${what} ends on column ${to} (${box.right} vs ${cols[to - 1].right})`);
}
/** A placement on Home by its component. */
const placed = (componentId) =>
  win.evaluate(async (componentId) => {
    const s = (await window.builder.project.snapshot()).state;
    const home = s.site.homePageId;
    const p = s.pages[home];
    return { home, id: p.rootIds.find((id) => s.components[p.nodes[id].definitionId]?.componentId === componentId) };
  }, componentId);
/** Select a section's part by its name in Layers: the section's row, opened, then its part's row. */
async function selectPart(section, label) {
  const tree = win.locator('[role="tree"][aria-label="Layers"]');
  const row = tree.locator('.list-item', { hasText: section }).first();
  const part = tree
    .locator('.layer-part')
    .filter({ hasText: new RegExp(`^\\s*${label}\\s*$`) })
    .first();
  await row.click();
  if (!(await part.isVisible())) await row.locator('.tree-toggle').click();
  await part.click();
  await eventually(async () => assert.match(await win.locator('.ov-chip').first().innerText(), new RegExp(label)));
}

try {
  step('a Studio site at the Desktop width, with the column grid shown: twelve columns');
  await win.getByRole('radio', { name: 'Desktop', exact: true }).first().click();
  await eventually(async () =>
    assert.ok((await frame.locator('html').evaluate(() => innerWidth)) >= 1024, 'the page is laid out for a desktop')
  );
  await win.locator('.rail [aria-label="Layers"]').click();
  await command('Show the column grid');
  await win.getByTestId('column-grid').waitFor();
  await eventually(async () => assert.equal((await columns()).length, 12, 'twelve columns'));

  const { home, id: heroId } = await placed('hero.split');
  const { id: mediaId } = await placed('content.media');
  assert.ok(heroId && mediaId, 'Studio’s Home has a Split hero and a Content with image section');
  const hero = frame.locator(`[data-so-node="${heroId}"]`).first();
  const media = frame.locator(`[data-so-node="${mediaId}"]`).first();
  const heroCopy = hero.locator('.so-part--content').first();
  const heroFigure = hero.locator('.so-part--figure').first();

  step('the Split hero’s copy spans columns 1 to 5 and its picture 6 to 12');
  await heroFigure.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const cols = await columns();
  spans(await onScreen(heroCopy), cols, 1, 5, 'the hero’s copy');
  spans(await onScreen(heroFigure), cols, 6, 12, 'the hero’s picture');
  await win.screenshot({ path: join(OUT, 'split-hero-grid.png') });

  step('Content with image, its picture last: the copy spans columns 1 to 5 and the picture 6 to 12');
  await media.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  spans(await onScreen(media.locator('.so-part--content').first()), cols, 1, 5, 'Content with image’s copy');
  spans(await onScreen(media.locator('.so-part--frame').first()), cols, 6, 12, 'Content with image’s picture');
  await win.screenshot({ path: join(OUT, 'content-media-grid.png') });

  const overrides = (s, part) => s.state.pages[home].nodes[heroId].overrides?.[part]?.base ?? {};

  step('the Split hero’s Copy: its end edge drags the columns it spans, saved as one edit that one Undo takes back');
  await heroCopy.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await selectPart('Split hero', 'Copy');
  await win.getByTestId('layout-span-end').waitFor({ timeout: 15000 });
  const beforeSpan = await snap();
  const end = await win.getByTestId('layout-span-end').boundingBox();
  const track = cols[1].left - cols[0].left;
  await win.mouse.move(end.x + end.width / 2, end.y + end.height / 2);
  await win.mouse.down();
  await win.mouse.move(end.x + end.width / 2 - track / 2, end.y + end.height / 2, { steps: 6 });
  await win.mouse.move(end.x + end.width / 2 - track, end.y + end.height / 2, { steps: 6 });
  await eventually(async () => spans(await onScreen(heroCopy), cols, 1, 4, 'the copy while dragged'));
  await win.mouse.up();
  const narrowed = await landed(beforeSpan, (s) => assert.equal(String(overrides(s, 'content').columnSpan), '4'));
  assert.equal(applied(narrowed).length, applied(beforeSpan).length + 1, 'one history entry');
  await eventually(async () => assert.equal(await previews(), 0, 'the preview is handed over to the saved style'), 15000);
  spans(await onScreen(heroCopy), cols, 1, 4, 'the saved copy');
  await undo();
  await landed(narrowed, (s) => assert.equal(overrides(s, 'content').columnSpan, undefined));
  await eventually(async () => spans(await onScreen(heroCopy), cols, 1, 5, 'the copy, back'));

  step('the Split hero’s Image container: its bottom edge drags its height, saved as one edit that one Undo takes back');
  await heroFigure.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await selectPart('Split hero', 'Image container');
  await win.getByTestId('layout-size-height-bottom').waitFor({ timeout: 15000 });
  const startFigure = await onScreen(heroFigure);
  const beforeHeight = await snap();
  const bottom = await win.getByTestId('layout-size-height-bottom').boundingBox();
  const z = await zoom();
  await win.mouse.move(bottom.x + bottom.width / 2, bottom.y + bottom.height / 2);
  await win.mouse.down();
  await win.mouse.move(bottom.x + bottom.width / 2, bottom.y + bottom.height / 2 + 60 * z, { steps: 6 });
  await win.mouse.move(bottom.x + bottom.width / 2, bottom.y + bottom.height / 2 + 120 * z, { steps: 6 });
  await eventually(async () => assert.ok((await onScreen(heroFigure)).height > startFigure.height + 80 * z, 'the picture shows taller'));
  await win.screenshot({ path: join(OUT, 'split-hero-figure-height.png') });
  await win.mouse.up();
  const taller = await landed(beforeHeight, (s) => assert.match(String(overrides(s, 'figure').height), /^\d+(\.\d+)?px$/));
  assert.equal(applied(taller).length, applied(beforeHeight).length + 1, 'one history entry');
  await eventually(async () => assert.equal(await previews(), 0, 'the preview is handed over to the saved style'), 15000);
  const saved = await onScreen(heroFigure);
  assert.ok(saved.height > startFigure.height + 80 * z, 'the page keeps the saved height');
  spans(saved, cols, 6, 12, 'the taller picture');
  await undo();
  await landed(taller, (s) => assert.equal(overrides(s, 'figure').height, undefined));
  await eventually(async () => assert.ok(Math.abs((await onScreen(heroFigure)).height - startFigure.height) <= 1, 'the picture is back'));

  assert.deepEqual(errors, [], 'no page errors');
  console.log('\ngrid-sections: ok');
} finally {
  await app.close().catch(() => undefined);
  cleanup();
}

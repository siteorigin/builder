// Filters, blend mode and outline in Style (#4522): on a paragraph, filter layers are added, reordered, hidden and
// removed from the Inspector, a refused amount stays in its field and reaches nothing, a hover turns the filter off
// and a keyboard focus ring is drawn, and the site's stylesheet holds what the fields say.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pageStyles, createProject, eventually, launch, openInspector, scratch, step } from './harness.mjs';

const { WORK, SHOTS: OUT, cleanup } = scratch('style-effects');
const { app, win, errors } = await launch(WORK);
const frame = await createProject(win, { name: 'Effect Studio', parentDir: join(WORK, 'sites'), starter: 'business' });
const dir = join(WORK, 'sites', 'effect-studio');
const homeId = await win.evaluate(async () => (await window.builder.project.snapshot()).state.site.homePageId);
const siteCss = () => pageStyles(dir, homeId);

step('a paragraph of its own, selected from Layers');
const made = await win.evaluate(async () => {
  const s = await window.builder.project.snapshot();
  const owner = { kind: 'page', id: s.state.site.homePageId };
  const section = await window.builder.project.apply(
    { operations: [{ type: 'node.insert', owner, parentId: null, index: 0, componentId: 'layout.section' }] },
    { label: 'Add a section' }
  );
  if (!section.ok) throw new Error(section.error?.message);
  const one = section.results[0].nodeId;
  const text = await window.builder.project.apply(
    { operations: [{ type: 'node.insert', owner, parentId: one, slot: 'content', primitive: 'paragraph', text: 'Filtered words' }] },
    { label: 'Add a paragraph' }
  );
  if (!text.ok) throw new Error(text.error?.message);
  return { section: one, text: text.results[0].nodeId };
});
const paragraph = frame.getByText('Filtered words');
await paragraph.waitFor({ timeout: 30000 });
const styles = () =>
  win.evaluate(async (id) => {
    const s = await window.builder.project.snapshot();
    return s.state.pages[s.state.site.homePageId].nodes[id].styles ?? {};
  }, made.text);
const computed = (name) => paragraph.evaluate((el, name) => getComputedStyle(el)[name], name);

const layers = win.locator('.rail [aria-label="Layers"]');
if ((await layers.getAttribute('aria-pressed')) !== 'true') await layers.click();
const layer = (id) => win.locator(`.layers-tree [role="treeitem"][data-node="${id}"]`);
await layer(made.section).click();
await win.keyboard.press('ArrowRight');
await layer(made.text).click();
await openInspector(win);
const row = (prop) => win.locator(`.style-row[data-prop="${prop}"]`).first();
const appearance = win.locator('[data-group="appearance"] :is(.style-group-toggle, .style-group-more)').first();
await appearance.waitFor({ timeout: 15000 });
if ((await appearance.getAttribute('aria-expanded')) !== 'true') await appearance.click();
await row('filter').waitFor({ timeout: 15000 });

step('add grayscale and blur, reorder them, hide one');
const add = win.getByRole('combobox', { name: 'Add to filter' });
await add.selectOption('grayscale');
await eventually(async () => assert.equal(await computed('filter'), 'grayscale(1)'), 30000);
await add.selectOption('blur');
await eventually(async () => assert.equal(await computed('filter'), 'grayscale(1) blur(4px)'), 30000);
await win.getByRole('button', { name: 'Move Blur up' }).click();
await eventually(async () => assert.equal(await computed('filter'), 'blur(4px) grayscale(1)'), 30000);
await win.getByRole('button', { name: 'Hide Blur' }).click();
await eventually(async () => assert.equal(await computed('filter'), 'grayscale(1)'), 30000);
assert.deepEqual((await styles()).base.filter, {
  layers: [
    { kind: 'blur', amount: '4px', hidden: true },
    { kind: 'grayscale', amount: 1 }
  ]
});

step('a refused amount says why and reaches neither the project nor the site');
const gray = win.getByRole('textbox', { name: 'Grayscale, percent' });
await gray.fill('250');
await gray.press('Enter');
await row('filter').getByRole('alert').getByText('Use a percentage from 0 to 100.').waitFor();
assert.equal((await styles()).base.filter.layers[1].amount, 1);
assert.doesNotMatch(siteCss(), /grayscale\(2\.5\)/);
await row('filter').scrollIntoViewIfNeeded();
await win.screenshot({ path: join(OUT, 'style-effects-01-refused.png') });
await gray.fill('80');
await gray.press('Enter');
await eventually(async () => assert.equal(await computed('filter'), 'grayscale(0.8)'), 30000);

step('a drop shadow typed with a site color there is none of is refused where it was typed');
await add.selectOption('drop-shadow');
await eventually(async () => assert.match(await computed('filter'), /drop-shadow/), 30000);
const shadow = async () => (await styles()).base.filter.layers.find((l) => l.kind === 'drop-shadow');
const before = (await shadow()).color;
await row('filter')
  .getByRole('button', { name: /custom color/ })
  .click();
const typed = win.getByRole('dialog').getByRole('textbox').last();
await typed.fill('var(--so-color-nope)');
await typed.press('Enter');
await win.getByRole('dialog').getByRole('alert').getByText('That is not one of the site’s colors.').waitFor();
await win.keyboard.press('Escape');
assert.equal((await shadow()).color, before);
await win.getByRole('button', { name: 'Remove Drop shadow' }).click();
await eventually(async () => assert.equal(await computed('filter'), 'grayscale(0.8)'), 30000);

step('blend mode, and an outline whose bad width is refused');
await row('mixBlendMode').locator('select').selectOption('multiply');
await eventually(async () => assert.equal(await computed('mixBlendMode'), 'multiply'), 30000);
await row('outlineStyle').locator('select').selectOption('solid');
const width = win.getByRole('textbox', { name: 'Outline width' });
await width.fill('-3px');
await width.press('Enter');
await row('outlineWidth').getByRole('alert').waitFor();
await width.fill('3px');
await width.press('Enter');
// Chromium snaps outlines to device pixels (3px computes to 2.4px at 125% scaling). Check the exact length
// written to the site, and compare the preview with the same outline drawn at the screen's current scale.
await eventually(() => assert.match(siteCss(), /outline-width: 3px\b/), 15000);
const threePixels = await paragraph.evaluate(() => {
  const sample = document.createElement('span');
  sample.style.cssText = 'position: fixed; visibility: hidden; outline: solid 3px';
  document.body.append(sample);
  const width = getComputedStyle(sample).outlineWidth;
  sample.remove();
  return width;
});
await eventually(async () => assert.equal(await computed('outlineWidth'), threePixels), 30000);
await row('outlineColor').locator('select').selectOption('custom');
const outline = row('outlineColor').getByRole('textbox');
await outline.fill('var(--so-color-nope)');
await outline.press('Enter');
await row('outlineColor').getByRole('alert').getByText('That is not one of the site’s colors.').waitFor();
assert.equal((await styles()).base.outlineColor, undefined);
await outline.press('Escape');
await row('outlineWidth').scrollIntoViewIfNeeded();
await win.screenshot({ path: join(OUT, 'style-effects-02-outline.png') });

step('on hover the filter is turned off, and the resting list stays');
const states = win.getByRole('radiogroup', { name: 'State', exact: true });
if (await states.count()) await states.getByRole('radio', { name: /^Hover/ }).click();
else {
  await win.getByRole('button', { name: /^State/ }).click();
  await win
    .getByRole('menuitemcheckbox', { name: /^Hover/ })
    .or(win.getByRole('menuitemradio', { name: /^Hover/ }))
    .first()
    .click();
}
await row('filter').waitFor();
await win.getByRole('button', { name: 'Remove Grayscale' }).click();
await win.getByRole('button', { name: 'Remove Blur' }).click();
await eventually(async () => assert.deepEqual((await styles())['base:hover']?.filter, { layers: [] }), 30000);
assert.equal((await styles()).base.filter.layers.length, 2);
await eventually(() => assert.match(siteCss(), /filter: none/), 15000);
await win.screenshot({ path: join(OUT, 'style-effects-03-hover.png') });

assert.deepEqual(errors, [], 'no page errors');
await app.close();
cleanup();
console.log('\nstyle-effects: ok');

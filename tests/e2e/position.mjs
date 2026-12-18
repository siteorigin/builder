// Position in Style (#4604): a paragraph set to Fixed is pinned to a corner from the Inspector, a side is nudged with
// the arrow keys, it holds its place in the canvas frame while the page scrolls without covering the editor, and the
// site's stylesheet holds what the box says. Float wraps the text after it.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pageStyles, createProject, eventually, launch, openInspector, scratch, step } from './harness.mjs';

const { WORK, SHOTS: OUT, cleanup } = scratch('position');
const { app, win, errors } = await launch(WORK);
const frame = await createProject(win, { name: 'Pin Studio', parentDir: join(WORK, 'sites'), starter: 'business' });
const dir = join(WORK, 'sites', 'pin-studio');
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
    { operations: [{ type: 'node.insert', owner, parentId: one, slot: 'content', primitive: 'paragraph', text: 'Pinned words' }] },
    { label: 'Add a paragraph' }
  );
  if (!text.ok) throw new Error(text.error?.message);
  return { section: one, text: text.results[0].nodeId };
});
const paragraph = frame.getByText('Pinned words');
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
const position = win.locator('[data-group="position"]').first();
const toggle = position.locator(':is(.style-group-toggle, .style-group-more)');
await toggle.waitFor({ timeout: 15000 });
if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();

step('Fixed, pinned to the bottom right');
await position.getByRole('combobox', { name: 'Position', exact: true }).selectOption('fixed');
await position.getByRole('button', { name: 'Pin bottom right' }).click();
await eventually(async () => {
  assert.equal(await computed('position'), 'fixed');
  assert.equal(await computed('bottom'), '0px');
  assert.equal(await computed('right'), '0px');
}, 30000);
const { textStyle: _, ...pinned } = (await styles()).base;
assert.deepEqual(pinned, { position: 'fixed', top: 'auto', right: '0', bottom: '0', left: 'auto' });

step('a nudged side keeps the pin chosen');
const right = position.getByRole('textbox', { name: 'Right offset', exact: true });
await right.press('Shift+ArrowUp');
await eventually(async () => assert.equal(await computed('right'), '10px'), 30000);
assert.equal(await position.getByRole('button', { name: 'Pin bottom right' }).getAttribute('aria-pressed'), 'true');

step('it holds its place in the frame while the page scrolls, and stays inside it');
const place = () =>
  paragraph.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { bottom: Math.round(innerHeight - r.bottom), right: Math.round(document.documentElement.clientWidth - r.right) };
  });
const before = await place();
await paragraph.evaluate(() => scrollTo({ top: 600, behavior: 'instant' }));
await eventually(async () => assert.ok((await paragraph.evaluate(() => scrollY)) > 0), 10000);
assert.deepEqual(await place(), before);
// Placed against the frame's own screen, which the editor draws in an iframe: it cannot paint over the editor.
assert.deepEqual(before, { bottom: 0, right: 10 });
await position.locator('.style-inset').scrollIntoViewIfNeeded();
await win.screenshot({ path: join(OUT, 'position-01-pinned.png') });
await position.locator('.style-inset').screenshot({ path: join(OUT, 'position-02-box.png') });
assert.match(siteCss(), /position: fixed;/);
assert.match(siteCss(), /right: 10px;/);

step('picking it again from Layers leaves the page where it is');
await layer(made.section).click();
await win.waitForTimeout(1500);
await paragraph.evaluate(() => window.scrollTo({ top: 300, behavior: 'instant' }));
await win.waitForTimeout(500);
await layer(made.text).click();
await win.waitForTimeout(1500);
assert.equal(await paragraph.evaluate(() => scrollY), 300);

step('Float wraps the text after it');
await toggle.waitFor({ timeout: 15000 });
if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
await position.getByRole('combobox', { name: 'Position', exact: true }).selectOption('static');
await position.getByRole('combobox', { name: 'Float', exact: true }).selectOption('right');
await position.getByRole('combobox', { name: 'Clear', exact: true }).selectOption('both');
await eventually(async () => {
  assert.equal(await computed('float'), 'right');
  assert.equal(await computed('clear'), 'both');
}, 30000);

assert.deepEqual(errors, []);
await app.close();
cleanup();
console.log('position ok');

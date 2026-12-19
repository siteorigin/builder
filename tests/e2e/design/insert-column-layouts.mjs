// Design capture for the column layouts under Insert's Elements tab (#6831): the layout choices on a blank page at the
// sidebar's default width, its widest and its narrowest, in light and dark, with the pointer on one, keyboard focus on
// another, a search that finds them, forced colours, the page once the bento grid has gone in, and every layout refused
// by a place that takes only text. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/insert-column-layouts.mjs
//
// Runs headless against the real app and a real blank project. Each state is checked on screen after it settles and
// throws rather than writing a wrong image. Files are named `layouts-{state}--{theme}.png`; panel states are cropped to
// the rail, the panel and a strip of the canvas (`wide` takes in the line on the page), `full` ones are the window.
// Each also writes `layouts-{state}-group--{theme}.png`, the Column layouts group alone, where the sketches are judged.
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createProject, launch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('column layouts capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT || !isAbsolute(OUT)) throw new Error('DESIGN_CAPTURE_DIR must be an absolute path outside the repository');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-layouts-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];

const { app, win, errors } = await launch(WORK);
const written = [];
win.on('crash', () => console.log('note: the editor window crashed'));
const pause = (ms) => win.waitForTimeout(ms);
const panel = win.locator('.side-panel-view:not([hidden])');
const body = panel.locator('.panel-body');
const LAYOUTS = '.side-panel-view:not([hidden]) .insert-group[data-group="columns"]';
const tile = (name) => panel.locator('.insert-group[data-group="columns"] [role="gridcell"] > *').filter({ hasText: name }).first();
/**
 * Light or dark through the app's own Appearance setting, as a person switches it. Motion is left as it is: under an
 * emulated prefers-reduced-motion the editor window crashes soon after a Row, a Grid or a column layout is selected.
 */
async function media(theme, forced = false) {
  await win.evaluate((appearance) => window.builder.app.setSettings({ appearance }), theme);
  await win.emulateMedia({ forcedColors: forced ? 'active' : 'none' });
}
await media('light');

/** Capture a state in each theme; `check` must be visible at the moment of capture, or nothing is written. */
async function shot(state, check, { themes = BOTH, crop = 'panel', keepPointer = false, forced = false } = {}) {
  for (const theme of themes) {
    await media(theme, forced);
    await pause(300);
    if (!keepPointer) await win.mouse.move(900, 6);
    await pause(200);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `layouts-${state}--${theme}.png`);
    if (crop === 'full') await win.screenshot({ path });
    else {
      const box = await win.locator('.side-panel').boundingBox();
      if (!box) throw new Error(`state "${state}": the side panel has no box; refusing to write`);
      const vp = win.viewportSize();
      const width = Math.min(vp.width, Math.round(box.x + box.width + (crop === 'wide' ? 560 : 140)));
      await win.screenshot({ path, clip: { x: 0, y: 0, width, height: vp.height } });
    }
    written.push(path);
    console.log('wrote', path);
    // The group alone, with a margin for the add badge and the focus ring, clipped to the panel's list.
    if (crop !== 'full' && (await win.locator(LAYOUTS).isVisible())) {
      const g = await win.locator(LAYOUTS).boundingBox();
      const list = await body.boundingBox();
      const top = Math.max(list.y, g.y - 8);
      const bottom = Math.min(list.y + list.height, g.y + g.height + 8);
      const groupPath = join(OUT, `layouts-${state}-group--${theme}.png`);
      await win.screenshot({ path: groupPath, clip: { x: list.x, y: top, width: list.width, height: bottom - top } });
      written.push(groupPath);
    }
  }
  await media('light');
}

const scrollPanel = async (to) => {
  await body.evaluate((el, to) => el.scrollTo({ top: to, behavior: 'instant' }), to);
  await pause(250);
};
const blur = () => win.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
const snapshot = () => win.evaluate(async () => (await window.builder.project.snapshot()).state);
const apply = (operations, label) =>
  win.evaluate(
    async ([operations, label]) => {
      const r = await window.builder.project.apply({ operations, label });
      if (!r.ok) throw new Error(`${label}: ${r.error?.message}`);
      return r.results;
    },
    [operations, label]
  );
const showPanel = async (name) => {
  const button = win.locator(`.rail [aria-label="${name}"]`);
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  await pause(400);
};
const search = async (text) => {
  await panel.locator('.search input').first().fill(text);
  await pause(400);
};

// ---- A blank site's empty Home page, as the issue found it ----
await createProject(win, { name: 'Cedar Editions', parentDir: join(WORK, 'sites'), starter: 'blank' });
await win.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 30000 });
await win.locator('[data-testid="canvas-empty-page"]').waitFor({ timeout: 15000 });
await pause(1200);
const rail = win.locator('.rail [aria-label="Insert"]');
if ((await rail.getAttribute('aria-pressed')) !== 'true') await rail.click();
await pause(400);
await panel.getByRole('tab', { name: 'Elements' }).click();
await win.locator(LAYOUTS).waitFor({ timeout: 10000 });
await scrollPanel(0);
const layoutCount = await panel.locator('.insert-group[data-group="columns"] [role="gridcell"] > *').count();
if (layoutCount !== 10) throw new Error(`expected the ten column layouts, found ${layoutCount}`);

// ---- At rest, the default sidebar width ----
await shot('rest', LAYOUTS);
await shot('forced', LAYOUTS, { themes: LIGHT, forced: true });

// ---- The pointer on the 5 / 7 split: the line on the page says where it goes ----
await tile('5 / 7 split').hover();
await pause(400);
await shot('hover', LAYOUTS, { themes: LIGHT, crop: 'wide', keepPointer: true });
await win.mouse.move(900, 6);
await pause(300);

// ---- Keyboard: Down from search enters the grid, then the arrows walk to the 7 / 5 split ----
await panel.locator('.search input').first().focus();
await win.keyboard.press('ArrowDown');
for (let i = 0; i < 12; i++) {
  const at = await win.evaluate(() => document.activeElement?.getAttribute('data-key'));
  if (at === 'e:split-7-5') break;
  await win.keyboard.press('ArrowRight');
  await pause(80);
}
if ((await win.evaluate(() => document.activeElement?.getAttribute('data-key'))) !== 'e:split-7-5')
  throw new Error('the arrow keys did not reach the 7 / 5 split');
await pause(300);
await shot('keyboard', `${LAYOUTS} :focus-visible`, { crop: 'wide' });
await blur();

// ---- Search finds the layouts by their names ----
await search('split');
await shot('search', '.insert-result', { themes: LIGHT });
// From the keyboard, the cursor still in search: Down to the bento grid, which says its shape beside it, in normal and
// forced colours (where the highlighted result is outlined in the system's highlight).
await search('grid');
for (let i = 0; i < 12; i++) {
  const lit = await panel.locator('.insert-result.active').getAttribute('data-key');
  if (lit === 'e:bento') break;
  await win.keyboard.press('ArrowDown');
  await pause(120);
}
if ((await panel.locator('.insert-result.active').getAttribute('data-key')) !== 'e:bento')
  throw new Error('the arrow keys did not reach the bento grid in search');
await pause(500);
await shot('search-keys', '.tip', { themes: LIGHT, crop: 'wide', keepPointer: true });
await shot('search-keys-forced', '.tip', { themes: LIGHT, crop: 'wide', keepPointer: true, forced: true });
await search('');
await blur();
await scrollPanel(0);

// ---- The bento grid inserted: the page shows its wide and tall tiles beside the tile just added ----
await scrollPanel(0);
await tile('Bento grid').click();
await panel.locator('.insert-group[data-group="columns"] .just-added').waitFor({ timeout: 15000 });
// The bento's first tile is selected for the next insert, so the editor names it: no need to reach into the preview.
await win.getByText('Featured tile', { exact: true }).first().waitFor({ timeout: 15000 });
await pause(600);
await shot('after-bento', `${LAYOUTS} .just-added`, { themes: LIGHT, crop: 'full', keepPointer: true });

// ---- For comparison: the canvas Add popover's own layout grid, opened from the selected tile's + ----
await win.mouse.move(900, 6);
const add = win.locator('[data-testid="canvas-add"]').first();
await add.waitFor({ timeout: 10000 });
await add.click();
await win.locator('.qi-tile').first().waitFor({ timeout: 10000 });
await pause(400);
await shot('quick-insert', '.qi-tile', { themes: LIGHT, crop: 'full', keepPointer: true });
await win.keyboard.press('Escape');
// Nothing selected, and the just-added mark gone, before the widths are captured.
await win.keyboard.press('Escape');
await win.keyboard.press('Escape');
await panel.locator('.just-added').first().waitFor({ state: 'detached', timeout: 20000 });

// ---- The sidebar at its widest, just under three layouts to a row, and its narrowest, by the divider's keys ----
const divider = win.locator('.seam.left .resizer');
const sideWidth = async () => (await win.locator('.side-panel').boundingBox())?.width ?? 0;
const restWidth = await sideWidth();
async function resize(key) {
  await divider.focus();
  for (let presses = 0; presses < 40; presses++) {
    const before = await sideWidth();
    await win.keyboard.press(key);
    await pause(50);
    if ((await sideWidth()) === before) break;
  }
  await blur();
  await win.mouse.move(900, 6);
  await pause(400);
  await scrollPanel(0);
}
await resize('ArrowRight');
await shot('widest', LAYOUTS, { themes: LIGHT });
// Just under the width where the layouts go three to a row: two to a row at their widest.
{
  const wide = () => panel.locator('.insert-group[data-group="columns"] .insert-grid.wide').count();
  await divider.focus();
  for (let presses = 0; presses < 40 && (await wide()); presses++) {
    await win.keyboard.press('ArrowLeft');
    await pause(80);
  }
  await blur();
  if (await wide()) throw new Error('the layouts stayed three to a row');
  await win.mouse.move(900, 6);
  await pause(400);
  await scrollPanel(0);
  await shot('two-wide', LAYOUTS, { themes: LIGHT });
}
await resize('ArrowLeft');
if ((await sideWidth()) >= restWidth) throw new Error('the sidebar did not narrow');
await shot('narrow', LAYOUTS);
// Just over the width where the layouts go one to a row: two to a row at their narrowest, where "Twelve-column" no
// longer fits a card whole.
{
  const list = () => panel.locator('.insert-group[data-group="columns"] .insert-grid.list').count();
  await divider.focus();
  for (let presses = 0; presses < 40 && (await list()); presses++) {
    await win.keyboard.press('ArrowRight');
    await pause(80);
  }
  await blur();
  if (await list()) throw new Error('the layouts stayed one to a row');
  await win.mouse.move(900, 6);
  await pause(400);
  await scrollPanel(0);
  await shot('two-narrow', LAYOUTS, { themes: LIGHT });
  await shot('two-narrow-forced', LAYOUTS, { themes: LIGHT, forced: true });
}

// ---- Refused: a place picked in Layers that takes only text refuses every layout (each is still dragged elsewhere) ----
await divider.focus();
for (let presses = 0; presses < 40 && (await sideWidth()) < restWidth; presses++) {
  await win.keyboard.press('ArrowRight');
  await pause(50);
}
await blur();
if (Math.abs((await sideWidth()) - restWidth) > 12) throw new Error('the sidebar did not return to its usual width');
{
  const owner = { kind: 'page', id: (await snapshot()).site.homePageId };
  const [{ nodeId: section }] = await apply(
    [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }],
    'Insert section'
  );
  const [{ definitionId }] = await apply(
    [
      {
        type: 'component.upsert',
        name: 'Note',
        insertAs: 'element',
        properties: {},
        nodes: [
          { kind: 'element', id: 'root', children: ['body'] },
          { kind: 'slot', id: 'body', slot: 'body' }
        ],
        slots: { body: { label: 'Body', primitives: ['text'] } }
      }
    ],
    'Create Note'
  );
  const [{ nodeId: note }] = await apply([{ type: 'node.insert', owner, parentId: section, slot: 'content', definitionId }], 'Place Note');
  await showPanel('Layers');
  const tree = win.locator('.layers-tree');
  // Open the new section's row, then the Note's, down to its slot.
  for (const id of [section, note]) {
    const row = tree.locator(`[data-node="${id}"]`);
    await row.waitFor({ timeout: 15000 });
    if ((await row.getAttribute('aria-expanded')) === 'false') await row.locator('.tree-toggle').click();
    await pause(300);
  }
  const slotRow = tree.locator(`[data-placement="${note}"][data-slot="body"]`);
  await slotRow.click();
  await win.waitForFunction(
    (sel) => document.querySelector(sel)?.getAttribute('aria-selected') === 'true',
    `[data-placement="${note}"][data-slot="body"]`,
    { timeout: 10000 }
  );
  await showPanel('Insert');
  await panel.getByRole('tab', { name: 'Elements' }).click();
  await scrollPanel(0);
  await panel.locator('.insert-group[data-group="columns"] [data-refused]').first().waitFor({ timeout: 10000 });
  await shot('refused', `${LAYOUTS} [data-refused]`);
}

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.startsWith('layouts-') && f.endsWith('.png')).length;
console.log(`column layouts capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');

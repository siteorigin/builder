// Design capture for the Inspector's Style section as a whole (StyleControls.tsx, StatePicker.tsx,
// BackgroundImageControl.tsx, FocusEditor.tsx): the scope pickers at the top and the grouped style rows under them, on
// a section, a part and a basic element, at rest, with changes set, in one size, a state and a container width, with
// every group open, with an image's focus point and a background picture, in light and dark, at the dock's default
// width and at its narrowest. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/style-tab.mjs
//
// Each state is checked on screen after it settles, and the harness throws rather than write an image of a state
// that did not render. Files are named `{state}--{theme}.png` and show the dock from its top to the end of the Style
// section (or the dock's foot).
import { mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, launch, openInspector, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('style tab capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'style-tab');
mkdirSync(OUT, { recursive: true });
const { WORK, cleanup } = scratch('design-style-tab');
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const DARK = ['dark'];

const { app, win, errors } = await launch(WORK, {}, { viewport: { width: 1440, height: 3000 } });
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const frame = await createProject(win, {
  name: 'Harbour Lane Studio',
  parentDir: join(WORK, 'sites'),
  starter: 'business',
  sampleImages: true
});
await win.emulateMedia({ reducedMotion: 'reduce' });
const dock = win.locator('#dock-panel-inspect');
const apply = (operations) =>
  win.evaluate((ops) => window.builder.project.apply({ operations: ops }, { label: 'Capture setup' }), operations);
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());

/** The dock from its top to the end of the Style section's controls, in each theme; every `checks` selector must show. */
async function shot(state, checks, themes = BOTH) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await win.mouse.move(700, 2990);
    await win.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
    await pause(300);
    for (const check of [].concat(checks)) {
      if (
        !(await dock
          .locator(check)
          .first()
          .isVisible()
          .catch(() => false))
      )
        throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    }
    const panel = await dock.boundingBox();
    const end = await dock.locator('.style-controls').last().boundingBox();
    // From the Style section's own heading: the inspector's header and Content sections above it are other surfaces.
    const head = await dock.locator('.section:has(.style-controls) > .row').last().boundingBox();
    if (!panel || !end || !head) throw new Error(`state "${state}" (${theme}) has no style controls; refusing to write`);
    const top = Math.max(panel.y, head.y - 6);
    const bottom = Math.min(end.y + end.height + 16, panel.y + panel.height);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, clip: { x: panel.x, y: top, width: panel.width, height: bottom - top } });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}

/** Opens a Style section and brings it to the top of the inspector, under the sticky header. */
async function openStyle(id) {
  for (let i = 0; i < 2; i++) {
    await win.evaluate((sid) => window.dispatchEvent(new CustomEvent('inspector-open-section', { detail: sid })), id);
    await pause(450);
  }
  await dock.locator('.style-controls').first().waitFor({ timeout: 15000 });
}

const styleSelect = (label) => dock.locator(`select[aria-label="${label}"]`).first();
async function pickToken(label, index = 0) {
  const sel = styleSelect(label);
  const tokens = await sel.locator('optgroup[label="Site styles"] option').evaluateAll((os) => os.map((o) => o.value));
  if (!tokens.length) throw new Error(`no tokens offered for ${label}`);
  await sel.selectOption(tokens[Math.min(index, tokens.length - 1)]);
  await pause(500);
}
async function typed(label, value) {
  const input = dock.locator(`input[aria-label^="${label}"]`).first();
  await input.fill(value);
  await input.press('Enter');
  await pause(400);
}
const sizeRadio = (name) => dock.getByRole('radiogroup', { name: 'Edit styles for' }).getByRole('radio', { name: new RegExp(`^${name}`) });
/** A choice in one of the scope band's menus (State, Container width): opens it and picks the item. */
async function bandMenu(trigger, name) {
  await dock.locator(trigger).first().click();
  await win.waitForTimeout(250);
  await win
    .getByRole('menuitemradio', { name: new RegExp(`^${name}`) })
    .first()
    .click();
}
const stateRadio = (name) => ({ click: () => bandMenu('.style-state-trigger', name) });
/** Container width shows outside a query container only once More style options asks for it (#4047). */
async function showContainer() {
  const more = dock.locator('.style-scope-more').first();
  if (!(await more.count())) return;
  await more.click();
  await win.waitForTimeout(250);
  await win
    .getByRole('menuitem', { name: /^Style by container width/ })
    .first()
    .click();
  await win.waitForTimeout(250);
}
async function clearSelection() {
  await win.mouse.click(700, 2990);
  for (let i = 0; i < 4; i++) await win.keyboard.press('Escape');
  await pause(400);
}
const openRail = async (name) => {
  const b = win.locator(`.rail [aria-label="${name}"]`);
  if ((await b.getAttribute('aria-pressed')) !== 'true') await b.click();
  await pause(300);
};
async function resizeDock(width) {
  const seam = win.locator('.seam.right .resizer');
  const now = Number(await seam.getAttribute('aria-valuenow'));
  const b = await seam.boundingBox();
  await win.mouse.move(b.x + b.width / 2, b.y + 300);
  await win.mouse.down();
  await win.mouse.move(b.x + b.width / 2 + (now - width), b.y + 300, { steps: 6 });
  await win.mouse.up();
  await pause(300);
  const got = Number(await seam.getAttribute('aria-valuenow'));
  if (Math.abs(got - width) > 2) throw new Error(`dock is ${got}px wide, wanted ${width}`);
}
const dockWidth = async () => Number(await win.locator('.seam.right .resizer').getAttribute('aria-valuenow'));
console.log('default dock width', await dockWidth());

// ---- A section: the split hero ----
async function selectHero() {
  await clearSelection();
  await frame.locator('h1').first().click();
  await openInspector(win);
  await pause(700);
  await openStyle('style');
}
await selectHero();
await shot('section-rest', ['.style-row', '.style-scope']);

await pickToken('Vertical padding', 2);
await pickToken('Background', 1);
await typed('Background strength', '60');
await openStyle('style');
await shot('section-changed', ['.style-row.set', '.style-strength']);

// One screen size picked, with a change of its own there.
await sizeRadio('Phone').click();
await pause(400);
await pickToken('Vertical padding', 0);
await openStyle('style');
await shot('section-phone', ['.style-row.set', '.style-scope-note'], LIGHT);
// The toolbar's Desktop shows the desktop again and goes back to All sizes (#4139).
await win.locator('.toolbar .segmented[aria-label="Preview width"] [role="radio"][aria-label="Desktop"]').click();
await pause(300);

// A state chosen, with a change of its own.
await stateRadio('Hover').click();
await pause(400);
await pickToken('Background', 2).catch(() => console.log('section: no Background in hover'));
await openStyle('style');
await shot('section-hover', ['.style-state-trigger.on[data-state="hover"]'], LIGHT);
await stateRadio('Default').click();
await pause(300);

// A container width chosen, shown first where it is hidden.
await showContainer();
await bandMenu('.style-container-trigger', 'Narrow container');
await pause(400);
await openStyle('style');
await shot('section-container', ['.style-scope-note'], DARK);
await sizeRadio('All sizes').click();
await pause(300);

// ---- A part: every card's title in the services grid ----
await clearSelection();
await openRail('Layers');
const gridRow = win.locator('.list-item', { hasText: 'Services grid' }).first();
await gridRow.click();
await pause(600);
if ((await gridRow.getAttribute('aria-expanded')) !== 'true')
  await gridRow
    .locator('.tree-toggle')
    .click()
    .catch(() => {});
await pause(400);
await win.locator('.list-item', { hasText: 'Card title' }).first().click();
await pause(800);
await openInspector(win);
await openStyle('part-style');
await shot('part-rest', ['.style-row']);

// ---- A basic element: a Stack ----
async function addBasic(name) {
  await clearSelection();
  await openRail('Insert');
  await win.locator('.insert-tile.basic', { hasText: name }).first().click();
  await pause(1200);
  await openInspector(win);
  await pause(300);
}
await addBasic('Stack');
await openStyle('prim-style');
await pickToken('Gap', 1);
await openStyle('prim-style');
await shot('element-rest', ['.style-row.set', '.style-group-toggle', '.style-group-more']);
// Effects: a transform and an animated change.
await dock.locator('[data-group="motion"] :is(.style-group-toggle, .style-group-more)').click();
await pause(400);
await typed('Scale', '1.05');
await typed('Rotate', '-2');
await dock.locator('[data-transition-add]').first().click();
await pause(500);
await dock
  .locator('[data-group="motion"]')
  .first()
  .evaluate((el) => el.scrollIntoView({ block: 'start' }));
await pause(300);
// The motion group, from its heading to the end of the list.
{
  const panelBox = await dock.boundingBox();
  for (const theme of DARK) {
    await win.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await win.mouse.move(700, 2990);
    await pause(300);
    if (!(await dock.locator('.style-transition-layer').first().isVisible()))
      throw new Error('element-effects did not render; refusing to write');
    const group = await dock.locator('[data-group="motion"]').first().boundingBox();
    const end = await dock.locator('.style-controls').last().boundingBox();
    const top = Math.max(panelBox.y, group.y - 8);
    const path = join(OUT, `element-effects--${theme}.png`);
    await win.screenshot({
      path,
      clip: { x: panelBox.x, y: top, width: panelBox.width, height: Math.min(end.y + end.height + 16, panelBox.y + panelBox.height) - top }
    });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}
// Every group open at once: the longest the list gets.
const closed = dock.locator(':is(.style-group-toggle, .style-group-more)[aria-expanded="false"]');
while (await closed.count()) {
  await closed.first().click();
  await pause(150);
}
await openStyle('prim-style');
await shot('element-all', ['.style-row.set', '.style-row[data-prop="paddingBlockStart"]']);
// The same list with the dock at its narrowest.
const wide = await dockWidth();
await resizeDock(300);
await openStyle('prim-style');
await shot('narrow-element-all', ['.style-row.set'], DARK);
await resizeDock(wide);

// A background picture with an overlay on the Stack.
const asset = Object.keys((await snapshot()).state.assets.assets).find(Boolean);
if (!asset) throw new Error('the starter has no sample images');
/** The home page node the harness added: the element with a Gap set (the Stack), or the one image node. */
const added = async (kind) => {
  const found = await win.evaluate(async (k) => {
    const s = await window.builder.project.snapshot();
    const page = s.state.pages[s.state.site.homePageId];
    const node = Object.values(page.nodes)
      .filter((n) => (k === 'image' ? n.kind === 'image' : n.kind === 'element' && n.styles?.base?.gap !== undefined))
      .pop();
    return node ? { owner: { kind: 'page', id: page.id }, nodeId: node.id } : null;
  }, kind);
  if (!found) throw new Error(`the added ${kind} is not on the home page`);
  return found;
};
const stack = await added('stack');
const r1 = await apply([
  {
    type: 'node.setStyle',
    ...stack,
    scope: 'base',
    property: 'backgroundImage',
    value: {
      layers: [
        { type: 'color', color: 'rgba(0, 0, 0, 0.45)' },
        { type: 'image', assetId: asset, position: '30% 20%' }
      ]
    }
  }
]);
if (!r1.ok) throw new Error(`could not set the background picture: ${JSON.stringify(r1.error ?? r1)}`);
await pause(800);
await dock.locator('.style-row[data-prop="backgroundImage"] .style-media-options').first().waitFor({ timeout: 15000 });
await dock
  .locator('.style-row[data-prop="backgroundImage"]')
  .first()
  .evaluate((el) => el.scrollIntoView({ block: 'center' }));
await pause(300);
{
  const panelBox = await dock.boundingBox();
  const row = await dock.locator('.style-row[data-prop="backgroundImage"]').first().boundingBox();
  const y = Math.max(panelBox.y, row.y - 60);
  const path = join(OUT, 'element-background--light.png');
  await win.mouse.move(700, 2990);
  await pause(200);
  await win.screenshot({
    path,
    clip: { x: panelBox.x, y, width: panelBox.width, height: Math.min(row.y + row.height + 60, panelBox.y + panelBox.height) - y }
  });
  written.push(path);
  console.log('wrote', path);
}

// ---- A basic element: an Image, empty, then with a picture cropped square ----
await addBasic('Image');
await openStyle('prim-style');
await shot('image-empty', ['.style-row[data-prop="objectPosition"]'], LIGHT);
const image = await added('image');
const r2 = await apply([
  { type: 'node.setContent', ...image, field: 'image', value: { assetId: asset, alt: 'A sample picture' } },
  { type: 'node.setStyle', ...image, scope: 'base', property: 'aspectRatio', value: '1/1' },
  { type: 'node.setStyle', ...image, scope: 'base', property: 'objectPosition', value: '30% 40%' }
]);
if (!r2.ok) throw new Error(`could not set the image: ${JSON.stringify(r2.error ?? r2)}`);
await pause(1200);
await openStyle('prim-style');
await shot('image-focus', ['.focus-pad.is-cropped']);

// ---- The dock at its narrowest ----
await resizeDock(300);
await openStyle('prim-style');
await shot('narrow-image-focus', ['.focus-pad'], LIGHT);
await selectHero();
await shot('narrow-section-changed', ['.style-row.set', '.style-strength'], LIGHT);

if (errors.length) console.log(`page errors:\n${errors.join('\n')}`);
await app.close();
cleanup?.();
const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
console.log(`style tab capture: ${written.length} written, ${files.length} PNGs in ${OUT}`);
if (written.length !== 21) throw new Error(`expected 21 captures, wrote ${written.length}`);

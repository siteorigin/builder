// Design capture for how the size being styled and the size being previewed work together (#4139): the Style section's
// scope band (StyleControls.tsx ScopePicker, StatePicker.tsx) beside the toolbar's preview width (Toolbar.tsx), as an
// author moves between sizes. Whole-window captures at 1440×900, so the toolbar, the canvas and the Inspector are read
// together and the room the band takes from the properties under it shows, plus close-ups of the band. Opt-in only,
// never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/style-scope.mjs
//
// The path it follows: a section at rest; Tablet chosen in the Inspector; a tablet change; Phone chosen in the
// toolbar; another element selected; a new element inserted; All sizes while previewing a phone; the State menu and a
// state; the Container width menu and a range, outside and inside a query container; Phone then Desktop from the
// toolbar; the dock at its narrowest; a width no preset names. Each state is checked on screen after it settles, and
// the harness throws rather than write an image of a state that did not render. Files are named `{state}--{theme}.png`.
import { mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, launch, openInspector, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('style scope capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'style-scope');
mkdirSync(OUT, { recursive: true });
const { WORK, cleanup } = scratch('design-style-scope');
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];

const { app, win, errors } = await launch(WORK);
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

/** What the canvas previews and what the Style section edits, for the log beside each capture. */
const where = () =>
  win.evaluate(() => {
    const named = (g) =>
      g.getAttribute('aria-label') ?? document.getElementById(g.getAttribute('aria-labelledby') ?? '')?.textContent?.trim();
    const sizes = [...document.querySelectorAll('#dock-panel-inspect [role="radiogroup"]')].find((g) => named(g) === 'Edit styles for');
    const scope = document.querySelector('#dock-panel-inspect .style-scope');
    const panel = document.querySelector('#dock-panel-inspect')?.getBoundingClientRect();
    const rows = [...document.querySelectorAll('#dock-panel-inspect .style-row')].filter((r) => {
      const b = r.getBoundingClientRect();
      return b.height > 0 && panel && b.top >= panel.top && b.bottom <= panel.bottom;
    }).length;
    return {
      toolbar:
        document.querySelector('.toolbar .segmented[aria-label="Preview width"] [aria-checked="true"]')?.getAttribute('aria-label') ??
        'custom',
      width: document.querySelector('.width-input')?.value,
      edit: sizes?.querySelector('[role="radio"][aria-checked="true"]')?.getAttribute('aria-label') ?? null,
      state: document.querySelector('#dock-panel-inspect .style-state-trigger')?.getAttribute('aria-label') ?? null,
      container: document.querySelector('#dock-panel-inspect .style-container-trigger')?.getAttribute('aria-label') ?? null,
      note: document.querySelector('#dock-panel-inspect .style-scope-note')?.textContent?.trim() ?? null,
      band: scope ? Math.round(scope.getBoundingClientRect().height) : null,
      rowsInView: rows
    };
  });

/**
 * The whole window (`area: 'window'`) or the dock from its top down `height` px, widened `left` px past its left edge
 * (for a menu that opens over the canvas); every `checks` selector must show. `still` leaves the pointer and focus where
 * they are, for a menu left open.
 */
async function shot(state, checks, { themes = BOTH, area = 'window', height = 560, left = 0, still = false } = {}) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    if (!still) {
      await win.mouse.move(700, 895);
      await win.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
    }
    await pause(350);
    for (const check of [].concat(checks)) {
      if (
        !(await win
          .locator(check)
          .first()
          .isVisible()
          .catch(() => false))
      )
        throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    }
    const path = join(OUT, `${state}--${theme}.png`);
    if (area === 'window') await win.screenshot({ path });
    else if (area === 'toolbar') {
      // The toolbar's centre: the preview widths, the width field and the mode, at twice the size for the small marks.
      const tray = await win.locator('.toolbar .segmented[aria-label="Preview width"]').boundingBox();
      if (!tray) throw new Error(`state "${state}" (${theme}) has no preview widths; refusing to write`);
      await win.screenshot({ path, scale: 'device', clip: { x: tray.x - 16, y: tray.y - 10, width: 300, height: tray.height + 20 } });
    } else {
      const panel = await dock.boundingBox();
      if (!panel) throw new Error(`state "${state}" (${theme}) has no Inspector; refusing to write`);
      await win.screenshot({
        path,
        clip: { x: panel.x - left, y: panel.y, width: panel.width + left, height: Math.min(height, panel.height) }
      });
    }
    written.push(path);
    console.log('wrote', path, JSON.stringify(await where()));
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
  await pause(600);
}
/** A size in the Inspector's Edit styles for. */
const sizeRadio = (name) =>
  dock
    .getByRole('radiogroup', { name: 'Edit styles for' })
    .first()
    .getByRole('radio', { name: new RegExp(`^${name}`) });
/** A preview width preset in the toolbar. */
const device = (name) => win.locator(`.toolbar .segmented[aria-label="Preview width"] [role="radio"][aria-label="${name}"]`);
/** Opens one of the band's menus (State, Container width). */
async function openMenu(trigger) {
  await dock.locator(trigger).first().click();
  await pause(300);
}
/** A choice in one of the band's menus. */
async function chooseIn(trigger, name) {
  await openMenu(trigger);
  await win
    .getByRole('menuitemradio', { name: new RegExp(`^${name}`) })
    .first()
    .click();
}
const chooseState = (name) => chooseIn('.style-state-trigger', name);
/** Container width shows outside a query container only once More style options asks for it (#4047). */
async function showContainer() {
  const more = dock.locator('.style-scope-more').first();
  if (!(await more.count())) return;
  await more.click();
  await pause(300);
  await win
    .getByRole('menuitem', { name: /^Style by container width/ })
    .first()
    .click();
  await pause(300);
}
async function clearSelection() {
  await win.mouse.click(700, 895);
  for (let i = 0; i < 4; i++) await win.keyboard.press('Escape');
  await pause(400);
}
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

// ---- A section at rest: All sizes, Desktop preview ----
await clearSelection();
await frame.locator('h1').first().click();
await openInspector(win);
await pause(700);
await openStyle('style');
await shot('rest', ['.style-scope', '.style-row']);
await shot('band-rest', ['.style-scope'], { themes: LIGHT, area: 'dock' });

// ---- Tablet chosen in the Inspector ----
await sizeRadio('Tablet').click();
await pause(900);
await openStyle('style');
await shot('tablet-from-inspector', ['.style-scope'], { themes: LIGHT });
await shot('band-tablet', ['.style-scope'], { themes: BOTH, area: 'dock' });

// ---- A change for tablets ----
await pickToken('Vertical padding', 0);
await openStyle('style');
await shot('tablet-changed', ['.style-row.set'], { themes: LIGHT });
await shot('toolbar-tablet', ['.toolbar .narrowed-pencil'], { themes: BOTH, area: 'toolbar' });

// ---- Phone chosen in the toolbar ----
await device('Phone').click();
await pause(1200);
await openStyle('style');
await shot('phone-from-toolbar', ['.style-scope'], { themes: LIGHT });

// ---- Another element selected ----
await clearSelection();
await frame.locator('h2').first().click();
await pause(900);
await openInspector(win);
await openStyle('style');
await shot('next-element', ['.style-scope'], { themes: LIGHT });

// ---- A new element inserted ----
await clearSelection();
await win.locator('.rail [aria-label="Insert"]').click();
await pause(300);
await win.locator('.insert-tile.basic', { hasText: 'Stack' }).first().click();
await pause(1400);
await openInspector(win);
await openStyle('prim-style');
await shot('inserted', ['.style-scope'], { themes: LIGHT });

// ---- All sizes while previewing a phone ----
await sizeRadio('All sizes').click();
await pause(700);
await shot('band-all-at-phone', ['.style-scope'], { themes: LIGHT, area: 'dock' });

// ---- A state: its menu, then chosen ----
await openMenu('.style-state-trigger');
await shot('menu-state', ['[role="menu"]'], { themes: LIGHT, area: 'dock', left: 120, still: true });
await win.keyboard.press('Escape');
await pause(300);
await chooseState('Hover');
await pause(600);
await shot('band-hover', ['.style-scope'], { themes: LIGHT, area: 'dock' });
await chooseState('Default');
await pause(300);

// ---- A container width: shown from More style options, its menu, then chosen ----
await shot('band-more', ['.style-scope-more'], { themes: LIGHT, area: 'dock' });
await showContainer();
await openMenu('.style-container-trigger');
await shot('menu-container', ['[role="menu"]'], { themes: LIGHT, area: 'dock', left: 160, still: true });
await win.keyboard.press('Escape');
await pause(300);
await chooseIn('.style-container-trigger', 'Narrow container');
await pause(600);
await shot('band-container', ['.style-scope-note'], { themes: ['dark'], area: 'dock' });
await chooseIn('.style-container-trigger', 'Any width');
await pause(400);
// Inside a query container: the Stack made one (Layout's Query container, Its width), a Stack inserted in it.
const layout = dock.locator('.style-group[data-group="layout"] :is(.style-group-toggle, .style-group-more)').first();
if ((await layout.getAttribute('aria-expanded')) !== 'true') await layout.click();
await pause(300);
await styleSelect('Query container').selectOption('inline-size');
await pause(600);
// Insert is still open from the Stack inserted above: its rail button would close it.
const stackTile = win.locator('.insert-tile.basic', { hasText: 'Stack' }).first();
if (!(await stackTile.isVisible().catch(() => false))) await win.locator('.rail [aria-label="Insert"]').click();
await pause(300);
await stackTile.click();
await pause(1400);
await openInspector(win);
await openStyle('prim-style');
await chooseIn('.style-container-trigger', 'Narrow container');
await pause(900);
await shot('band-container-shown', ['.style-scope-note'], { themes: LIGHT, area: 'dock', height: 360 });
await chooseIn('.style-container-trigger', 'Any width');
await pause(400);

// ---- Phone, then Desktop, from the toolbar: back to All sizes ----
await device('Phone').click();
await pause(900);
await device('Desktop').click();
await pause(1200);
await openStyle('prim-style');
await shot('desktop-from-toolbar', ['.style-scope'], { themes: LIGHT });

// ---- The dock at its narrowest, editing one size in a state ----
await device('Tablet').click();
await pause(900);
await chooseState('Hover');
await pause(500);
await resizeDock(300);
await openStyle('prim-style');
await shot('band-narrow', ['.style-scope'], { themes: ['dark'], area: 'dock' });
// A longer state's name at the narrowest dock: All sizes gives way to "All" rather than the name being cut.
await chooseState('Selected');
await pause(500);
await shot('band-narrow-selected', ['.style-scope'], { themes: LIGHT, area: 'dock', height: 360 });

// ---- A width no preset names, one size styled: the width field carries the accent and the pencil ----
const widthInput = win.locator('.width-input');
await widthInput.fill('900');
await widthInput.press('Enter');
await pause(900);
await shot('toolbar-custom', ['.width-field.narrowed .narrowed-pencil'], { themes: LIGHT, area: 'toolbar' });

if (errors.length) console.log(`page errors:\n${errors.join('\n')}`);
await app.close();
cleanup?.();
const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
console.log(`style scope capture: ${written.length} written, ${files.length} PNGs in ${OUT}`);
if (written.length !== 23) throw new Error(`expected 23 captures, wrote ${written.length}`);

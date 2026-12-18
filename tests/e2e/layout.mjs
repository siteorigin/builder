// The editor in the real (hidden) window at its supported minimum, 1100×700 when the display allows: the toolbar fits without
// clipping its primary actions, the canvas keeps a usable width however the splitters are moved, and a
// larger window, or the project opened again, gives the panels back the widths they were given.
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MOD, createProject, eventually, launch, scratch, step } from './harness.mjs';

const { WORK, SHOTS: OUT, cleanup } = scratch('layout');
// No emulated viewport: the page follows the native window, so the sizes below are the window's own.
const { app, win, errors } = await launch(WORK, {}, { viewport: null });
const nativeWindow = await app.browserWindow(win);
const name = 'Field Notes Bookshop and Neighbourhood Reading Room';
await createProject(win, { name, parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });
const dir = (await win.evaluate(() => window.builder.projects.recents())).find((r) => r.name === name).dir;

/** The narrowest the panels may leave the canvas (src/renderer/src/lib/layout.ts). */
const CANVAS_MIN = 440;

const title = 'Winter stock preview and seasonal reading list for members';
await win.evaluate((t) => window.builder.project.apply({ operations: [{ type: 'page.create', title: t }] }, { label: 'Add page' }), title);
await win.locator('.pages-list [data-page]', { hasText: title }).click();
await eventually(async () =>
  assert.match(await win.locator('.toolbar .toolbar-page').innerText(), /Winter stock/, 'the long page is open')
);

step(
  'a new project opens with the Inspector shown and the AI closed (#2964), so the panels measured below are the sidebar and the right panel'
);
const aiToggle = win.locator('.rail-right [data-rail="ai"]');
assert.equal(await aiToggle.getAttribute('aria-pressed'), 'false', 'the AI column is closed');
assert.ok((await win.locator('#editor-dock').isVisible()) && !(await win.locator('#editor-ai').isVisible()), 'the right panel shows alone');

const toolbar = win.locator('.toolbar');
// Width and mode are radios; everything else in the toolbar is a button.
const button = (n) =>
  toolbar.getByRole(['Edit', 'Preview', 'Desktop', 'Tablet', 'Phone'].includes(n) ? 'radio' : 'button', {
    name: n,
    exact: typeof n === 'string'
  });

const layout = () =>
  win.evaluate(() => {
    const r = (sel) => {
      const el = document.querySelector(sel);
      if (!el || !el.checkVisibility()) return null;
      const b = el.getBoundingClientRect();
      return { left: Math.round(b.left), right: Math.round(b.right), width: Math.round(b.width) };
    };
    // Every control in the toolbar that is shown must sit fully inside the window.
    const clipped = [...document.querySelectorAll('.toolbar button, .toolbar input')]
      .filter((el) => el.checkVisibility())
      .filter((el) => {
        const b = el.getBoundingClientRect();
        return b.left < 0 || b.right > innerWidth + 0.5;
      })
      .map((el) => el.getAttribute('aria-label') || el.textContent.trim());
    return {
      inner: innerWidth,
      height: innerHeight,
      doc: document.documentElement.scrollWidth,
      tier: document.querySelector('.toolbar')?.dataset.tier,
      clipped,
      title: r('.toolbar .toolbar-crumbs'),
      chevron: r('.toolbar .toolbar-page .chev'),
      save: r('.toolbar .save-state'),
      center: r('.toolbar-center'),
      exportBtn: r('.toolbar .export-btn'),
      side: r('.side-panel'),
      dock: r('.dock'),
      canvas: r('.canvas'),
      canvasRoom: Math.floor(document.querySelector('.canvas-scroll')?.getBoundingClientRect().width ?? 0),
      frame: r('.frame-box iframe')
    };
  });

const frames = () => win.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
// At fractional scaling on Windows, Electron rounds the frame, its content and Chromium's viewport separately.
const windows = process.platform === 'win32';
const rounded = windows && (await win.evaluate(() => !Number.isInteger(devicePixelRatio)));
const checkSize = (actual, wanted) => {
  if (rounded) assert.ok(actual >= wanted && actual <= wanted + 2, `expected ${wanted}px plus Windows rounding, got ${actual}px`);
  else assert.equal(actual, wanted);
};
/** Wait until the layout has settled: the resize event arrives at the next frame, and the preview re-fits
 *  a frame after that. */
const settled = async (width) => {
  await eventually(async () => {
    const before = await layout();
    await frames();
    checkSize(before.inner, width);
    assert.deepEqual(await layout(), before);
  });
  return layout();
};
/** Size the native window's content area (what the editor gets), as dragging the window's corner would. */
const size = async (width, height) => {
  const content = await nativeWindow.evaluate(
    (b, [w, h]) => {
      b.setContentSize(w, h);
      const c = b.getContentBounds();
      return { width: c.width, height: c.height };
    },
    [width, height]
  );
  checkSize(content.width, width);
  checkSize(content.height, height);
  const result = await settled(width);
  checkSize(result.height, height);
  return result;
};
/** Zoom the interface, as View › Zoom In does: the same window then has fewer CSS pixels. */
const zoomUi = async (factor, cssWidth) => {
  await nativeWindow.evaluate((b, f) => b.webContents.setZoomFactor(f), factor);
  return settled(cssWidth);
};

/** The toolbar fits: nothing past the window edge, and the identity never runs into its neighbours. */
const assertToolbarFits = (l, where) => {
  assert.ok(l.doc <= l.inner, `${where}: the editor is no wider than the window (${l.doc}px in ${l.inner}px)`);
  assert.deepEqual(l.clipped, [], `${where}: no toolbar control runs past the window edge`);
  assert.ok(l.exportBtn && l.exportBtn.right <= l.inner, `${where}: Export is fully visible`);
  assert.ok(l.chevron.right <= l.title.right, `${where}: the page switcher's chevron stays inside it`);
  assert.ok(
    l.title.right <= l.save.left && l.save.right <= l.center.left,
    `${where}: the page switcher and save state stay clear of each other and of the centre controls`
  );
};

/** Drag a splitter by dx pixels in ten steps, the first a fast 10% of the way (over the preview frame). */
const drag = async (splitter, dx) => {
  const b = await splitter.boundingBox();
  const x = b.x + b.width / 2;
  // The frame width handle shares the middle of the seam.
  const y = b.y + b.height / 4;
  await win.mouse.move(x, y);
  await win.mouse.down();
  for (let i = 1; i <= 10; i++) await win.mouse.move(x + (dx * i) / 10, y);
  await win.mouse.up();
  assert.equal(await win.locator('.resizer.dragging').count(), 0, 'the drag has ended');
};
const panels = async () => {
  const l = await layout();
  return { side: l.side.width, dock: l.dock.width };
};
const press = async (splitter, key, times = 1) => {
  await splitter.focus();
  for (let i = 0; i < times; i++) await win.keyboard.press(key);
};
const LEFT = win.getByRole('separator', { name: 'Resize sidebar' });
const RIGHT = win.getByRole('separator', { name: 'Resize right panel' });

step('the native window stops at its minimum, which fits the work area, and the toolbar fits there');
const workArea = await app.evaluate(
  ({ screen }, bounds) => screen.getDisplayMatching(bounds).workAreaSize,
  await nativeWindow.evaluate((b) => b.getBounds())
);
const smallest = await nativeWindow.evaluate((b) => {
  b.setSize(400, 300);
  const c = b.getContentBounds();
  return { minimum: b.getMinimumSize(), size: b.getSize(), content: { width: c.width, height: c.height } };
});
const room = [workArea.width, workArea.height];
const normal = [1100, 700];
assert.deepEqual(
  smallest.minimum,
  normal.map((n, i) => Math.min(n, room[i] - (windows ? 3 : 0)))
);
smallest.size.forEach((n, i) => assert.ok(n <= room[i], `the window fits the display even with the native frame (${n} in ${room[i]})`));
if (windows) {
  // Windows counts its invisible resize borders in the window's size. 125% gives 1102. At 225% the frame
  // uses all three pixels reserved above the reduced minimum, and still has to fit the work area.
  smallest.size.forEach((v, i) =>
    assert.ok(
      v >= smallest.minimum[i] && v - smallest.minimum[i] <= (smallest.minimum[i] < normal[i] ? 3 : 2),
      `the window will not go smaller than its minimum (${smallest.size})`
    )
  );
} else assert.deepEqual(smallest.size, smallest.minimum, 'the window will not go smaller than its minimum');
// On macOS the content fills the window; a title bar elsewhere takes some of it.
const minimum = await settled(smallest.content.width);
assertToolbarFits(minimum, `the smallest window (${minimum.inner}px of content)`);
if (windows) assert.equal(minimum.tier, 'overflow', 'the window controls leave room for the combined menu');

// On Windows the caption buttons share the toolbar. Choose a width that crosses from compact to overflow at 110%.
const compactWidth = windows ? 1232 : 1100;
const zoomedWidth = Math.round(compactWidth / 1.1);
step(`compact toolbar at ${compactWidth}×700 with long names and both panels open`);
let l = await size(compactWidth, 700);
await win.screenshot({ path: join(OUT, `layout-${compactWidth}.png`) });
console.log(JSON.stringify(l));
assert.ok(l.side && l.dock, 'both panels are open');
assert.equal(l.tier, 'compact');
assertToolbarFits(l, `${compactWidth}px`);
for (const n of [/^Undo/, /^Redo/, 'Edit', 'Preview', 'Desktop', 'Tablet', 'Phone', 'App', 'Publish'])
  assert.ok(await button(n).isVisible(), `${n} stays in the toolbar`);
for (const n of ['Sidebar', 'Right panel', 'AI'])
  assert.equal(await button(n).count(), 0, `${n} is the rails’ to show and hide, not the toolbar’s (#2966)`);
assert.ok(await toolbar.locator('.zoom-btn').isVisible(), 'Zoom stays in the toolbar');
assert.equal(await button('More').count(), 0, 'nothing needs a More menu yet');
for (const mode of ['Edit', 'Preview']) {
  assert.equal(await button(mode).innerText(), mode, `the compact toolbar keeps the ${mode} label`);
  assert.equal(await button(mode).locator('svg').count(), 0, `the compact toolbar drops the ${mode} glyph`);
}
await button('Preview').click();
await eventually(async () =>
  assert.equal(await button('Preview').getAttribute('aria-checked'), 'true', 'the compact Preview button works')
);
await button('Edit').click();
await eventually(async () => assert.equal(await button('Edit').getAttribute('aria-checked'), 'true', 'the compact Edit button works'));

step('the same with a file conflict notice, the widest save state');
const pageFile = join(dir, 'src', 'routes', '+page.svelte');
appendFileSync(pageFile, '\n<!-- edited outside the app -->\n');
await win.evaluate(async () => {
  const s = await window.builder.project.snapshot();
  await window.builder.project.apply(
    { operations: [{ type: 'page.update', pageId: s.state.site.homePageId, description: 'Second-hand and new books, open every day.' }] },
    { label: 'Describe home' }
  );
});
await button('File conflict').waitFor({ timeout: 15000 });
l = await layout();
await win.screenshot({ path: join(OUT, `layout-${compactWidth}-conflict.png`) });
console.log(JSON.stringify(l));
assertToolbarFits(l, `${compactWidth}px with a conflict`);
assert.ok(l.title.width >= 140, `the page switcher keeps room for the names (${l.title.width}px)`);

step('a zoomed-in interface combines Zoom and Preview colors, and App settings stay in the App menu');
const palette = await win.evaluate(() =>
  window.builder.project.apply({
    operations: [{ type: 'token.setColorScheme', mode: 'system' }],
    label: 'Enable the dark palette'
  })
);
assert.ok(palette.ok, 'the site has both palettes');
l = await zoomUi(1.1, zoomedWidth);
await win.screenshot({ path: join(OUT, `layout-${compactWidth}-zoom110.png`) });
assert.equal(l.tier, 'overflow');
assertToolbarFits(l, `${compactWidth}px at 110%`);
assert.equal(await toolbar.locator('.scheme-btn').count(), 0, 'Preview colors moved into Zoom’s menu');
assert.equal(await button('Settings').count(), 0, 'the toolbar has no Settings gear (#2888)');
const combinedZoom = button(/^Zoom: .*; preview colors:/);
await combinedZoom.waitFor();
assert.equal(await combinedZoom.getAttribute('aria-haspopup'), 'menu');
await combinedZoom.focus();
await win.keyboard.press('Enter');
const menu = win.getByRole('menu', { name: 'Zoom and preview colors', exact: true });
await menu.waitFor();
// The open menu is modal, so the rest of the toolbar is hidden from assistive technology.
assert.equal(
  await toolbar.getByRole('button', { name: /^Zoom: .*; preview colors:/, includeHidden: true }).getAttribute('aria-expanded'),
  'true',
  'Zoom says its menu is open'
);
const fitChoice = win.getByRole('menuitemradio', { name: /^Fit to window/ });
assert.equal(await fitChoice.getAttribute('aria-checked'), 'true', 'the current zoom is checked');
for (const label of ['50%', '75%', '125%', 'This computer’s setting', 'Light colors', 'Dark colors']) {
  assert.equal(await menu.getByRole('menuitemradio', { name: label, exact: true }).count(), 1, label);
}
// 100% names its key (#4198), as Zoom in and Zoom out do.
assert.equal(await menu.getByRole('menuitemradio', { name: /^100%/ }).count(), 1, '100%');
const stepLabel = async (name) => (await menu.getByRole('menuitem', { name }).innerText()).replace(/\s+/g, ' ').trim();
assert.match(await stepLabel(/^Zoom in/), /^Zoom in (⇧⌘9|Ctrl\+Shift\+9)$/);
assert.match(await stepLabel(/^Zoom out/), /^Zoom out (⇧⌘8|Ctrl\+Shift\+8)$/);
assert.equal(await menu.getByRole('menuitem', { name: /^Column grid settings/ }).count(), 1);
assert.equal(await menu.getByRole('menuitem', { name: /^App settings/ }).count(), 0, 'App settings stay in App');
await menu.getByRole('menuitemradio', { name: '125%' }).click();
await eventually(async () => assert.equal((await layout()).frame.width, 1600, 'choosing 125% zooms the preview'));
await combinedZoom.click();
await win.getByRole('menuitemradio', { name: /^Fit to window/ }).click();
await eventually(async () => {
  const x = await layout();
  assert.equal(x.frame.width, x.canvasRoom - 56, 'Fit fits the preview to the canvas again');
});
// Zoom shows the scale Fit calculated for the 1280px preset, without a second scale label on the canvas.
const widthLabel = win.locator('.frame-width-label:not(.measure)');
const fittedScale = async () => `${Math.round(Math.min(1, (await layout()).frame.width / 1280) * 100)}%`;
await eventually(async () => assert.equal(await combinedZoom.innerText(), await fittedScale(), 'Zoom shows the scale Fit calculated'));
assert.equal((await widthLabel.innerText()).trim(), '', 'the canvas does not repeat the scale');
await combinedZoom.click();
await win.getByRole('menuitemradio', { name: '100%' }).click();
await eventually(async () =>
  assert.equal((await widthLabel.innerText()).trim(), '', 'at a fixed zoom and a preset width it says nothing the toolbar does not')
);
await combinedZoom.click();
await win.getByRole('menuitemradio', { name: /^Fit to window/ }).click();
await eventually(async () => assert.equal(await combinedZoom.innerText(), await fittedScale()));

step('the canvas’s keys zoom it a step, to 100% and back to Fit, and switch Edit and Preview, from the editor and the page (#4198)');
const zoomShows = (text) => eventually(async () => assert.equal(await combinedZoom.innerText(), text));
const modeIs = (name) =>
  eventually(async () => assert.equal(await win.getByRole('radio', { name, exact: true }).getAttribute('aria-checked'), 'true', name));
// Fit draws at a scale of its own: the level above it is the next one past what Zoom shows.
const levelAbove = async () => {
  const shown = parseInt(await fittedScale(), 10);
  return `${[50, 75, 100, 125].find((z) => z > shown)}%`;
};
const fitted = () =>
  eventually(async () => {
    const x = await layout();
    assert.equal(x.frame.width, x.canvasRoom - 56, 'Fit fits the preview to the canvas');
    assert.equal(await combinedZoom.innerText(), await fittedScale());
  });
// Zoom's own Zoom in steps from Fit.
const above = await levelAbove();
await combinedZoom.click();
await win.getByRole('menuitem', { name: /^Zoom in/ }).click();
await zoomShows(above);
await combinedZoom.focus();
await win.keyboard.press(`${MOD}+Shift+Digit0`);
await zoomShows('100%');
await win.keyboard.press(`${MOD}+Shift+Digit9`);
await zoomShows('125%');
await win.keyboard.press(`${MOD}+Shift+Digit8`);
await zoomShows('100%');
await win.keyboard.press(`${MOD}+Shift+Digit9`);
await zoomShows('125%');
await win.keyboard.press(`${MOD}+Shift+Digit1`);
await fitted();
// Never from text being typed in the editor.
await win.evaluate(() => {
  const field = document.createElement('input');
  field.id = 'typing-4198';
  document.body.append(field);
  field.focus();
});
if (process.platform === 'win32') {
  // AltGr can produce the panel keys while typing. Check the event after it has reached the editor.
  const field = win.locator('#typing-4198');
  await field.evaluate((el) => {
    el.presses = [];
    el.addEventListener('keydown', (e) => {
      if (e.code === 'Backslash') el.presses.push(e);
    });
  });
  await win.keyboard.press('Control+Alt+Backslash');
  await win.keyboard.press('Control+Alt+Shift+Backslash');
  assert.deepEqual(
    await field.evaluate((el) => el.presses.map((e) => [e.key, e.defaultPrevented])),
    [
      ['\\', false],
      ['|', false]
    ],
    'Ctrl+Alt leaves the backslash and pipe to the field'
  );
}
for (const key of ['Digit0', 'Digit9', 'KeyP']) await win.keyboard.press(`${MOD}+Shift+${key}`);
await win.waitForTimeout(300);
await fitted();
await modeIs('Edit');
await win.evaluate(() => document.getElementById('typing-4198').remove());
await combinedZoom.focus();
await win.keyboard.press(`${MOD}+Shift+KeyP`);
await modeIs('Preview');
// With the page focused the editor never sees the key: the main process passes the real key press on.
await win.locator('.frame-box iframe').evaluate((f) => f.contentWindow.focus());
await eventually(async () =>
  assert.equal(await win.evaluate(() => document.activeElement?.tagName), 'IFRAME', 'the preview frame has focus')
);
const pressOnPage = (keyCode) =>
  nativeWindow.evaluate(
    ({ webContents: wc }, { mac, keyCode }) => {
      const modifiers = [mac ? 'meta' : 'control', 'shift'];
      wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
      wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    },
    { mac: process.platform === 'darwin', keyCode }
  );
// The page never sees them: they are the editor's over the canvas.
const page = await (await win.$('.frame-box iframe')).contentFrame();
await page.evaluate(() => {
  window.__keysSeen = [];
  addEventListener('keydown', (e) => window.__keysSeen.push(e.code), true);
});
const abovePreview = await levelAbove();
await pressOnPage('9');
await zoomShows(abovePreview);
await pressOnPage('1');
await fitted();
await pressOnPage('P');
await modeIs('Edit');
// The preview size steps one preset per press (#6985), from the page and the editor, from a width between two presets.
const previewIs = (width) =>
  eventually(async () => assert.equal(await toolbar.locator('.width-input').inputValue(), String(width), `the preview is ${width}px`));
await toolbar.locator('.width-input').fill('1000');
await toolbar.locator('.width-input').press('Enter');
await previewIs(1000);
await win.locator('.frame-box iframe').evaluate((f) => f.contentWindow.focus());
await pressOnPage('H');
await previewIs(834);
await win.waitForTimeout(300);
await previewIs(834);
await pressOnPage('O');
await previewIs(1280);
await combinedZoom.focus();
await win.keyboard.press(`${MOD}+Shift+KeyO`);
await previewIs(1920);
await win.keyboard.press(`${MOD}+Shift+KeyO`);
await win.keyboard.press(`${MOD}+Shift+KeyH`);
await previewIs(1280);
assert.deepEqual(await page.evaluate(() => window.__keysSeen), [], 'the page never sees the canvas’s keys');
await button('App').click();
await win.getByRole('menuitem', { name: 'App settings…' }).click();
await win.getByRole('dialog', { name: 'App settings' }).waitFor();
await win.keyboard.press('Escape');
await win.getByRole('dialog').waitFor({ state: 'detached' });

step('the combined menu closes when the toolbar widens and sends focus to Zoom');
await combinedZoom.focus();
await win.keyboard.press('Enter');
await menu.waitFor();
await eventually(async () =>
  assert.ok(await win.evaluate(() => !!document.activeElement?.closest('[role="menu"]')), 'the keyboard is in the menu')
);
l = await zoomUi(1, compactWidth);
assert.equal(l.tier, 'compact');
await eventually(async () => assert.equal(await win.getByRole('menu').count(), 0, 'the combined menu closed with its button'));
const focusedLabel = () => win.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '');
await eventually(async () =>
  assert.match(await focusedLabel(), /^Zoom: fit to window, \d+%$/, 'focus moved from the menu to standalone Zoom')
);
await toolbar.locator('.zoom-btn').focus();
await zoomUi(1.1, zoomedWidth);
await eventually(async () => assert.match(await focusedLabel(), /^Zoom: .*; preview colors:/, 'focus moves to the combined Zoom control'));
await zoomUi(1, compactWidth);
await eventually(async () => assert.match(await focusedLabel(), /^Zoom: fit to window, \d+%$/, 'focus returned to standalone Zoom'));

step('the page switcher stays open across a change of toolbar layout');
await toolbar.locator('.toolbar-page').click();
const pages = win.getByRole('menu', { name: 'Pages' });
await pages.waitFor();
l = await size(1400, 720);
assert.equal(l.tier, 'full');
assert.ok(await pages.isVisible(), 'the page switcher menu is still open');
await win.keyboard.press('Escape');
await pages.waitFor({ state: 'detached' });

step('the full toolbar comes back in a wider window');
assert.equal(l.tier, 'full');
assertToolbarFits(l, '1400px');
assert.equal(await button('Edit').innerText(), 'Edit', 'the Edit label is back');
assert.equal(await button('Preview').innerText(), 'Preview', 'the Preview label is back');
assert.ok(await toolbar.locator('.zoom-btn').isVisible(), 'Zoom is back in the toolbar');
assert.equal(await button('More').count(), 0, 'More has gone');

step('the editor keeps the canvas visible at 200% interface zoom');
await size(1100, 700);
const beforeNarrow = await layout();
l = await zoomUi(2, 550);
assert.ok(l.canvas.width >= 150, `the canvas has room even when zoomed (${l.canvas.width}px)`);
assert.ok(!l.side && l.dock, 'the right panel stays open and the sidebar gives the canvas room');
assert.equal(await win.locator('.rail-right [data-rail="inspect"]').getAttribute('aria-pressed'), 'true');
// The project's name may give way here, and the App menu then carries its actions.
const canvasBox = await win.locator('.canvas').boundingBox();
const tooltip = win.locator('.tip').first();
for (const action of [button('App'), toolbar.locator('.toolbar-page'), button('Desktop'), button('Publish')]) {
  // The preceding trial can hover a control and open its tooltip. Approach each one from the canvas.
  await win.mouse.move(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2);
  if (await tooltip.isVisible()) await win.keyboard.press('Escape');
  await tooltip.waitFor({ state: 'hidden' });
  await action.click({ trial: true });
}
await win.screenshot({ path: join(OUT, 'layout-1100-zoom200.png') });

l = await zoomUi(1, 1100);
assert.deepEqual(
  { side: l.side, dock: l.dock },
  { side: beforeNarrow.side, dock: beforeNarrow.dock },
  'zooming out restores both panel widths'
);
// A control in the Inspector: the right panel has no tabs of its own since the right rail (#2965).
const tab = win.locator('#dock-panel-inspect :is(button, input, select, textarea):visible').first();
await tab.focus();
l = await zoomUi(2, 550);
// 550 - 96 for the two rails - 300 for the right panel at its minimum leaves the canvas 154px.
assert.ok(!l.side && l.dock && l.canvas.width >= 150, 'an already focused right panel keeps its place');
assert.ok(await tab.evaluate((el) => el === document.activeElement), 'focus stays in the right panel during zoom');
const layers = win.locator('.rail').getByRole('button', { name: 'Layers', exact: true });
await layers.focus();
await win.keyboard.press('Enter');
l = await settled(550);
assert.ok(l.side && !l.dock && l.canvas.width >= 200, 'switching to Layers keeps the preview and closes the other panel');
await win.locator('.rail-right [data-rail="inspect"]').click();
l = await settled(550);
assert.ok(!l.side && l.dock && l.canvas.width >= 150, 'the right panel can be reopened directly at this zoom');
await zoomUi(1, 1100);
const pagesRail = win.locator('.rail').getByRole('button', { name: 'Pages', exact: true });
if ((await pagesRail.getAttribute('aria-pressed')) !== 'true') await pagesRail.click();

step('splitters stop before the canvas gets too narrow');
l = await size(1100, 700);
// Keep the exact canvas limit at every display scale. Only the panels get the extra pixels Windows rounded up.
const panelRoom = l.inner - 2 * 48 - CANVAS_MIN;
const maxSide = panelRoom - 300;
const maxDock = panelRoom - 200;
// The defaults give way to leave more canvas room. Manually resized panels can use the room above the canvas minimum.
assert.deepEqual(await panels(), { side: 200, dock: 300 }, 'both default panels give way at the minimum window width');
await press(LEFT, 'ArrowRight');
assert.deepEqual(await panels(), { side: 216, dock: 300 }, 'an arrow key widens the sidebar by 16px');
await press(LEFT, 'ArrowLeft');
assert.deepEqual(await panels(), { side: 200, dock: 300 }, 'and narrows it by 16px');
await drag(LEFT, 400);
assert.deepEqual(
  await panels(),
  { side: maxSide, dock: 300 },
  'the sidebar stops where the canvas reaches its minimum, and the dock keeps its width'
);
await drag(RIGHT, -400);
assert.deepEqual(await panels(), { side: 200, dock: maxDock }, 'the dock may take the sidebar down to its minimum, and no further');
l = await settled(l.inner);
await win.screenshot({ path: join(OUT, 'layout-1100-dragged.png') });
console.log(JSON.stringify(l));
assert.equal(l.canvas.width, CANVAS_MIN, 'the canvas keeps its minimum after both drags');
assert.equal(l.frame.width, l.canvasRoom - 56, 'the desktop preview at Fit leaves 28px on each side');
// At 125% display scaling an extra fraction of a pixel could make scrollbars come and go on alternate frames.
// Two measurements two frames apart then agree, even as the preview flickers. Check consecutive frames.
const fittedFrames = await win.evaluate(async () => {
  const el = document.querySelector('.canvas-scroll');
  const frame = el.querySelector('.frame-wrap');
  const widths = [];
  for (let i = 0; i < 6; i++) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    widths.push([Math.round(frame.getBoundingClientRect().width), el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]);
  }
  return widths;
});
assert.deepEqual(fittedFrames, Array(6).fill([l.frame.width, 0, 0]), 'Fit stays at one width without scrollbars');
assert.ok(l.doc <= l.inner, 'the editor is still no wider than the window');

step('a press on a seam never starts dragging a row the resize brings under it');
// Chromium picks what an HTML drag carries from what is under the press point once the pointer has moved far
// enough, by which time widening the sidebar has put a draggable page row there (issue #829). The drag is offered
// to a real page row; refused, it must not reach the row's own handler either, or the row stays marked as dragged.
const startRowDrag = () =>
  win.evaluate(() => {
    const row = document.querySelector('.side-panel [data-page][draggable="true"]');
    if (!row) throw new Error('no draggable page row in the sidebar');
    return row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }));
  });
const rowsDragging = () => win.locator('.side-panel .page-row.dragging').count();
const endRowDrag = () =>
  win.evaluate(() =>
    document
      .querySelector('.side-panel [data-page][draggable="true"]')
      ?.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: new DataTransfer() }))
  );
{
  const pages = win.locator('.rail [aria-label="Pages"]');
  if ((await pages.getAttribute('aria-pressed')) !== 'true') await pages.click();
  const b = await LEFT.boundingBox();
  await win.mouse.move(b.x + b.width / 2, b.y + b.height / 4);
  await win.mouse.down();
  assert.equal(await startRowDrag(), false, 'a drag of whatever is under the seam is refused while the seam is pressed');
  assert.equal(await rowsDragging(), 0, 'and the row under it never marks itself as dragged');
  await win.mouse.up();
  assert.equal(await startRowDrag(), true, 'rows drag again once the seam is released');
  await endRowDrag();
  assert.deepEqual(await panels(), { side: 200, dock: maxDock }, 'a press without a move changes no width');

  // Hidden mid-press, the sidebar takes the grip with it, so the grip never hears the release: the press still ends.
  const grip = await win.locator('.seam.left .split-grip').boundingBox();
  await win.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await win.mouse.down();
  await win.keyboard.press(`${MOD}+Backslash`);
  await win.locator('.seam.left.collapsed').waitFor({ state: 'attached' });
  await win.mouse.up();
  await win.keyboard.press(`${MOD}+Backslash`);
  await win.locator('.seam.left:not(.collapsed)').waitFor({ state: 'attached' });
  assert.equal(await startRowDrag(), true, 'rows still drag after the sidebar was hidden during a press on its grip');
  await endRowDrag();
  assert.equal(await win.locator('.resizer.dragging').count(), 0, 'and the seam is no longer lit');
  assert.deepEqual(await panels(), { side: 200, dock: maxDock }, 'the sidebar comes back at its width');
}

step('arrow keys stop at the same limits, and a step one way can be taken back');
await press(LEFT, 'ArrowRight', 5);
await press(RIGHT, 'ArrowLeft', 5);
assert.deepEqual(await panels(), { side: 200, dock: maxDock }, 'neither panel grows past its limit');
for (const [sel, w] of [
  [LEFT, 200],
  [RIGHT, maxDock]
]) {
  assert.equal(Number(await sel.getAttribute('aria-valuenow')), w, `${sel} reports the width it shows`);
  assert.equal(Number(await sel.getAttribute('aria-valuemax')), w, `${sel} reports its limit`);
}
await press(RIGHT, 'ArrowRight');
assert.deepEqual(await panels(), { side: 216, dock: maxDock - 16 }, 'narrowing the dock gives the sidebar its room back');
assert.equal(Number(await RIGHT.getAttribute('aria-valuemax')), maxDock, 'the dock can still take the room back');
await press(RIGHT, 'ArrowLeft');
assert.deepEqual(await panels(), { side: 200, dock: maxDock }, 'the step is taken back');

step('a wider window gives the panels their room back, and a narrow one takes it again');
const wideWindow = await size(1440, 900);
const wideSide = wideWindow.inner - 2 * 48 - CANVAS_MIN - 560;
assert.deepEqual(await panels(), { side: maxSide, dock: maxDock }, 'the widths they were given');
await drag(LEFT, 400);
await drag(RIGHT, -400);
const wide = await panels();
assert.deepEqual(wide, { side: wideSide, dock: 560 }, 'both grow until the canvas reaches its minimum');
assert.equal((await layout()).canvas.width, CANVAS_MIN, 'the canvas keeps exactly its minimum');
l = await size(1100, 700);
console.log(JSON.stringify(l));
assert.deepEqual(await panels(), { side: 200, dock: maxDock }, 'the sidebar gives way first, then the dock');
assert.equal(l.canvas.width, CANVAS_MIN, 'the canvas keeps its minimum in the narrow window');
assertToolbarFits(l, 'shrunk to 1100px');
await size(1440, 900);
assert.deepEqual(await panels(), wide, 'the panels return to the widths they were given');

step('the preview width and zoom are remembered wherever they are chosen, and the frame handles share the width field’s range');
const local = () => win.evaluate(async () => (await window.builder.project.snapshot()).localState);
const widthField = toolbar.locator('.width-input');
const rightEdge = win.getByRole('separator', { name: 'Preview width, right edge' });
const leftEdge = win.getByRole('separator', { name: 'Preview width, left edge' });
const frameWidth = async () => Number(await rightEdge.getAttribute('aria-valuenow'));
const remembered = (what, want) =>
  eventually(async () => {
    const saved = await local();
    for (const [key, value] of Object.entries(want)) assert.equal(saved[key], value, what);
  });
const setWidth = async (w) => {
  await widthField.fill(String(w));
  await widthField.press('Enter');
  await remembered(`the width field’s ${w}px is remembered`, { viewport: w });
};
/** Drag a frame handle `dx` CSS pixels sideways, as the author would. */
const dragHandle = async (handle, dx) => {
  const b = await handle.boundingBox();
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  await win.mouse.move(x, y);
  await win.mouse.down();
  await win.mouse.move(x + dx / 2, y);
  await win.mouse.move(x + dx, y);
  await win.mouse.up();
};
assert.deepEqual(
  [await rightEdge.getAttribute('aria-valuemin'), await rightEdge.getAttribute('aria-valuemax')],
  ['240', '2560'],
  'the handles say the width field’s range'
);
/** How far the preview is scaled on screen, and the width a drag of `dx` on the right edge should give: the
 *  centered frame grows by twice the edge's movement, in the page's own pixels, within 240..2560. */
const scale = () =>
  win.evaluate(
    () => document.querySelector('.frame-box').getBoundingClientRect().width / Number(document.querySelector('.width-input').value)
  );
const expectDrag = async (from, dx) => Math.max(240, Math.min(2560, Math.round(from + (dx / (await scale())) * 2)));
const dragTo = async (from, dx, what) => {
  const want = await expectDrag(from, dx);
  await dragHandle(rightEdge, dx);
  const got = await frameWidth();
  assert.ok(Math.abs(got - want) <= 1, `${what}: ${got}px, expected ${want}px`);
  assert.equal(await win.locator('.frame-handle.dragging').count(), 0, `${what}: the drag has ended`);
  await remembered(`${what}: the width is remembered`, { viewport: got });
  return got;
};
await setWidth(2400);
let dragged = await dragTo(2400, -3, 'a short drag from 2400px narrows the frame from there, not to 1920px');
assert.ok(dragged > 1920, 'the drag kept the wide frame');
// Well past the handle (it holds the pointer) and the limit.
dragged = await dragTo(dragged, 60, 'a long drag outward stops at 2560px');
assert.equal(dragged, 2560);
await setWidth(280);
dragged = await dragTo(280, 3, 'a short drag from 280px widens the frame from there, not to 320px');
assert.ok(dragged < 320, 'the drag kept the narrow frame');
const keyStep = async (edge, key, want, what) => {
  await edge.focus();
  await win.keyboard.press(key);
  assert.equal(await frameWidth(), want, what);
  await eventually(async () => assert.equal(await widthField.inputValue(), String(want), `${what}: the width field shows it`));
  await remembered(`${what}: the width is remembered`, { viewport: want });
};
await keyStep(rightEdge, 'ArrowRight', dragged + 16, 'Right Arrow on the right edge widens the frame');
await keyStep(leftEdge, 'ArrowLeft', dragged + 32, 'Left Arrow on the left edge widens it too');
await keyStep(leftEdge, 'ArrowRight', dragged + 16, 'Right Arrow on the left edge narrows it');
await keyStep(rightEdge, 'ArrowLeft', dragged, 'Left Arrow on the right edge narrows it');
await setWidth(250);
await keyStep(leftEdge, 'ArrowRight', 240, 'the keyboard stops at the narrowest width');
await button('Phone').click();
assert.equal(await frameWidth(), 390, 'the toolbar’s Phone width');
await remembered('the toolbar’s Phone width is remembered', { viewport: 390 });
await win.keyboard.press(`${MOD}+K`);
await win.locator('.cmdk').waitFor();
await win.keyboard.type('Preview at tablet width');
await win.keyboard.press('Enter');
await win.locator('.cmdk').waitFor({ state: 'detached' });
assert.equal(await frameWidth(), 834, 'the command menu sets the tablet width');
await remembered('the command menu’s width is remembered', { viewport: 834 });
await toolbar.locator('.zoom-btn').click();
await win.getByRole('menuitemradio', { name: '75%' }).click();
await remembered('the zoom is remembered', { zoom: 0.75 });

step('the project opens again in a small window with its panels fitted, then restores them');
await press(RIGHT, 'ArrowRight');
assert.deepEqual(await panels(), { side: wideSide + 16, dock: 544 }, 'a keyboard step just before closing');
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');
const saved = JSON.parse(readFileSync(join(dir, '.siteorigin', 'workspace.json'), 'utf8'));
assert.deepEqual(
  { left: saved.leftWidth, right: saved.rightWidth },
  { left: 420, right: 544 },
  'the widths were saved before the project closed'
);
await size(1100, 700);
const opened = await win.evaluate((d) => window.builder.projects.open(d), dir);
assert.ok(opened.ok, `the project opens again (${opened.message ?? ''})`);
await win.waitForSelector('.editor');
await win.frameLocator('.frame-box iframe').locator('body *').first().waitFor({ timeout: 90000 });
l = await settled(1100);
// Its saved 75% zoom is the author's own, which the right panel's room would not change: both panels open (#3765).
assert.ok(l.side && l.dock, 'both panels are open');
assert.deepEqual(await panels(), { side: 200, dock: maxDock }, 'the saved widths are fitted to the small window');
assert.equal(l.canvas.width, CANVAS_MIN, 'the reopened canvas keeps its minimum');
assertToolbarFits(l, 'reopened at 1100px');
await eventually(async () => assert.equal(await widthField.inputValue(), '834', 'the reopened preview has the width it was given'));
assert.equal(await toolbar.locator('.zoom-btn').innerText(), '75%', 'and the zoom');
assert.ok(Math.abs((await win.locator('.frame-box').boundingBox()).width - 834 * 0.75) <= 1, 'the preview is drawn at 75%');
await toolbar.locator('.zoom-btn').click();
await win.getByRole('menuitemradio', { name: /^Fit to window/ }).click();
await remembered('Fit is remembered', { zoom: 'fit' });

step('a drag ends when the layout changes under it, instead of jumping');
{
  // The sidebar is squeezed to 200 (it was given 420). Hiding the dock mid-drag gives it 420 back; the next
  // move must not drag it from the stale 200.
  const b = await LEFT.boundingBox();
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 4;
  await win.mouse.move(x, y);
  await win.mouse.down();
  await win.mouse.move(x - 5, y);
  await win.keyboard.press(`${MOD}+Shift+Backslash`);
  await eventually(async () => assert.equal((await layout()).dock, null, 'the dock is hidden'));
  await win.mouse.move(x - 4, y);
  await win.mouse.up();
  await eventually(async () => assert.equal((await layout()).side.width, 420, 'the sidebar keeps the width it was given'));
  assert.equal(await win.locator('.resizer.dragging').count(), 0, 'the drag has ended');
  await win.keyboard.press(`${MOD}+Shift+Backslash`);
  await eventually(async () => assert.deepEqual(await panels(), { side: 200, dock: maxDock }, 'the dock is back'));
}
await size(1440, 900);
assert.deepEqual(await panels(), { side: wideSide + 16, dock: 544 }, 'the saved widths come back in a larger window');
await win.screenshot({ path: join(OUT, 'layout-1440.png') });

step('a new project starts with the default widths, not the last project’s');
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');
await createProject(win, { name: 'Second Shelf', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });
l = await settled(1440);
// A 1440px window is narrower than the one the app opens at: the sidebar at its default width shows alone, and the
// right panel waits for the first pick (#3765).
assert.ok(l.side && !l.dock, 'the right panel waits for a pick');
assert.equal(l.side.width, 260, 'the sidebar at its default width');
await eventually(async () => assert.equal(await widthField.inputValue(), '1280', 'the new project previews at the desktop width'));
await eventually(async () => {
  assert.match(
    await toolbar.locator('.zoom-btn').getAttribute('aria-label'),
    /^Zoom: fit to window, \d+%$/,
    'the new project fits the preview to the window'
  );
});

assert.deepEqual(errors, [], 'no page errors');
await app.close();
cleanup();
console.log('\nlayout: passed');

// Design capture harness for the app's tooltip (components/Tooltip): the bubble over the toolbar's controls (App,
// Undo with nothing to undo, Zoom, Share, Publish), the rail's panels (to the side), the status bar's (above), the
// inspector's and the Layers panel's, in light and dark. Each capture is a crop of the control with its tooltip open.
// Drives the real (built) app. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/tooltips.mjs
//
// Every capture is checked after it settles: the tooltip must be on screen with words in it, or the harness throws
// instead of writing a plausible-looking wrong image. Files are named `{state}--{theme}.png`.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { openInspector } from '../harness.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('tooltip capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
// Defaults to a folder under the OS temp folder; set DESIGN_CAPTURE_DIR to keep the images elsewhere.
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'tooltips');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-tooltips-')));
const BOTH = ['light', 'dark'];
const PAD = 40;

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
win.setDefaultTimeout(15000);
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: 1440, height: 860 });
// At 2x, so a keycap's edge and the bubble's corners read: Playwright's own screenshots stay at 1x, so the density is
// set and the picture taken through CDP.
const cdp = await win.context().newCDPSession(win);
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 860, deviceScaleFactor: 2, mobile: false });
await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const tip = win.locator('.tip');

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(300);
}

/** The pointer off every control, and no tooltip on screen. */
async function away() {
  const vp = win.viewportSize();
  await win.mouse.move(vp.width / 2, vp.height / 2 + 120, { steps: 4 });
  await tip.waitFor({ state: 'detached' }).catch(() => {});
}

/** Hover `target` until its tooltip shows, then write a crop of the control and the bubble. */
async function shot(state, target, { themes = BOTH } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    await away();
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    if (!box) throw new Error(`state "${state}" (${theme}): the control has no box`);
    await win.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 });
    await tip.waitFor({ state: 'visible' });
    // Past the fade, so the bubble is at full strength.
    await pause(350);
    const words = (await tip.innerText()).trim();
    if (!words) throw new Error(`state "${state}" (${theme}): the tooltip is empty; refusing to write`);
    const bubble = await tip.boundingBox();
    const vp = win.viewportSize();
    // A control taller than a row (a pane's seam) is cropped to a band around the pointer, beside the bubble.
    if (box.height > 120) Object.assign(box, { y: box.y + box.height / 2 - 12, height: 24 });
    const x0 = Math.max(0, Math.floor(Math.min(box.x, bubble.x) - PAD));
    const y0 = Math.max(0, Math.floor(Math.min(box.y, bubble.y) - PAD));
    const x1 = Math.min(vp.width, Math.ceil(Math.max(box.x + box.width, bubble.x + bubble.width) + PAD));
    const y1 = Math.min(vp.height, Math.ceil(Math.max(box.y + box.height, bubble.y + bubble.height) + PAD));
    const path = join(OUT, `${state}--${theme}.png`);
    const { data } = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      clip: { x: x0, y: y0, width: x1 - x0, height: y1 - y0, scale: 1 }
    });
    writeFileSync(path, Buffer.from(data, 'base64'));
    written.push(path);
    console.log('wrote', path, JSON.stringify(words));
  }
  await setTheme('light');
  await away();
}

// ---- A populated project, just opened ----
const sites = join(WORK, 'sites');
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: true }),
  sites
);
await win.waitForSelector('.editor');
// The tooltips are the editor's, not the preview's: a preview that is slow to start (a busy machine) waits out its
// time and the run goes on; the canvas behind a crop then shows its notice instead of the page.
const previewUp = await frame
  .locator('h1')
  .first()
  .waitFor({ timeout: 180000 })
  .then(() => true)
  .catch(() => (console.log('the preview did not start; capturing the editor without it'), false));
await pause(1500);

const toolbar = win.locator('.toolbar').first();
await shot('toolbar-publish', toolbar.getByRole('button', { name: /^Publish/ }).last());
await shot('toolbar-share', toolbar.getByRole('button', { name: /^Share/ }).first());
await shot('toolbar-undo-nothing', toolbar.locator('button[aria-label^="Undo"]').first());
await shot('toolbar-app', toolbar.getByRole('button', { name: 'App', exact: true }).first());
await shot('toolbar-zoom', toolbar.getByRole('button', { name: /^Zoom/ }).first());

// The rail's panels: the bubble stands to the side.
const rail = win.getByRole('toolbar', { name: 'Panels' });
await shot('rail-panel', rail.getByRole('button').nth(1));

// The status bar: the bubble stands above.
const status = win.locator('.status-bar button').first();
if (await status.count()) await shot('status-bar', status);
else console.log('no status bar control to hover');

// The sidebar's seam: the longest words a tooltip carries, wrapped.
await shot('seam-long', win.locator('.resizer[role="separator"]').first());

// A section selected: the inspector's own controls.
await openInspector(win);
if (previewUp) await frame.locator('section').nth(1).click();
else {
  // Selected from Layers instead, as the keyboard would: the second row is the page's first section.
  await win.getByRole('toolbar', { name: 'Panels' }).getByRole('button', { name: 'Layers', exact: true }).click();
  await win.locator('.layers-tree [role="treeitem"]').nth(1).click();
}
await pause(800);
const dock = win.locator('#dock-panel-inspect');
const keyed = dock.locator('[aria-keyshortcuts]').first();
if (await keyed.count()) await shot('inspector-keyed', keyed);
else console.log('no keyed inspector control to hover');
const icon = dock.locator('.icon-btn[aria-label]:not([aria-keyshortcuts])').first();
if (await icon.count()) await shot('inspector-icon', icon);
else console.log('no inspector icon button to hover');

await app.close();
rmSync(WORK, { recursive: true, force: true });
if (errors.length) console.error('page errors:', errors);
const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
console.log(`wrote ${written.length} captures (${files.length} PNGs in ${OUT})`);

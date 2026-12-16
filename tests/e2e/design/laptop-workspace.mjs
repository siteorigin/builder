// Design capture harness for the editor on a laptop (#6781): the page beside Layers and the Inspector at 1280 × 800 at
// Fit and at 100%, the selection moved from the hero's heading to its paragraph to its photo and back, Insert beside the
// Inspector at 1152 × 720, a selection far down a long page, and a roomy 1680 × 1050 desktop. Full windows, at the
// window's own density. Drives the real (built) app. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/laptop-workspace.mjs
//
// Every capture is checked on screen after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `{state}--{theme}.png`. Each state also prints the scale the page is
// drawn at and the widths of the canvas and the panels beside it.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clickPreview } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('laptop workspace capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'laptop-workspace');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-laptop-')));

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
win.setDefaultTimeout(20000);
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
const pause = (ms) => win.waitForTimeout(ms);
const frame = win.frameLocator('.frame-box iframe');
const written = [];

/** Size the real window rather than emulating a viewport, so the panels fit it as they would on a laptop. */
async function size(w, h) {
  await app.evaluate(
    ({ BrowserWindow }, [cw, ch]) => {
      const bw = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().startsWith('app://editor/'));
      bw.unmaximize();
      bw.setContentSize(cw, ch);
    },
    [w, h]
  );
  await pause(900);
  const got = await win.evaluate(() => [innerWidth, innerHeight]);
  if (got[0] !== w || got[1] !== h) throw new Error(`window is ${got.join('x')}, expected ${w}x${h}`);
}

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(300);
}

/** The scale and the room each part of the window takes, as drawn now. */
async function metrics() {
  return win.evaluate(() => {
    const w = (sel) => Math.round(document.querySelector(sel)?.getBoundingClientRect().width ?? 0);
    return {
      zoom: document.querySelector('.toolbar .zoom-btn')?.textContent?.trim() ?? '?',
      canvas: w('.canvas'),
      sidebar: w('.side-panel'),
      dock: w('#editor-dock'),
      frame: w('.frame-box')
    };
  });
}

/** Capture a state; `check` must be visible at the moment of capture. */
async function shot(state, check, themes = ['light']) {
  for (const theme of themes) {
    await setTheme(theme);
    const vp = await win.evaluate(() => [innerWidth, innerHeight]);
    await win.mouse.move(vp[0] - 4, vp[1] - 4);
    await pause(300);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path });
    written.push(path);
    console.log('wrote', path, JSON.stringify(await metrics()));
  }
  await setTheme('light');
}

const blur = () => win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());

/** Show a sidebar view from the left rail, as a person would; pressing a shown view's button hides it. */
async function showSidebar(view) {
  const button = win.locator(`.rail [data-rail="${view}"]`).first();
  if ((await button.getAttribute('aria-pressed')) !== 'true' && (await button.getAttribute('aria-selected')) !== 'true')
    await button.click();
  await pause(500);
}

/** Show the Inspector from the right rail. */
async function showInspector() {
  const button = win.locator('.rail-right [data-rail="inspect"]');
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  await win.locator('#dock-panel-inspect').waitFor();
  await pause(400);
}

/** Pick a layer by its exact name in the Layers tree, and check the Inspector shows it ("Image", not "Image container"). */
async function pickLayer(name) {
  const tree = win.locator('[role="tree"][aria-label="Layers"]');
  const rows = tree.locator('[role="treeitem"]');
  const n = await rows.count();
  let hit = null;
  for (let i = 0; i < n && !hit; i++) {
    const text = (
      await rows
        .nth(i)
        .locator('.layer-row, .layer-name')
        .first()
        .innerText()
        .catch(() => '')
    )
      .trim()
      .split('\n')[0];
    if (text === name) hit = rows.nth(i);
  }
  if (!hit) throw new Error(`no layer named "${name}"`);
  await hit.locator('.layer-row, .layer-name').first().click();
  await pause(700);
  await picked(name);
}

/** The status bar's path ends at `name`; a capture that picked something else would be the wrong state. */
async function picked(name) {
  const now = (
    await win
      .locator('.status-bar ol:not(.crumbs-measure) [aria-current]')
      .first()
      .innerText()
      .catch(() => '')
  ).trim();
  if (!now.startsWith(name)) throw new Error(`the selection is "${now}", not "${name}"`);
}

/** How much of the selection's outline the canvas shows across and down, 0 to 1 each: a capture of a selection the
 *  canvas has scrolled away from would not show what it claims. */
async function selectionSeen() {
  return win.evaluate(() => {
    const box = document.querySelector('.canvas .ov-box.ov-selected')?.getBoundingClientRect();
    const view =
      document.querySelector('.canvas .canvas-scroll, .canvas [class*="scroll"]')?.getBoundingClientRect() ??
      document.querySelector('.canvas')?.getBoundingClientRect();
    if (!box || !view || !box.width || !box.height) return { across: 0, down: 0 };
    const across = (Math.min(box.right, view.right) - Math.max(box.left, view.left)) / box.width;
    const down = (Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top)) / box.height;
    return { across: Math.max(0, across), down: Math.max(0, down) };
  });
}
async function inView(what, least = 0.95) {
  const seen = await selectionSeen();
  if (seen.across < least || seen.down < Math.min(least, 0.5)) throw new Error(`${what} is not in view: ${JSON.stringify(seen)}`);
}

/** More room for the page, from its key, as a person would. */
async function pageRoomKey() {
  await win.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+Digit2' : 'Control+Shift+Digit2');
  await pause(1200);
}

async function setZoom(label) {
  await win.locator('.toolbar .zoom-btn').click();
  await win.locator('[role="menu"]').first().waitFor();
  await win.getByRole('menuitemradio', { name: label }).click();
  await pause(900);
}

// ---- A populated project, with the business starter's split hero first on Home ----
await size(1280, 800);
await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Tidepool Design', parentDir: dir, starter: 'business', sampleImages: true }),
  join(WORK, 'sites')
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 120000 });
await frame.locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 30000 });
await pause(2500);

// Layers and the Inspector both open, the desktop preview (1280px) at Fit.
await showSidebar('layers');
await clickPreview(win, frame.locator('h1').first());
await pause(800);
await showInspector();
await blur();
await shot('a-heading-fit-1280', '.toolbar .zoom-btn');
await pickLayer('Supporting text');
await blur();
await shot('b-paragraph-fit-1280', '.status-bar .page-room', ['light', 'dark']);
await pickLayer('Image');
await blur();
await shot('c-image-fit-1280', '.toolbar .zoom-btn');

// The same paragraph at 100%, without changing the selection.
await pickLayer('Supporting text');
await setZoom('100%');
await blur();
await shot('d-paragraph-100-1280', '.toolbar .zoom-btn');

// More room for the page, from its key, at 100%: Layers put away, the page fitted beside the Inspector.
await pageRoomKey();
const room = await metrics();
if (room.sidebar !== 0 || !room.zoom.startsWith('6'))
  throw new Error(`More room did not fit the page beside the Inspector: ${JSON.stringify(room)}`);
await picked('Supporting text');
await inView('the paragraph');
await shot('h-room-paragraph-1280', '.status-bar .page-room.on', ['light', 'dark']);
// Moving through the hero on the page itself, the scale kept.
await clickPreview(win, frame.locator('h1').first());
await pause(800);
await picked('Heading');
await shot('i-room-heading-1280', '.status-bar .page-room.on');
await clickPreview(win, frame.locator('section').first().locator('img').first());
await pause(800);
await picked('Image');
await shot('j-room-image-1280', '.status-bar .page-room.on');
// Zoom's menu says the view is on.
await win.locator('.toolbar .zoom-btn').click();
await win.locator('[role="menu"]').first().waitFor();
await pause(400);
await shot('k-room-zoom-menu-1280', '[role="menu"] [role="menuitemcheckbox"][aria-checked="true"]');
await win.keyboard.press('Escape');
await pause(300);

// Show Layers from the status bar, the photo picked: Layers and 100% come back, and the canvas pans to the photo.
await win.locator('.status-bar .page-room.on').click();
await pause(1500);
const back = await metrics();
if (back.sidebar === 0 || back.zoom !== '100%') throw new Error(`Show Layers did not give back Layers at 100%: ${JSON.stringify(back)}`);
await picked('Image');
await inView('the photo at 100%', 0.6);
await shot('m-restored-100-image-1280', '[role="tree"][aria-label="Layers"]');

// Far down a long page: the footer picked first, then the view entered and left through the rail.
await setZoom(/Fit/);
await clickPreview(win, frame.locator('footer').last().locator('p, h2, a').first());
await pause(900);
await pageRoomKey();
await inView('the footer in the view', 0.9);
await blur();
await shot('e-room-long-page-1280', '.status-bar .page-room.on');
await win.locator('.rail [data-rail="layers"]').first().click();
await pause(1200);
const railBack = await metrics();
if (railBack.sidebar === 0 || !railBack.zoom.startsWith('4'))
  throw new Error(`the rail did not give back Layers at Fit: ${JSON.stringify(railBack)}`);
await inView('the footer after the rail', 0.9);
await blur();
await shot('l-restored-rail-1280', '[role="tree"][aria-label="Layers"]');

// 1366 × 768 at the default panels: Fit draws at 49.5%, which Zoom names 50%; the offer still shows.
await size(1366, 768);
await pickLayer('Supporting text');
await blur();
await shot('o-offer-1366', '.status-bar .page-room');

// Insert at 1152 × 720, the hero's photo picked: the Inspector steps aside while sections are chosen.
await size(1152, 720);
await pickLayer('Image');
await showSidebar('insert');
await win.locator('#editor-sidebar').first().waitFor();
await blur();
await shot('f-insert-fit-1152', '.toolbar .zoom-btn');
const ins = await metrics();
if (ins.dock !== 0) throw new Error(`the Inspector stayed beside Insert: ${JSON.stringify(ins)}`);
// A section's tile under the pointer: its larger look opens beside the panel.
await win.locator('#editor-sidebar [role="gridcell"] > *').first().hover();
await pause(900);
const hovered = join(OUT, 'n-insert-hover-1152--light.png');
await win.screenshot({ path: hovered });
written.push(hovered);
console.log('wrote', hovered);
await win.mouse.move(1100, 700);
await pause(300);
// Through Preview and back: Insert returns with the Inspector still aside.
await win
  .locator('.toolbar button', { hasText: /^Preview$/ })
  .first()
  .click();
await pause(1500);
const inPreview = await metrics();
if (inPreview.dock !== 0) throw new Error(`Preview opened the Inspector Insert put aside: ${JSON.stringify(inPreview)}`);
await win
  .locator('.toolbar button', { hasText: /^Edit$/ })
  .first()
  .click();
await pause(1500);
const afterPreview = await metrics();
if (afterPreview.dock !== 0 || afterPreview.sidebar === 0)
  throw new Error(`Edit did not give back Insert with the Inspector aside: ${JSON.stringify(afterPreview)}`);
// Insert closed: the Inspector is back.
await showSidebar('layers');
await pause(600);
const closed = await metrics();
if (closed.dock === 0) throw new Error(`the Inspector did not come back after Insert: ${JSON.stringify(closed)}`);

// A roomy desktop with both panels, the paragraph picked: nothing offered, nothing moved.
await size(1680, 1050);
await pickLayer('Supporting text');
await blur();
await shot('g-paragraph-fit-1680', '.toolbar .zoom-btn');
if (await win.locator('.status-bar .page-room').count()) throw new Error('More room is offered on a roomy desktop');

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`laptop workspace capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');

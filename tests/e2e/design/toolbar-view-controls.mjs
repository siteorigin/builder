// Design capture harness for the toolbar's view controls, the centre of the bar: the preview width presets, the width
// field, Zoom (and Preview colors on a site with a dark palette) and the Edit/Preview mode. Captured close up at the
// window's density (twice on a retina Mac): at rest, at a custom width, on each preset, in Preview, under the pointer,
// focused, refusing a width (too long, then out of range), with Zoom's menu open (at Fit and at 125%), showing reduced
// motion and a chosen palette, and at the compact and overflow widths, in light and dark, plus the whole bar for
// context. Drives the real (built) app. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/toolbar-view-controls.mjs
//
// Every capture is checked on screen after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `{state}--{theme}.png`.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('toolbar view controls capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'toolbar-view-controls');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-view-controls-')));
const BOTH = ['light', 'dark'];
const H = 800;

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
win.setDefaultTimeout(15000);
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
// Captures are drawn at twice the density, as a retina display draws a 28px control (shot()).
const cdp = await win.context().newCDPSession(win);
const size = (w) => win.setViewportSize({ width: w, height: H });
await size(1440);
await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(300);
}

/** The centre group with a margin of the bar around it; `menu` adds the room a menu under it opens into; `bar` is the
 *  whole bar with the top of the canvas. */
async function region(name) {
  const vp = win.viewportSize();
  const bar = await win.locator('.toolbar').first().boundingBox();
  if (!bar) throw new Error('the toolbar has no box');
  if (name === 'bar') return { x: 0, y: 0, width: vp.width, height: Math.min(vp.height, Math.ceil(bar.y + bar.height) + 40) };
  const c = await win.locator('.toolbar-center').first().boundingBox();
  if (!c) throw new Error('the centre group has no box');
  const x = Math.max(0, Math.floor(c.x - 20));
  const y = Math.max(0, Math.floor(c.y - 12));
  const width = Math.min(vp.width - x, Math.ceil(c.width + 40));
  if (name === 'center') return { x, y, width, height: Math.ceil(c.height + 24) };
  if (name === 'center-low') return { x, y, width, height: Math.ceil(c.height + 70) };
  if (name === 'menu')
    return { x, y, width: Math.min(vp.width - x, width + 120), height: Math.min(vp.height - y, Math.ceil(c.height + 330)) };
  throw new Error(`unknown region ${name}`);
}

/** Capture a state; `check` must be visible at the moment of capture. */
async function shot(state, check, { themes = BOTH, area = 'center', keepPointer = false } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    // Park the pointer on the empty foot of the icon rail, away from every toolbar control.
    if (!keepPointer) await win.mouse.move(24, win.viewportSize().height - 60);
    await pause(250);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    // At the window's own density (twice on a retina Mac), through the page's screenshot call: Playwright's draws 1x.
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...(await region(area)), scale: 1 } });
    writeFileSync(path, Buffer.from(data, 'base64'));
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

const escape = async (n = 1) => {
  for (let i = 0; i < n; i++) (await win.keyboard.press('Escape'), await pause(150));
};
const width = async (w) => {
  await size(w);
  await pause(900);
};
const apply = (operations, label) =>
  win.evaluate(
    async ([operations, label]) => {
      const r = await window.builder.project.apply({ operations, label });
      if (!r.ok) throw new Error(`${label}: ${r.error?.message}`);
    },
    [operations, label]
  );
const setWidth = async (w) => {
  const field = win.locator('.width-input');
  await field.fill(String(w));
  await field.press('Enter');
  await pause(600);
};
const device = (name) => win.locator(`.toolbar .segmented[aria-label="Preview width"] [role="radio"][aria-label="${name}"]`);
const mode = (n) => win.locator('.toolbar .segmented[aria-label="Mode"] [role="radio"]').nth(n);

// ---- A populated project, just opened ----
const sites = join(WORK, 'sites');
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: true }),
  sites
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 120000 });
await pause(1500);

// The whole bar, for context.
await shot('bar-1440', '.toolbar-center', { area: 'bar' });

// At rest on Desktop, then at a width no preset has (no device chosen).
await device('Desktop').click();
await pause(500);
await shot('rest-desktop', '.toolbar .segmented[aria-label="Preview width"] [aria-checked="true"]');
await setWidth(1716);
await shot('custom-width', '.width-input');

// Each smaller preset.
await device('Tablet').click();
await pause(600);
await shot('tablet', '.toolbar [aria-label="Tablet"][aria-checked="true"]', { themes: ['light'] });
await device('Phone').click();
await pause(600);
await shot('phone', '.toolbar [aria-label="Phone"][aria-checked="true"]');
await device('Desktop').click();
await pause(600);

// Under the pointer: an unchosen preset, then Zoom.
await device('Tablet').hover();
await pause(250);
await shot('hover-device', '.toolbar [aria-label="Tablet"]:hover', { themes: ['light'], keepPointer: true, area: 'center-low' });
await mode(1).hover();
await pause(250);
await shot('hover-mode', '.toolbar .segmented[aria-label="Mode"] [role="radio"]:hover', { keepPointer: true, area: 'center-low' });

// The width field focused from the keyboard, then refusing a width after Enter.
await win.locator('.width-input').focus();
await pause(200);
await shot('width-focus', '.width-field:focus-within', { themes: ['light'], area: 'center-low' });
// A longer entry scrolls inside the field instead of widening it, and is refused as it is typed.
await win.locator('.width-input').fill('123456');
await pause(200);
await shot('width-long', '.width-error', { themes: ['light'], area: 'center-low' });
await win.locator('.width-input').fill('9999');
await win.locator('.width-input').press('Enter');
await pause(400);
await shot('width-error', '.width-error', { themes: ['light'], area: 'center-low' });
await escape();
await win.mouse.click(24, H - 60);
await pause(300);

// Preview mode.
await mode(1).click();
await pause(700);
await shot('preview', '.segmented[aria-label="Mode"] [role="radio"]:nth-child(2)[aria-checked="true"]');
await mode(0).click();
await pause(500);

// Zoom's menu open.
await win.locator('.toolbar .zoom-btn').click();
await pause(300);
await shot('zoom-menu', '.menu', { area: 'menu', keepPointer: true });
// The widest scale, its menu open: the open tile holds it.
await win.getByRole('menuitemradio', { name: '125%' }).click();
await pause(600);
await win.locator('.toolbar .zoom-btn').click();
await pause(300);
// The figures keep clear of the tile's left edge (its 1px border and its 4px inset).
const clear = await win.evaluate(() => {
  const btn = document.querySelector('.toolbar .zoom-btn');
  return btn.querySelector('span').getBoundingClientRect().left - btn.getBoundingClientRect().left;
});
console.log(`125%: ${clear.toFixed(1)}px from Zoom's left edge`);
if (clear < 5) throw new Error(`"125%" runs into Zoom's edge (${clear.toFixed(1)}px)`);
await shot('zoom-125-open', '.menu', { themes: ['light'], keepPointer: true });
await win.getByRole('menuitemradio', { name: /Fit/ }).click();
await pause(600);
await win.locator('.toolbar .zoom-btn').click();
await pause(300);
// Reduced motion on: the dot on Zoom.
await win.getByRole('menuitemcheckbox', { name: /Reduced motion/ }).click();
await pause(300);
await escape();
await win.locator('.toolbar .zoom-btn.noted').waitFor();
// Focus goes back to Zoom with the menu; the bar at rest has none.
await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());

// A site with a dark palette: Preview colors joins the group.
await apply([{ type: 'token.setColorScheme', mode: 'system' }], 'Add a dark palette');
await win.locator('.toolbar .scheme-btn').waitFor();
await pause(600);
await shot('palette-motion', '.toolbar .scheme-btn');

// The compact and overflow widths: Edit and Preview lose their glyphs, then Zoom and Preview colors fold into More.
// A tier change hands focus on to the control that takes the place of the one it held; the bar at rest has none.
const blur = () => win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
await width(1180);
await blur();
await shot('compact-1180', '.toolbar-center', { themes: ['light'] });
await width(1040);
await blur();
await shot('overflow-1040', '.toolbar-center', { themes: ['light'] });
// Reduced motion off and Dark colors chosen in More's menu: the dot now says the palette.
await win.locator('.toolbar .toolbar-more').click();
await win.getByRole('menuitemcheckbox', { name: /Reduced motion/ }).click();
await pause(300);
await escape();
await win.locator('.toolbar .toolbar-more').click();
await win.getByRole('menuitemradio', { name: 'Dark colors' }).click();
await pause(600);
await escape();
await blur();
await shot('overflow-palette', '.toolbar .toolbar-more.noted', { themes: ['light'] });
await width(1440);

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`toolbar view controls capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');

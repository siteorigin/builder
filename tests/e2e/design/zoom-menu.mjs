// Design capture harness for Zoom, the toolbar's canvas scale menu: its trigger (at Fit, with Fit's glyph, and at a fixed
// scale), at rest, under the pointer and open, and its menu (the steps, Fit to window and the fixed scales, Reduced
// motion, the column grid and Compare sizes), opened by the pointer and walked by the keyboard, with options on, and
// folded into More at the overflow width. Captured close up with the trigger and the menu together, at the window's
// density (twice on a retina Mac), in light and dark. Drives the real (built) app. Opt-in only, never part of
// `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/zoom-menu.mjs
//
// Every capture is checked on screen after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `{state}--{theme}.png`. It also prints how far Zoom's first glyph
// sits from the trigger's left edge, the air the trigger keeps inside its frame.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('zoom menu capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'zoom-menu');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-zoom-menu-')));
const BOTH = ['light', 'dark'];
const H = 900;

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
win.setDefaultTimeout(20000);
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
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

/** The area to capture: the trigger with the bar around it (`trigger`), or the open menu and its trigger (`menu`). */
async function region(name, trigger) {
  const vp = win.viewportSize();
  const t = await win.locator(trigger).first().boundingBox();
  if (!t) throw new Error(`${trigger} has no box`);
  const boxes = [t];
  if (name === 'menu') {
    const m = await win.locator('[role="menu"]').first().boundingBox();
    if (!m) throw new Error('the menu has no box');
    boxes.push(m);
  }
  const pad = name === 'menu' ? 18 : 14;
  const x0 = Math.max(0, Math.floor(Math.min(...boxes.map((b) => b.x)) - pad - (name === 'menu' ? 0 : 140)));
  const y0 = Math.max(0, Math.floor(Math.min(...boxes.map((b) => b.y)) - pad));
  const x1 = Math.min(vp.width, Math.ceil(Math.max(...boxes.map((b) => b.x + b.width)) + pad + (name === 'menu' ? 0 : 140)));
  const y1 = Math.min(vp.height, Math.ceil(Math.max(...boxes.map((b) => b.y + b.height)) + pad));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** Capture a state; `check` must be visible at the moment of capture. */
async function shot(state, check, { themes = BOTH, area = 'trigger', trigger = '.toolbar .zoom-btn', keepPointer = false } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    if (!keepPointer) await win.mouse.move(24, H - 60);
    await pause(250);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...(await region(area, trigger)), scale: 1 } });
    writeFileSync(path, Buffer.from(data, 'base64'));
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

/** How far the trigger's first drawn child (Fit's glyph, or the figures) sits inside its left edge, border included. */
async function inset(label) {
  const r = await win.evaluate(() => {
    const btn = document.querySelector('.toolbar .zoom-btn');
    const first = btn.firstElementChild;
    const b = btn.getBoundingClientRect();
    const c = first.getBoundingClientRect();
    const last = btn.lastElementChild.getBoundingClientRect();
    return { left: c.left - b.left, right: b.right - last.right, width: b.width, scroll: btn.scrollWidth };
  });
  console.log(
    `inset ${label}: first glyph ${r.left.toFixed(1)}px from the left edge, chevron ${r.right.toFixed(1)}px from the right, button ${r.width}px (content ${r.scroll}px)`
  );
}

const escape = async (n = 1) => {
  for (let i = 0; i < n; i++) (await win.keyboard.press('Escape'), await pause(150));
};
const openZoom = async () => {
  await win.locator('.toolbar .zoom-btn').click();
  await win.locator('[role="menu"]').first().waitFor();
  await pause(350);
};

// ---- A populated project, just opened ----
const sites = join(WORK, 'sites');
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: true }),
  sites
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 120000 });
await pause(1500);
await win.locator('.toolbar .zoom-btn .zoom-fit').waitFor();
// A preview width the canvas holds whole, so Fit draws at its widest, "100%": the trigger's longest content (Fit's glyph
// and three figures).
await win.locator('.width-input').fill('960');
await win.locator('.width-input').press('Enter');
await pause(800);
await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
const fitText = await win.locator('.toolbar .zoom-btn > span').innerText();
if (fitText !== '100%') throw new Error(`Fit draws at ${fitText}, not 100%`);

// Zoom at Fit, at rest and under the pointer.
await inset('fit');
await shot('trigger-fit', '.toolbar .zoom-btn .zoom-fit');
await win.locator('.toolbar .zoom-btn').hover();
await pause(250);
await shot('trigger-fit-hover', '.toolbar .zoom-btn:hover', { themes: ['light'], keepPointer: true });

// Its menu, opened by the pointer at Fit: the trigger drawn pressed in beside it.
await openZoom();
await inset('fit, open');
await win.mouse.move(24, H - 60);
await shot('menu-fit', '[role="menu"]', { area: 'menu', keepPointer: true });
await escape();

// Opened from the keyboard and walked down to Fit to window: the highlight and the focus ring.
await win.locator('.toolbar .zoom-btn').focus();
await win.keyboard.press('Enter');
await win.locator('[role="menu"]').first().waitFor();
await pause(300);
for (let i = 0; i < 2; i++) (await win.keyboard.press('ArrowDown'), await pause(120));
await shot('menu-keyboard', '[role="menu"] [data-highlighted]', { area: 'menu', keepPointer: true, themes: ['light'] });
await escape();

// A fixed scale, the widest, with Reduced motion on: the trigger's dot, and the menu's checked toggle.
await openZoom();
await win.getByRole('menuitemradio', { name: '125%' }).click();
await pause(600);
await inset('125%');
await openZoom();
await win.getByRole('menuitemcheckbox', { name: /Reduced motion/ }).click();
await pause(400);
await win.locator('.toolbar .zoom-btn.noted').waitFor();
// Focus went back to Zoom with the menu; the bar at rest has none.
await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
await shot('trigger-125-noted', '.toolbar .zoom-btn.noted', { themes: ['light'] });
await openZoom();
await win.mouse.move(24, H - 60);
await shot('menu-125-motion', '[role="menu"]', { area: 'menu', keepPointer: true });
await escape();
// Back to Fit with Reduced motion off.
await openZoom();
await win.getByRole('menuitemcheckbox', { name: /Reduced motion/ }).click();
await pause(300);
await openZoom();
await win.getByRole('menuitemradio', { name: /Fit/ }).click();
await pause(600);

// The overflow width on a site with a dark palette: Zoom folds into More, whose menu heads its rows "Zoom".
await win.evaluate(async () => {
  const r = await window.builder.project.apply({
    operations: [{ type: 'token.setColorScheme', mode: 'system' }],
    label: 'Add a dark palette'
  });
  if (!r.ok) throw new Error(r.error?.message);
});
await win.locator('.toolbar .scheme-btn').waitFor();
await size(1040);
await pause(900);
await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
await win.locator('.toolbar .toolbar-more').click();
await win.locator('[role="menu"]').first().waitFor();
await pause(350);
await win.mouse.move(24, H - 60);
await shot('more-menu', '[role="menu"]', { area: 'menu', trigger: '.toolbar .toolbar-more', keepPointer: true, themes: ['light'] });
await escape();
await size(1440);

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`zoom menu capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');

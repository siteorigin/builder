// Design capture harness for the column grid's settings popover (#4895): the toolbar's grid controls with the popover
// open under them, at its defaults, with a grid of its own set (a column preset, sizes typed, its switches on), and
// with fields whose text sets nothing, plus the whole window with the grid drawn over the page and with the colour
// picker open from the popover. Drives the real (built)
// app and writes crops around the popover and its trigger, in light and dark. Opt-in only, never part of
// `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/column-grid-popover.mjs
//
// Every capture is checked on screen after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `{state}--{theme}.png`.
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, launch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('column grid popover capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'column-grid-popover');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-grid-')));
const BOTH = ['light', 'dark'];

// Wide enough that the toolbar keeps the grid's own controls (a narrower bar moves them into Zoom's menu).
const { app, win, errors } = await launch(WORK, {}, { viewport: { width: 1680, height: 1000 } });
const pause = (ms) => win.waitForTimeout(ms);
const written = [];

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
}

const popover = win.getByTestId('column-grid-popover');
const trigger = win.locator('.toolbar .column-grid-split');

/** The crop: the grid's controls in the toolbar and the popover under them, with a margin of the canvas around both. */
async function popoverArea() {
  const a = await popover.boundingBox();
  const b = await trigger.boundingBox();
  if (!a || !b) throw new Error('the popover or its trigger has no box');
  const vp = win.viewportSize();
  const pad = 28;
  const x = Math.max(0, Math.floor(Math.min(a.x, b.x) - pad));
  const right = Math.min(vp.width, Math.ceil(Math.max(a.x + a.width, b.x + b.width) + pad));
  const bottom = Math.min(vp.height, Math.ceil(a.y + a.height + pad));
  return { x, y: 0, width: right - x, height: bottom };
}

/** Capture a state; `check` must be visible at the moment of capture. */
async function shot(state, check, { themes = BOTH, area = 'popover' } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    await win.mouse.move(24, win.viewportSize().height - 60);
    // Every transition finished, so a field's edge or a switch's thumb is never caught mid-ease.
    await win.evaluate(() => {
      for (const a of document.getAnimations()) a.finish?.();
    });
    await pause(200);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, clip: area === 'window' ? undefined : await popoverArea() });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

try {
  await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
  await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: true });
  await pause(1500);

  // ---- Defaults: opened from the grid's chevron, nothing set, the grid not yet shown ----
  await win.locator('.toolbar .column-grid-more').click();
  await popover.waitFor();
  await pause(300);
  await shot('defaults', '[data-testid="column-grid-popover"]');

  // ---- A grid of its own: twelve columns, sizes typed, the colour changed, numbers and snapping on ----
  await popover.getByRole('radio', { name: '12', exact: true }).click();
  await popover.getByLabel('Max width', { exact: true }).fill('1200');
  await popover.getByLabel('Gutter', { exact: true }).fill('24');
  await popover.getByLabel('Opacity', { exact: true }).fill('20');
  await popover.getByRole('switch', { name: 'Column numbers' }).click();
  await popover.getByRole('switch', { name: 'Snap to grid' }).click();
  await win.getByTestId('column-grid').waitFor();
  await pause(300);
  await shot('custom', '[data-testid="column-grid-popover"]');
  await shot('custom-window', '[data-testid="column-grid"]', { themes: ['light'], area: 'window' });

  // ---- The colour picker, opened from the colour row's swatch over the popover ----
  await popover.getByRole('button', { name: /Grid color/ }).click();
  await win.locator('.color-pop').waitFor();
  await pause(300);
  await shot('color-picker', '.color-pop', { themes: ['light'], area: 'window' });
  await win.locator('.color-pop').press('Escape');
  await win.locator('.color-pop').waitFor({ state: 'detached' });
  if (!(await popover.isVisible())) throw new Error('the popover closed with the colour picker');

  // ---- A count none of the presets is, then text that sets nothing: a fraction, and an opacity out of range ----
  await popover.getByLabel('Count', { exact: true }).fill('5');
  await pause(200);
  await shot('custom-count', '[data-testid="column-grid-popover"]', { themes: ['light'] });
  await popover.getByLabel('Count', { exact: true }).fill('2.5');
  await popover.getByLabel('Opacity', { exact: true }).fill('150');
  await pause(200);
  await shot('problems', '[data-testid="column-grid-popover"] .field-error');

  if (errors.length) throw new Error(`page errors: ${errors.join('; ')}`);
} finally {
  await app.close().catch(() => {});
  rmSync(WORK, { recursive: true, force: true });
}

const expected = 9;
const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
console.log(`\n${written.length} captures written to ${OUT} (${files.length} PNGs in the folder)`);
if (written.length !== expected) throw new Error(`expected ${expected} captures, wrote ${written.length}`);

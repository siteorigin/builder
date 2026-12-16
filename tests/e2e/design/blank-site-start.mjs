// Design capture for starting a blank site (#6759): the blank site as New project pictures it, then the empty Home
// page it opens on, with the first section's starting points. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/blank-site-start.mjs
//
// Runs headless against the real app and a real blank project. Each state is checked on screen after it settles and
// throws rather than writing a wrong image. Files are named `{state}--{theme}.png`; `laptop` is a compact 1280x800
// window and `large` a 1920x1200 display.
import { mkdirSync, mkdtempSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createProject, launch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('blank site capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT || !isAbsolute(OUT)) throw new Error('DESIGN_CAPTURE_DIR must be an absolute path outside the repository');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-blank-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const LAPTOP = { width: 1280, height: 800 };
const DESK = { width: 1440, height: 900 };
const LARGE = { width: 1920, height: 1200 };

const { app, win, errors } = await launch(WORK);
const written = [];
const pause = (ms) => win.waitForTimeout(ms);
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));

/** The dialog and a margin of the window behind it. */
async function dialogClip(margin = 24) {
  const box = await win.locator('.modal').first().boundingBox();
  const vp = win.viewportSize();
  if (!box) throw new Error('no dialog to crop to');
  const x = Math.max(0, Math.floor(box.x - margin));
  const y = Math.max(0, Math.floor(box.y - margin));
  return {
    x,
    y,
    width: Math.min(vp.width - x, Math.ceil(box.width + margin * 2)),
    height: Math.min(vp.height - y, Math.ceil(box.height + margin * 2))
  };
}

/**
 * Capture a state in each theme. `check` must be visible at the moment of capture; `ready` names something still
 * loading that must be gone. `clip`: 'dialog' (the dialog with a margin) or 'all' (the window).
 */
async function shot(state, check, { themes = BOTH, clip = 'all', ready = null, pointer = null } = {}) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await pause(250);
    if (typeof pointer === 'function') await pointer();
    else await win.mouse.move(2, 450);
    await pause(300);
    if (
      !(await win
        .locator(check)
        .first()
        .isVisible()
        .catch(() => false))
    )
      throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    if (ready)
      await win
        .locator(ready)
        .first()
        .waitFor({ state: 'detached', timeout: 10000 })
        .catch(() => {
          throw new Error(`state "${state}" (${theme}) still shows "${ready}"; refusing to write`);
        });
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, ...(clip === 'dialog' ? { clip: await dialogClip() } : {}) });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}

// ---- New project: the blank site, pictured ----
const ART = '.np-preview :is([data-loading], [data-thumb="loading"])';
async function openBlank(viewport) {
  await win.setViewportSize(viewport);
  await win.reload();
  await win.waitForSelector('.welcome');
  await win.locator('.welcome-action', { hasText: 'New project' }).click();
  await win.waitForSelector('.design-grid');
  await win.getByRole('dialog').getByRole('button', { name: 'Start from a blank site' }).click();
  await win.waitForSelector('.np-preview');
  await pause(300);
}
await openBlank(DESK);
await shot('new-blank', '.np-preview', { clip: 'dialog', ready: ART });
await openBlank(LAPTOP);
await shot('new-blank-laptop', '.np-preview', { themes: LIGHT, clip: 'dialog', ready: ART });
await openBlank(LARGE);
await shot('new-blank-large', '.np-preview', { themes: LIGHT, clip: 'dialog', ready: ART });
// Another style: a dark palette and other type, chosen from the style row.
await openBlank(DESK);
const night = win.getByRole('dialog').getByRole('radio', { name: /Night/ });
if (await night.count()) await night.first().click();
else await win.getByRole('dialog').getByRole('button', { name: /Night/ }).first().click();
await pause(400);
await shot('new-blank-night', '.np-preview', { themes: LIGHT, clip: 'dialog', ready: ART });
await win.keyboard.press('Escape');
await pause(300);

// ---- The empty Home page the blank site opens on ----
await win.setViewportSize(DESK);
const sites = join(WORK, 'sites');
const blank = await createProject(win, { name: 'Blank Studio', parentDir: sites, starter: 'blank', sampleImages: false });
await pause(1500);
if (await blank.locator('main h1').count()) throw new Error('the blank starter opened with a section on Home');
await win.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 30000 });
const EMPTY = '[data-testid="canvas-empty-page"]';
await win.locator(EMPTY).waitFor({ timeout: 15000 });
await pause(1200);
await shot('empty-page', EMPTY);
await win.setViewportSize(LAPTOP);
await pause(1500);
await shot('empty-page-laptop', `${EMPTY}, [data-testid="canvas-start-strip"]`, { themes: LIGHT });
await win.setViewportSize(LARGE);
await pause(1500);
await shot('empty-page-large', EMPTY, { themes: LIGHT });
await win.setViewportSize(DESK);
await pause(1500);
// The starting points: the blank page must offer them.
const starts = win.locator(`${EMPTY} .empty-start`);
if ((await starts.count()) < 1) throw new Error('the empty page offers no starting points');
await shot('empty-page-hover', EMPTY, { themes: LIGHT, pointer: () => starts.nth(1).hover() });
// From the keyboard: the second starting point focused.
await starts.nth(1).focus();
await win.keyboard.press('Shift+Tab');
await win.keyboard.press('Tab');
await shot('empty-page-focus', `${EMPTY} .empty-start:focus-visible`, { themes: LIGHT, pointer: () => win.mouse.move(2, 450) });
// Used: the section goes on the page and the starting points go with the empty page.
await starts.first().focus();
await win.keyboard.press('Enter');
await blank.locator('main h1, main h2').first().waitFor({ timeout: 20000 });
await win.locator(EMPTY).waitFor({ state: 'detached', timeout: 15000 });
await win.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 30000 });
await pause(1200);
// From the keyboard, focus lands in the new section's Heading field.
await win
  .waitForFunction(() => !!document.activeElement?.closest('#dock-panel-inspect [data-field="heading"]'), null, { timeout: 8000 })
  .catch(() => {
    throw new Error("focus did not reach the inserted section's Heading field");
  });
await shot('first-section', '#dock-panel-inspect [data-field="heading"] :focus', { themes: LIGHT });

// ---- A blank site made in the Night style: the empty page in a dark palette ----
const night2 = await createProject(win, {
  name: 'Night Studio',
  parentDir: sites,
  starter: 'blank',
  variation: 'night',
  sampleImages: false
});
await pause(1500);
if (await night2.locator('main h1').count()) throw new Error('the blank starter opened with a section on Home');
await win.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 30000 });
await win.locator(EMPTY).waitFor({ timeout: 15000 });
await pause(1500);
await shot('empty-page-night', EMPTY);

await app.close();
if (errors.length) console.log('renderer errors:', errors.join('\n'));
const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
console.log(`CAPTURED ${written.length} written, ${files.length} in ${OUT}`);
if (written.length !== files.length) throw new Error('written count does not match the folder');

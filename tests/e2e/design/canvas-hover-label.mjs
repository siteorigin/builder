// Design capture for the canvas hover label: the name a hovered element carries on its outline. The placements it
// takes (inside a tall section's top left, kept in view under the sticky site header, above a part of a section,
// below the shared header at the top of the page), on the surfaces it has to hold on (a pale section, the dark
// inverse band, a photo), beside a selection, and the whole canvas for context. Opt-in only, never part of
// `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/canvas-hover-label.mjs
//
// Runs headless, captured through the DevTools protocol at the window's device scale. Each capture is verified on
// screen after it settles; a state that did not render throws instead of writing a plausible-looking wrong image.
// Files are named `{state}--{theme}.png`, cropped to the label and what it sits on, or the whole canvas.
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { _electron as electron } from 'playwright';
import { createProject, launchEnv } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('canvas hover label capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT || !isAbsolute(OUT)) throw new Error('DESIGN_CAPTURE_DIR must be an absolute path outside the repository');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-hover-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];

const app = await electron.launch({ args: ['.'], env: launchEnv(WORK), timeout: 90000 });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: 1440, height: 900 });
const cdp = await win.context().newCDPSession(win);
await win.waitForSelector('.welcome', { timeout: 90000 });
const written = [];
const pause = (ms) => win.waitForTimeout(ms);
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));

/** The region around the label: itself, plus enough of its element and outline to judge how it sits on them. */
async function around(target, { left = 48, right = 300, up = 36, down = 110 } = {}) {
  const b = await win.locator(target).first().boundingBox();
  if (!b) throw new Error(`"${target}" has no box; refusing to write`);
  const vp = win.viewportSize();
  const x = Math.max(0, b.x - left);
  const y = Math.max(0, b.y - up);
  return { x, y, width: Math.min(vp.width - x, b.width + left + right), height: Math.min(vp.height - y, b.height + up + down) };
}

/**
 * Capture a state. `pointer` moves the mouse onto what is hovered and must leave a label showing; `expect` is the
 * label text the state is about, so a capture of some other element's hover is refused. `crop` is 'label' (the
 * label and its surroundings) or 'canvas' (the whole canvas).
 */
async function shot(state, pointer, { themes = LIGHT, expect, check = '.ov-hover-name .ov-label', crop = 'label', pad } = {}) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await pause(250);
    await win.mouse.move(2, 450);
    await pause(150);
    await pointer();
    // The page reports what is under the pointer as it moves; a still pointer after a scroll is nudged once.
    const shown = () =>
      win
        .waitForFunction((sel) => !!document.querySelector(sel), check, { timeout: 4000 })
        .then(
          () => true,
          () => false
        );
    if (!(await shown())) {
      await pointer(6);
      await shown();
    }
    await pause(350);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) {
      if (process.env.DESIGN_CAPTURE_DEBUG) {
        await win.screenshot({ path: join(OUT, `debug-failed-${state}.png`) });
        console.log(
          'debug',
          await win.evaluate(() => ({
            hover: document.querySelectorAll('.ov-hover').length,
            labels: document.querySelectorAll('.ov-label').length
          }))
        );
      }
      throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    }
    if (expect) {
      const text = (await win.locator(check).first().textContent())?.trim();
      if (text !== expect)
        throw new Error(`state "${state}" (${theme}): the label reads "${text}", expected "${expect}"; refusing to write`);
    }
    const path = join(OUT, `${state}--${theme}.png`);
    const clip = crop === 'canvas' ? await win.locator('.canvas').boundingBox() : await around(check, pad);
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } });
    writeFileSync(path, Buffer.from(data, 'base64'));
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

// ---- A business site to hover over ----
const sites = join(WORK, 'sites');
const frame = await createProject(win, { name: 'Harbour Lane Studio', parentDir: sites, starter: 'business', sampleImages: true });
await pause(1800);

const clearSelection = async () => {
  const box = await win.locator('.canvas-scroll').boundingBox();
  await win.mouse.click(box.x + 16, box.y + 120);
  await win
    .locator('.ov-chip')
    .waitFor({ state: 'detached', timeout: 8000 })
    .catch(() => {});
  await pause(250);
};
/** Scroll the page so `locator` sits `y` page pixels below the top of the page's view, then rest. */
const bringInto = async (locator, y = 180) => {
  await locator.evaluate((el, at) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - at), y);
  await win.mouse.move(2, 450);
  await pause(700);
};
/** Rest the pointer at a fraction of the element's box. */
const over =
  (locator, fx = 0.5, fy = 0.5) =>
  async (nudge = 0) => {
    const b = await locator.boundingBox();
    if (!b) throw new Error('nothing to hover');
    await win.mouse.move(b.x + b.width * fx + nudge, b.y + b.height * fy + nudge, { steps: 6 });
  };
/** Select a section by its name in Layers (the rail is closed again before the capture). */
const selectInLayers = async (name) => {
  await clearSelection();
  const layersRail = win.locator('.rail [aria-label="Layers"]');
  if ((await layersRail.getAttribute('aria-pressed')) !== 'true') await layersRail.click();
  await win.locator('.list-item', { hasText: name }).first().click();
  await layersRail.click();
  await win.locator('.ov-chip').waitFor({ timeout: 8000 });
  await pause(700);
};

const approachEyebrow = frame.getByText('Our approach', { exact: true }).first();
const approachHeading = frame.getByText('Good design starts with listening', { exact: true }).first();
const statsEyebrow = frame.getByText('The studio in numbers', { exact: true }).first();

// 1. A tall section with its top in view: the label inside its top left, in close-up and with the whole canvas round it.
await clearSelection();
await bringInto(approachEyebrow, 260);
const overApproach = over(approachHeading, 0.5, 2.2);
await shot('section-inside', overApproach, { themes: BOTH, expect: 'Content with image' });
await shot('section-canvas', overApproach, { themes: BOTH, crop: 'canvas', expect: 'Content with image' });
// Its top scrolled under the page's sticky header: the label is kept in view below the header, over the section's text.
// Scrolled by the wheel over the page, as a person would.
await overApproach();
await win.mouse.wheel(0, 220);
await pause(900);
await shot('section-scrolled', overApproach, { expect: 'Content with image' });

// 2. The dark inverse band: the label inside a section of the user's darkest colour.
await bringInto(statsEyebrow, 260);
await shot('inverse-inside', over(statsEyebrow, 0.5, 1.5));
await bringInto(approachEyebrow, 260);

// 3. A section selected and the next one hovered: the hover's label beside the selection's outline and chip, which
// must not read alike.
await selectInLayers('Content with image');
await shot('beside-selection', over(statsEyebrow, 0.5, 1.5), { crop: 'canvas' });
// Inside the selected section its parts take the hover: its body text and its photo, each named above itself.
await shot('heading-hover', over(approachHeading, 0.3, 0.5));
await shot('photo-inside', over(approachHeading, 1.9, 2.6));

// 4. The shared header at the top of the page, then at a wide frame where its name sits outside, below it.
await clearSelection();
await frame.locator('body').evaluate(() => window.scrollTo(0, 0));
await win.mouse.move(2, 450);
await pause(700);
const header = frame.locator('header').first();
await shot('header', over(header, 0.35, 0.5), { expect: 'Shared header' });
await win.locator('[aria-label="Preview width in pixels"]').fill('1920');
await win.keyboard.press('Enter');
await pause(900);
const overHeaderTop = async (nudge = 0) => {
  const b = await win.locator('.frame-wrap').boundingBox();
  await win.mouse.move(b.x + b.width * 0.5 + nudge, b.y + 6 + nudge, { steps: 6 });
};
await shot('outside-below', overHeaderTop, { check: '.ov-hover-name .ov-label.outside', pad: { left: 48, right: 300, up: 60, down: 60 } });

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`canvas hover label capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');

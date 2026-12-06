// Design capture for the on-canvas rich text controls: the formatting toolbar under text being edited (at rest, with
// words selected, with keyboard focus and its tip, inside a list) and the link field (empty with the site's pages,
// typed, refused, an existing link with Remove link, opened from the toolbar), at the canvas's fit zoom (about 63% in
// a 1280px window), at 50% and at 100%, at phone width (and phone at 50%, the narrowest), and with the text scrolled
// up under the site's sticky header. Opt-in only, never part of
// `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/canvas-rich-text-toolbar.mjs
//
// Runs headless, captured at the window's device scale. Each capture is verified on screen after it settles; a state
// that did not render throws instead of writing a plausible-looking wrong image. Files are named `{state}--{theme}.png`,
// cropped to the editing chip, the text and the controls under it (`canvas-` ones show the whole canvas).
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { _electron as electron } from 'playwright';
import { createProject, launchEnv, MOD } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('canvas rich text toolbar capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT || !isAbsolute(OUT)) throw new Error('DESIGN_CAPTURE_DIR must be an absolute path outside the repository');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-richbar-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];

const app = await electron.launch({ args: ['.'], env: launchEnv(WORK), timeout: 90000 });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: 1280, height: 800 });
// Captures are drawn at the window's device pixels through the DevTools protocol.
const cdp = await win.context().newCDPSession(win);
await win.waitForSelector('.welcome', { timeout: 90000 });
const written = [];
const pause = (ms) => win.waitForTimeout(ms);
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));

const sites = join(WORK, 'sites');
const frame = await createProject(win, { name: 'Harbour Lane Studio', parentDir: sites, starter: 'business', sampleImages: true });
await pause(1800);

const toolbar = frame.getByRole('toolbar', { name: 'Text formatting' });
const linkInput = frame.getByRole('combobox', { name: 'Link destination' });
const editingText = frame.locator('[contenteditable="true"]');

/** The union of the boxes of whichever of `locators` are on screen, padded, inside the canvas. */
async function unionClip(locators, pad = 28) {
  const canvas = await win.locator('.canvas').boundingBox();
  let box = null;
  for (const l of locators) {
    const b = await l
      .first()
      .boundingBox()
      .catch(() => null);
    if (!b || !b.width || !b.height) continue;
    box = box
      ? { x1: Math.min(box.x1, b.x), y1: Math.min(box.y1, b.y), x2: Math.max(box.x2, b.x + b.width), y2: Math.max(box.y2, b.y + b.height) }
      : { x1: b.x, y1: b.y, x2: b.x + b.width, y2: b.y + b.height };
  }
  if (!box) throw new Error('nothing to crop around');
  const x = Math.max(canvas.x, box.x1 - pad);
  const y = Math.max(canvas.y, box.y1 - pad);
  return { x, y, width: Math.min(canvas.x + canvas.width, box.x2 + pad) - x, height: Math.min(canvas.y + canvas.height, box.y2 + pad) - y };
}

/**
 * Capture a state. `check` (a locator) must be visible at the moment of capture. `crop` is 'canvas' for the whole
 * canvas, or the default: the editing chip, the text and the formatting controls.
 */
async function shot(state, check, { themes = BOTH, crop = 'close' } = {}) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await pause(450);
    const visible = await check
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render its check; refusing to write`);
    const clip =
      crop === 'canvas'
        ? await win.locator('.canvas').boundingBox()
        : await unionClip([
            win.locator('.ov-chip.editing'),
            editingText,
            toolbar,
            frame.locator('form:has(input[aria-label="Link destination"])'),
            frame.locator('[id="so-link-error"]:not([hidden])')
          ]);
    const path = join(OUT, `${state}--${theme}.png`);
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } });
    writeFileSync(path, Buffer.from(data, 'base64'));
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

/** Click the empty pasteboard beside the page, which ends any edit and clears the selection. */
const clearSelection = async () => {
  const box = await win.locator('.canvas-scroll').boundingBox();
  await win.mouse.click(box.x + 10, box.y + box.height - 10);
  await pause(500);
};
const setWidth = async (name) => {
  await win.locator(`[aria-label="${name}"]`).first().click();
  await pause(1200);
};
const setZoom = async (label) => {
  const direct = win.locator('.zoom-btn');
  if (await direct.isVisible().catch(() => false)) await direct.click();
  else {
    await win.locator('.toolbar-more').click();
  }
  await win.locator('[role="menu"]').waitFor({ timeout: 5000 });
  // An item can carry a hint after its label (Fit to window names the scale it draws at).
  await win
    .locator('[role="menu"] [role^="menuitem"]')
    .filter({ hasText: new RegExp(`^\\s*${label.replace('%', '\\%')}`) })
    .first()
    .click();
  await pause(1200);
};

/** Start editing the first paragraph of prose that opens the formatting toolbar; returns its locator. */
async function editProse() {
  const ps = frame.locator('main p');
  const n = await ps.count();
  for (let i = 0; i < Math.min(n, 40); i++) {
    const p = ps.nth(i);
    const t = ((await p.textContent().catch(() => '')) || '').trim();
    if (t.length < 60) continue;
    if (!(await p.isVisible().catch(() => false))) continue;
    await clearSelection();
    await p.scrollIntoViewIfNeeded().catch(() => {});
    await pause(300);
    await p.dispatchEvent('dblclick');
    await pause(900);
    if (await toolbar.isVisible().catch(() => false)) {
      // A real double-click gives the frame's document the keyboard; a dispatched one does not, and the first key
      // (End) would scroll the page instead of moving the caret. A bare Shift hands it over and does nothing else.
      await win.keyboard.press('Shift');
      // The text in the middle of the frame, clear of the site's sticky header, so a state shows the controls
      // where they normally sit (the scrolled-header state moves it on purpose).
      await p.evaluate((el) => {
        const r = el.getBoundingClientRect();
        window.scrollBy({ top: r.top - innerHeight * 0.35, behavior: 'instant' });
      });
      await pause(500);
      return p;
    }
    await win.keyboard.press('Escape');
    await pause(300);
  }
  throw new Error('no paragraph of prose opened the formatting toolbar');
}
/** The text being edited a third of the way down the frame, clear of the site's sticky header. */
const centre = async () => {
  await editingText.evaluate((el) => {
    const r = el.getBoundingClientRect();
    window.scrollBy({ top: r.top - innerHeight * 0.3, behavior: 'instant' });
  });
  await pause(400);
};
/** Select the last two words of the text being edited. */
const selectLastWords = async () => {
  await win.keyboard.press('End');
  // Past the full stop, then two words back.
  await win.keyboard.press('Shift+ArrowLeft');
  await win.keyboard.press('ArrowRight');
  await win.keyboard.press('Alt+Shift+ArrowLeft');
  await win.keyboard.press('Alt+Shift+ArrowLeft');
  await pause(400);
  await centre();
};
/** Tab from the text into the toolbar, arrow along to the button named `name`, and press it with Enter. */
const pressByKeyboard = async (name) => {
  await win.keyboard.press('Tab');
  await pause(250);
  for (let i = 0; i < 12; i++) {
    const label = await toolbar.evaluate((el) => el.getRootNode().activeElement?.getAttribute('aria-label') ?? '');
    if (name.test(label)) {
      await win.keyboard.press('Enter');
      await pause(400);
      return;
    }
    await win.keyboard.press('ArrowRight');
    await pause(120);
  }
  throw new Error(`no toolbar button named ${name}`);
};
const hasSelection = async () =>
  (
    await frame
      .locator('html')
      .evaluate(() => String(getSelection()))
      .catch(() => '')
  ).trim().length > 0;

// ---- Desktop at the canvas's fit zoom ----
await editProse();
await win.keyboard.press('End');
await pause(500);
await centre();
await shot('rest', toolbar);
await shot('canvas-rest', toolbar, { themes: LIGHT, crop: 'canvas' });

await selectLastWords();
if (!(await hasSelection())) throw new Error('no words selected');
await shot('selected', toolbar);

await win.keyboard.press(`${MOD}+k`);
await linkInput.waitFor({ timeout: 5000 });
await pause(400);
await shot('link-empty', linkInput);

await win.keyboard.type('about us');
await pause(300);
await shot('link-typed', linkInput, { themes: LIGHT });
await win.keyboard.press('Enter');
await frame.locator('[id="so-link-error"]:not([hidden])').waitFor({ timeout: 5000 });
await pause(400);
await shot('link-error', frame.locator('[id="so-link-error"]:not([hidden])'));

await win.keyboard.press(`${MOD}+a`);
await win.keyboard.type('/about/');
await win.keyboard.press('Enter');
await linkInput.waitFor({ state: 'detached', timeout: 8000 });
await pause(600);
if ((await editingText.locator('a[href="/about/"]').count()) < 1) throw new Error('the link was not applied');
await shot('linked', toolbar, { themes: LIGHT });

// Back into the link: the field shows its destination and Remove.
await win.keyboard.press(`${MOD}+k`);
await linkInput.waitFor({ timeout: 5000 });
await pause(400);
if (
  !(await frame
    .getByRole('button', { name: /Remove/ })
    .first()
    .isVisible()
    .catch(() => false))
)
  throw new Error('an existing link offers no Remove');
await shot('link-existing', linkInput);
await win.keyboard.press('Escape');
await pause(500);

// The Link button pressed from the toolbar, by pointer, over words that are not a link yet.
await editingText.evaluate((el) => {
  // The paragraph's first two words (Home goes only to the start of the line the caret is on).
  const t = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
  const end = t.nodeValue.indexOf(' ', t.nodeValue.indexOf(' ') + 1);
  const r = document.createRange();
  r.setStart(t, 0);
  r.setEnd(t, end > 0 ? end : t.nodeValue.length);
  getSelection().removeAllRanges();
  getSelection().addRange(r);
});
await pause(400);
await pressByKeyboard(/^(Add )?link$/i);
await linkInput.waitFor({ timeout: 5000 });
await pause(400);
await shot('link-from-toolbar', linkInput, { themes: LIGHT });
await win.keyboard.press('Escape');
await pause(500);

// Keyboard focus in the toolbar (Tab from the text, the words still selected). Not End first: on a Mac it scrolls
// the page rather than moving the caret.
await win.keyboard.press('Tab');
await pause(400);
const focusedInBar = await toolbar.evaluate((el) => !!el.getRootNode().activeElement);
if (!focusedInBar) throw new Error('Tab did not reach the toolbar');
await shot('toolbar-focus', toolbar, { themes: LIGHT });
await win.keyboard.press('Escape');
await pause(400);

// Inside a list: the text made a bulleted list from the toolbar.
await pressByKeyboard(/^Bulleted list$/);
await editingText.locator('li').first().waitFor({ timeout: 5000 });
await pause(600);
await shot('list', toolbar);
await clearSelection();

// ---- The text scrolled up under the site's sticky header while it is edited ----
const p = await editProse();
await win.keyboard.press('End');
await pause(300);
// Scrolled until only its last line shows below the header: the toolbar stays under the header, not over it.
await p.evaluate((el) => {
  const r = el.getBoundingClientRect();
  const header = document.querySelector('header');
  const roof = header && getComputedStyle(header).position.match(/sticky|fixed/) ? header.getBoundingClientRect().bottom : 0;
  window.scrollBy({ top: r.bottom - roof - 24, behavior: 'instant' });
});
await pause(700);
await shot('scrolled-header', toolbar, { themes: LIGHT, crop: 'canvas' });
await clearSelection();

// ---- Other zooms ----
for (const [label, name] of [
  ['50%', 'zoom-50'],
  ['100%', 'zoom-100']
]) {
  await setZoom(label);
  await editProse();
  await selectLastWords();
  await shot(name, toolbar, { themes: LIGHT });
  await win.keyboard.press(`${MOD}+k`);
  await linkInput.waitFor({ timeout: 5000 });
  await pause(400);
  await shot(`${name}-link`, linkInput, { themes: LIGHT });
  await win.keyboard.press('Escape');
  await clearSelection();
}
await setZoom('Fit to window');

// ---- Phone width ----
await setWidth('Phone');
await editProse();
await selectLastWords();
await shot('phone-selected', toolbar, { themes: LIGHT, crop: 'canvas' });
await win.keyboard.press(`${MOD}+k`);
await linkInput.waitFor({ timeout: 5000 });
await win.keyboard.type('about us');
await win.keyboard.press('Enter');
await frame.locator('[id="so-link-error"]:not([hidden])').waitFor({ timeout: 5000 });
await pause(400);
await shot('phone-link-error', linkInput, { themes: BOTH, crop: 'canvas' });
await win.keyboard.press('Escape');
await clearSelection();

// Phone at 50%: the narrowest the link field gets, its destination on its own row.
await setZoom('50%');
await editProse();
await selectLastWords();
await win.keyboard.press(`${MOD}+k`);
await linkInput.waitFor({ timeout: 5000 });
await win.keyboard.type('about us');
await win.keyboard.press('Enter');
await frame.locator('[id="so-link-error"]:not([hidden])').waitFor({ timeout: 5000 });
await pause(400);
await shot('phone-50-link-error', linkInput, { themes: LIGHT });
await win.keyboard.press('Escape');
await clearSelection();
await setWidth('Desktop');

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`canvas rich text toolbar capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');

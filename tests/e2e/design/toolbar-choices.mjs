// Design capture harness for what the toolbar marks and names (#6809): the chosen preview size and the chosen mode, at
// rest, under the keyboard's focus, styled alone, in forced colors and beside the Inspector's Edit styles for; Notes with
// nothing open and with a count; Comment pins off and on; Zoom's menu; and the status bar's Hide sidebar and fit page with
// its row in the command menu and the shortcuts list. The whole bar at 1440, 1280, 1160 and 1100, close-ups at twice the
// size. Drives the real (built) app. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/toolbar-choices.mjs
//
// Every capture is checked on screen after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `{state}--{light|dark|forced}.png`. At each width it also prints what
// the bar's controls leave unshown and how far apart its three groups stand.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clickPreview } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('toolbar choices capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'toolbar-choices');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-toolbar-choices-')));
const BOTH = ['light', 'dark'];
const ALL = ['light', 'dark', 'forced'];
const H = 800;

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
win.setDefaultTimeout(20000);
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
const cdp = await win.context().newCDPSession(win);
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

const width = async (w) => {
  await win.setViewportSize({ width: w, height: H });
  await pause(900);
};
async function look(theme) {
  await win.emulateMedia({ colorScheme: theme === 'dark' ? 'dark' : 'light', forcedColors: theme === 'forced' ? 'active' : 'none' });
  await pause(300);
}
const blur = () => win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());

/** The box around every element `selectors` name, with `pad` around it, kept inside the window. */
async function around(selectors, pad) {
  const vp = win.viewportSize();
  const boxes = [];
  for (const s of selectors) {
    const b = await win.locator(s).first().boundingBox();
    if (!b) throw new Error(`${s} has no box`);
    boxes.push(b);
  }
  const x = Math.max(0, Math.floor(Math.min(...boxes.map((b) => b.x)) - pad));
  const y = Math.max(0, Math.floor(Math.min(...boxes.map((b) => b.y)) - pad));
  return {
    x,
    y,
    width: Math.min(vp.width, Math.ceil(Math.max(...boxes.map((b) => b.x + b.width)) + pad)) - x,
    height: Math.min(vp.height, Math.ceil(Math.max(...boxes.map((b) => b.y + b.height)) + pad)) - y
  };
}

/** Capture a state; every one of `checks` must be visible at the moment of capture. `area`: selectors to crop to. */
async function shot(state, checks, { themes = BOTH, area = ['.toolbar'], pad = 0, scale = 1, keepPointer = false } = {}) {
  for (const theme of themes) {
    await look(theme);
    // Parked on the empty foot of the icon rail, away from every control.
    if (!keepPointer) await win.mouse.move(24, win.viewportSize().height - 60);
    await pause(350);
    for (const check of checks)
      if (
        !(await win
          .locator(check)
          .first()
          .isVisible()
          .catch(() => false))
      )
        throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...(await around(area, pad)), scale } });
    writeFileSync(path, Buffer.from(data, 'base64'));
    written.push(path);
    console.log('wrote', path);
  }
  await look('light');
}

/** What the bar cuts short at this width, and the room between its groups. */
async function fit(label) {
  const r = await win.evaluate(() => {
    const bar = document.querySelector('.toolbar');
    const box = (s) => bar.querySelector(s).getBoundingClientRect();
    const [start, centre, end] = ['.toolbar-group', '.toolbar-center', '.toolbar-end'].map(box);
    const inner = [...bar.querySelectorAll('.toolbar-end > *, .toolbar-center > *')].map((e) => e.getBoundingClientRect());
    const cut = [...bar.querySelectorAll('button, .brand, .page, .save-text, .width-input, .zoom-btn span')]
      .filter((e) => e.getClientRects().length && e.clientWidth > 1 && e.scrollWidth > e.clientWidth + 1)
      .map((e) => `${e.className || e.tagName}:${(e.textContent || '').trim().slice(0, 30)} ${e.clientWidth}/${e.scrollWidth}`);
    return {
      tier: bar.getAttribute('data-tier'),
      gaps: [Math.round(centre.left - start.right), Math.round(end.left - centre.right)],
      rightmost: Math.round(Math.max(...inner.map((b) => b.right))),
      window: innerWidth,
      notes: bar.querySelector('.notes-btn')?.textContent,
      notesWidth: bar.querySelector('.notes-btn')?.getBoundingClientRect().width,
      cut
    };
  });
  if (r.rightmost > r.window) throw new Error(`the bar runs out of the window at ${label}: ${JSON.stringify(r)}`);
  console.log(`fit ${label}: ${JSON.stringify(r)}`);
}

async function openRail(button) {
  if ((await button.getAttribute('aria-pressed')) !== 'true' && (await button.getAttribute('aria-selected')) !== 'true')
    await button.click();
  await pause(500);
}
const device = (name) => win.locator(`.toolbar .segmented[aria-label="Preview width"] [role="radio"][aria-label="${name}"]`);
const mode = (i) => win.locator('.toolbar .segmented[aria-label="Mode"] [role="radio"]').nth(i);
const CENTRE = ['.toolbar .segmented[aria-label="Preview width"]', '.toolbar .comment-pins-btn'];

// ---- A populated project, its names as long as an ordinary business's ----
await width(1440);
await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: true }),
  join(WORK, 'sites')
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 120000 });
await frame.locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 30000 });
await pause(2000);

// ---- The whole bar with nothing open in Notes ----
for (const w of [1440, 1280, 1160, 1100]) {
  await width(w);
  await fit(`${w}, nothing open`);
  await shot(`bar-${w}`, ['.toolbar .notes-btn', '.toolbar .comment-pins-btn'], { themes: w === 1440 ? ALL : ['light'] });
}

// ---- The chosen size and mode, close up ----
await width(1440);
await shot('choice-rest', ['[aria-label="Desktop"][aria-checked="true"]'], { themes: ALL, area: CENTRE, pad: 12, scale: 2 });
await device('Phone').click();
await pause(900);
await mode(1).click();
await pause(900);
await win.keyboard.press('Escape');
await blur();
await shot(
  'choice-phone-preview',
  ['[aria-label="Phone"][aria-checked="true"]', '[aria-label="Mode"] [role="radio"]:nth-child(2)[aria-checked="true"]'],
  {
    area: CENTRE.slice(0, 1).concat('.toolbar .segmented[aria-label="Mode"]'),
    pad: 12,
    scale: 2
  }
);
await mode(0).click();
for (const name of ['Wide desktop', 'Tablet']) {
  await device(name).click();
  await pause(900);
  await win.keyboard.press('Escape');
  await blur();
  await shot(`choice-${name.split(' ')[0].toLowerCase()}`, [], { area: CENTRE.slice(0, 1), pad: 12, scale: 2 });
}
await device('Desktop').click();
await pause(900);

// The keyboard's focus on the chosen size, then on the chosen mode.
await win.locator('.width-input').focus();
await win.keyboard.press('Shift+Tab');
await shot('choice-focus-size', ['[aria-label="Desktop"][aria-checked="true"]:focus-visible'], {
  themes: ALL,
  area: CENTRE.slice(0, 1),
  pad: 14,
  scale: 2
});
await win.locator('.toolbar .comment-pins-btn').focus();
await win.keyboard.press('Shift+Tab');
await shot('choice-focus-mode', ['[aria-label="Mode"] [aria-checked="true"]:focus-visible'], {
  area: ['.toolbar .segmented[aria-label="Mode"]'],
  pad: 14,
  scale: 2
});
await blur();
// The pointer over a size and a mode that are not chosen.
await device('Tablet').hover();
await shot('choice-hover', ['[aria-label="Tablet"]:hover'], { area: CENTRE, pad: 12, scale: 2, keepPointer: true });

// ---- One size styled alone, in the bar and in the Inspector ----
await clickPreview(win, frame.locator('h1').first());
await pause(700);
await openRail(win.locator('.rail-right [data-rail="inspect"]'));
for (let i = 0; i < 2; i++) {
  await win.evaluate(() => window.dispatchEvent(new CustomEvent('inspector-open-section', { detail: 'style' })));
  await pause(450);
}
await win.locator('#dock-panel-inspect .style-scope').first().waitFor();
await blur();
await shot('scope-rest', ['#dock-panel-inspect .style-scope'], { area: ['#dock-panel-inspect .style-scope'], pad: 8, scale: 2 });
await win
  .locator('#dock-panel-inspect')
  .getByRole('radiogroup', { name: 'Edit styles for' })
  .first()
  .getByRole('radio', { name: /^Phone/ })
  .click();
await pause(1200);
await blur();
await shot('choice-styled-alone', ['.toolbar .narrowed-pencil'], { themes: ALL, area: CENTRE, pad: 12, scale: 2 });
await shot('scope-styled-alone', ['#dock-panel-inspect .segmented.narrowed'], {
  themes: ALL,
  area: ['#dock-panel-inspect .style-scope'],
  pad: 8,
  scale: 2
});
await device('Desktop').click();
await pause(900);

// ---- Comment pins on ----
await win.locator('.toolbar .comment-pins-btn').click();
await win.locator('.comment-pin-bar').waitFor();
await shot('comments-on', ['.toolbar .comment-pins-btn[aria-pressed="true"]'], { themes: ALL, area: CENTRE, pad: 12, scale: 2 });
await shot('comments-bar', ['.comment-pin-bar'], { themes: ['light'], area: ['.comment-pin-bar'], pad: 14, scale: 2 });
// One pin on the page: its count beside the glyph, and the dot in its corner on a narrow bar.
await clickPreview(win, frame.locator('h1').first());
const pinEditor = win.locator('.comment-pin-editor').first();
await pinEditor.waitFor();
await pinEditor.locator('textarea').fill('Make the heading shorter');
const foot = await win.locator('.canvas-scroll').boundingBox();
await win.mouse.click(foot.x + 6, foot.y + foot.height - 6);
await pinEditor.waitFor({ state: 'detached' });
await win.locator('.toolbar .comment-pins-btn').click();
await win.locator('.comment-pin-bar').waitFor({ state: 'detached' });
await blur();
for (const w of [1440, 1100]) {
  await width(w);
  await shot(`pins-counted-${w}`, ['.toolbar .comment-pins-btn'], { themes: ALL, area: CENTRE, pad: 12, scale: 2 });
}
await width(1440);

// ---- Zoom's menu ----
await win.locator('.toolbar .zoom-btn').click();
await win.locator('[role="menu"]').first().waitFor();
await shot('zoom-menu', ['[role="menu"]'], { area: ['.toolbar .zoom-btn', '[role="menu"]'], pad: 16, keepPointer: true });
await win.keyboard.press('Escape');
await pause(300);

// ---- Hide sidebar and fit page, on a laptop: the offer, its tooltip, the way back, the command menu, the shortcuts ----
await width(1280);
await openRail(win.locator('.rail [data-rail="layers"]').first());
await clickPreview(win, frame.locator('h1').first());
await pause(900);
const offer = win.locator('.status-bar .page-room');
await offer.waitFor();
await shot('laptop', ['.status-bar .page-room', '#dock-panel-inspect'], { themes: ['light'], area: ['.editor'] });
await offer.hover();
await pause(900);
await shot('laptop-offer-tip', ['[role="tooltip"]'], {
  area: ['.status-bar .page-room', '[role="tooltip"]'],
  pad: 24,
  scale: 2,
  keepPointer: true
});
await win.mouse.move(24, H - 60);
await win.keyboard.press(`${MOD}+k`);
const search = win.locator('[role="dialog"] input, .command-menu input').first();
await search.waitFor();
await search.fill('hide sidebar');
await pause(600);
await shot('command-menu', ['[role="option"]'], { themes: ['light'], area: ['[role="dialog"]'], pad: 16 });
await win.keyboard.press('Escape');
await win.keyboard.press('Escape');
await pause(500);
await win.keyboard.press(`${MOD}+Slash`);
const canvasKeys = win.getByText('Zoom in or out', { exact: true }).first();
await canvasKeys.waitFor();
await canvasKeys.scrollIntoViewIfNeeded();
await shot('shortcuts', ['[role="dialog"]'], { themes: ['light'], area: ['[role="dialog"]'], pad: 8 });
await win.keyboard.press('Escape');
await pause(500);
await win.keyboard.press(`${MOD}+Shift+Digit2`);
await win.locator('.status-bar .page-room.on').waitFor();
await pause(900);
await blur();
await shot('laptop-hidden', ['.status-bar .page-room.on'], { themes: ['light'], area: ['.editor'] });
await win.locator('.status-bar .page-room.on').click();
await win.locator('#editor-sidebar').first().waitFor();
await pause(700);

// ---- Notes with something open ----
await width(1440);
const notes = win.locator('.toolbar .notes-btn');
await notes.click();
const popover = win.locator('.notes-popover');
await popover.waitFor();
for (const text of ['Replace the placeholder privacy policy', 'Get final logo files from the client', 'Write the About page team bios']) {
  const field = popover.getByRole('textbox', { name: 'New task' });
  await field.fill(text);
  await field.press('Enter');
  await win.waitForFunction((t) => [...document.querySelectorAll('.notes-popover .task-title')].some((n) => n.value === t), text);
  await pause(200);
}
await pause(900);
await shot('notes-open', ['.notes-popover', '.toolbar .notes-btn[aria-expanded="true"]'], {
  area: ['.toolbar .notes-btn', '.notes-popover'],
  pad: 14
});
await win.keyboard.press('Escape');
await popover.waitFor({ state: 'detached' });
await blur();
await pause(300);
const END = ['.toolbar .toolbar-end > .icon-btn', '.toolbar .toolbar-end > :last-child'];
for (const w of [1440, 1280, 1160, 1100]) {
  await width(w);
  await fit(`${w}, three open`);
  await shot(`bar-counted-${w}`, ['.toolbar .notes-btn'], { themes: w === 1280 ? BOTH : w === 1100 ? ['light', 'forced'] : ['light'] });
  if (w === 1440 || w === 1100) await shot(`end-counted-${w}`, ['.toolbar .notes-btn'], { area: END, pad: 12, scale: 2 });
}

await look('light');
await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`toolbar choices capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');

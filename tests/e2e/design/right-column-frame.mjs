// Design capture harness for the editor's frame around the canvas: the right rail, the right column's shared frame and
// head for the AI, the Inspector and Site styles, the AI's run mark (working and waiting, on the rail and in the AI's
// head), and how the rails, the sidebar, the canvas, the right column and the toolbar's tiers share the window at
// 1440, 1280, 1180 and 1040 CSS pixels wide (1040 is the smallest window zoomed in, so it is reached with the app's
// own zoom, as a person reaches it). Drives the real (built) app; opt-in only, never part of `npm run test:e2e`,
// and it never calls a real provider:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/right-column-frame.mjs
//
// Every capture is checked on screen after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are `{state}--{theme}.png`: full windows, plus crops of the right column's
// head, the right rail and the toolbar.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { showRightPanel } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('right column frame capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT) throw new Error('DESIGN_CAPTURE_DIR must name a folder outside the repository');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-frame-')));
const BOTH = ['light', 'dark'];

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
const pause = (ms) => win.waitForTimeout(ms);
const frame = win.frameLocator('.frame-box iframe');
const written = [];

/**
 * Size the real window, so captures keep the display's own pixel density. Below the window's 1100px minimum the app's
 * own zoom takes the editor narrower (Increase App Zoom, one step), as it does for a person.
 */
async function size(w, h) {
  const zoomLevel = w < 1100 ? 0.5 : 0;
  const factor = Math.pow(1.2, zoomLevel);
  const native = await app.evaluate(
    ({ BrowserWindow }, [cw, ch, z, url]) => {
      // The editor's own window: the app keeps other, hidden windows once a project is open.
      const bw = BrowserWindow.getAllWindows().find((b) => b.webContents.getURL() === url);
      bw.unmaximize();
      bw.webContents.setZoomLevel(z);
      bw.setContentSize(cw, ch);
      return bw.getContentSize().join('x');
    },
    [Math.round(w * factor), Math.round(h * factor), zoomLevel, win.url()]
  );
  // A busy machine takes a while to resize and relayout: wait for the size rather than for a fixed time.
  let got = [];
  for (let i = 0; i < 40; i++) {
    await pause(250);
    got = await win.evaluate(() => [innerWidth, innerHeight]);
    if (Math.abs(got[0] - w) <= 1 && Math.abs(got[1] - h) <= 1) break;
  }
  if (Math.abs(got[0] - w) > 1 || Math.abs(got[1] - h) > 1)
    throw new Error(`window is ${got.join('x')} CSS px (native ${native}), expected ${w}x${h}`);
  await pause(600);
}

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
}

/** Regions of the window: the whole window, or one part of the frame. */
async function region(name) {
  if (name === 'window') return undefined;
  const vp = await win.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const box = async (sel) => {
    const b = await win.locator(sel).first().boundingBox();
    if (!b) throw new Error(`region ${name}: ${sel} has no box`);
    return b;
  };
  if (name === 'right-head') {
    // The right column's head and the first rows under it, with the rail beside it and a strip of the canvas.
    const b = await box('.workspace');
    const x = Math.floor(vp.width - 48 - 320 - 40);
    return { x, y: Math.floor(b.y - 1), width: vp.width - x, height: 190 };
  }
  if (name === 'right-rail') {
    const b = await box('.rail-right');
    return { x: Math.floor(b.x + b.width - 300), y: Math.floor(b.y - 1), width: 300, height: 200 };
  }
  if (name === 'toolbar') {
    const b = await box('.toolbar');
    return { x: 0, y: 0, width: vp.width, height: Math.ceil(b.y + b.height + 40) };
  }
  if (name === 'more-menu') {
    const b = await box('.toolbar');
    return { x: Math.floor(vp.width / 2 - 80), y: 0, width: Math.ceil(vp.width / 2 + 80), height: Math.ceil(b.height + 260) };
  }
  throw new Error(`unknown region ${name}`);
}

/** Capture a state; `check` must be visible at the moment of capture. */
async function shot(state, check, { themes = BOTH, area = 'window', pointer = 'rest' } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    if (pointer) {
      // Through an empty stretch of the status bar: moves into the preview frame (its own process) never reach this
      // document, so a control hovered by the previous step would otherwise stay hovered.
      const [w, h] = await win.evaluate(() => [innerWidth, innerHeight]);
      await win.mouse.move(Math.round(w / 2), h - 6);
      await win.mouse.move(Math.round(w / 3), h - 6);
    }
    await pause(250);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    // Electron's own capture of the window as drawn: Playwright's screenshot measures the page without the app's zoom
    // and would cut a zoomed window short. A region is in CSS pixels; the capture's rectangle is in window points.
    const clip = await region(area);
    const png = await app.evaluate(
      async ({ BrowserWindow }, [url, c]) => {
        const bw = BrowserWindow.getAllWindows().find((b) => b.webContents.getURL() === url);
        const z = bw.webContents.getZoomFactor();
        const rect = c && {
          x: Math.round(c.x * z),
          y: Math.round(c.y * z),
          width: Math.round(c.width * z),
          height: Math.round(c.height * z)
        };
        const img = await (rect ? bw.webContents.capturePage(rect) : bw.webContents.capturePage());
        return img.toPNG().toString('base64');
      },
      [win.url(), clip ?? null]
    );
    writeFileSync(path, Buffer.from(png, 'base64'));
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

const escape = async (n = 1) => {
  for (let i = 0; i < n; i++) (await win.keyboard.press('Escape'), await pause(150));
};
const rightButton = (id) => win.locator(`.rail-right [data-rail="${id}"]`);
const pressed = async (id) => (await rightButton(id).getAttribute('aria-pressed')) === 'true';
/** The right column on one of its views, or hidden (`null`). */
async function right(view) {
  if (view === null) {
    for (const id of ['ai', 'inspect', 'styles'])
      if ((await rightButton(id).count()) && (await pressed(id))) (await rightButton(id).click(), await pause(300));
  } else if (view === 'ai') {
    if (!(await pressed('ai'))) await rightButton('ai').click();
    await win.locator('#editor-ai').waitFor();
  } else {
    await showRightPanel(win, view);
  }
  await pause(500);
}
async function pages(open = true) {
  const b = win.locator('.rail:not(.rail-right) [aria-label="Pages"]');
  if (((await b.getAttribute('aria-pressed')) === 'true') !== open) await b.click();
  await pause(400);
}
/** The AI's run, pushed through the agent's own event channel. */
const run = async (status) => {
  await app.evaluate(
    ({ BrowserWindow }, [e, url]) =>
      BrowserWindow.getAllWindows()
        .find((b) => b.webContents.getURL() === url)
        .webContents.send('ai:event', e),
    [{ runId: 'r_frame', conversationId: 'frame', kind: 'status', status }, win.url()]
  );
  await pause(600);
};

await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
await size(1440, 900);

// ---- A populated project: the business starter with its sample images ----
const sites = join(WORK, 'sites');
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: true }),
  sites
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 180000 });
await pause(1500);
await pages();
await right('inspect');

// ---- 1440: each view of the right column at rest, the column hidden, a selection ----
await shot('frame-inspect-1440', '#dock-panel-inspect .insp-head');
await shot('head-inspect', '#dock-panel-inspect .insp-head', { themes: ['light'], area: 'right-head' });
await shot('toolbar-1440', '.toolbar', { themes: ['light'], area: 'toolbar' });
await right('ai');
await shot('frame-ai-1440', '#editor-ai .ai-column-head');
await shot('head-ai', '#editor-ai .ai-column-head', { themes: ['light'], area: 'right-head' });
await right('styles');
await shot('frame-styles-1440', '#dock-panel-styles .ss-sections');
await shot('head-styles', '#dock-panel-styles .ss-sections', { themes: ['light'], area: 'right-head' });
await right('inspect');
await frame.locator('h1').first().click();
await pause(900);
await shot('frame-selected-1440', '.ov-selected', { themes: ['light'] });
await shot('head-selected', '.ov-selected', { themes: ['light'], area: 'right-head' });
await escape(3);
await right(null);
await pages(false);
await shot('frame-closed-1440', '.rail-right', { themes: ['light'] });
await pages();
await right('inspect');

// ---- The AI working and waiting: on the rail while the Inspector shows, then in the AI's own head ----
await run('running');
await shot('rail-ai-busy', '.rail-right .rail-ai[data-run]', { area: 'right-rail' });
await run('awaiting-input');
await shot('rail-ai-waiting', '.rail-right .rail-ai[data-run]', { themes: ['light'], area: 'right-rail' });
await right('ai');
await run('running');
await shot('head-ai-busy', '#editor-ai .ai-column-head', { themes: ['light'], area: 'right-head' });
await run('awaiting-input');
await shot('head-ai-waiting', '#editor-ai .ai-column-head', { themes: ['light'], area: 'right-head' });
await run('cancelled');
await pause(600);
await right('inspect');

// ---- Narrower windows: Pages and the Inspector, then the AI, and the toolbar's tiers ----
await size(1280, 800);
await shot('frame-inspect-1280', '#dock-panel-inspect .insp-head', { themes: ['light'] });
await shot('toolbar-1280', '.toolbar', { themes: ['light'], area: 'toolbar' });
await size(1180, 760);
await shot('frame-inspect-1180', '#dock-panel-inspect .insp-head');
await shot('toolbar-1180', '.toolbar', { themes: ['light'], area: 'toolbar' });
await right('ai');
await shot('frame-ai-1180', '#editor-ai .ai-column-head', { themes: ['light'] });
await right('inspect');
await size(1040, 720);
await shot('frame-inspect-1040', '#dock-panel-inspect .insp-head');
await shot('toolbar-1040', '.toolbar', { themes: ['light'], area: 'toolbar' });
await right('ai');
await shot('frame-ai-1040', '#editor-ai .ai-column-head', { themes: ['light'] });
await right('inspect');
{
  // Whatever the narrowest tier moves out of the bar, opened.
  const more = win.locator('.toolbar-more');
  if (await more.count()) {
    await more.click();
    await pause(400);
    await shot('more-menu-1040', '[role="menu"]', { themes: ['light'], area: 'more-menu', pointer: null });
    await escape();
  }
}

await app.close();
rmSync(WORK, { recursive: true, force: true });
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`right column frame capture: ${written.length} written, ${count} PNGs in ${OUT}`);

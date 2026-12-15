// Design capture harness for the editor toolbar: its canvas controls (preview width, zoom, preview colors and the
// Edit/Preview mode) and its end (Undo, Redo, Share, Publish), at rest, with something to undo, in Preview, while the
// AI works and while it asks, with the Zoom menu open, with the column grid on, and at a wide (1920), the full (1440),
// compact (1180) and overflow (1040) widths, in light and dark. A site with a dark palette adds Preview colors to the
// bar, and at 1040 its More menu. Drives the real (built) app and writes crops of the bar with the top of the canvas
// under it. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/editor-toolbar.mjs
//
// Every capture is checked on screen after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `{state}--{theme}.png`.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('editor toolbar capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
// Defaults to a folder under the OS temp folder; set DESIGN_CAPTURE_DIR to keep the images elsewhere.
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'editor-toolbar');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-toolbar-')));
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
await win.setViewportSize({ width: 1440, height: H });
await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(300);
}

/** The bar, with the top of the canvas under it (where the canvas says its own width and scale). */
async function region(name) {
  const vp = win.viewportSize();
  const bar = await win.locator('.toolbar').first().boundingBox();
  if (!bar) throw new Error('the toolbar has no box');
  const bottom = Math.ceil(bar.y + bar.height);
  if (name === 'top') return { x: 0, y: 0, width: vp.width, height: Math.min(vp.height, bottom + 56) };
  // A menu open under the bar's centre or end.
  if (name === 'menu')
    return { x: Math.round(vp.width / 2 - 200), y: 0, width: Math.round(vp.width / 2 + 200), height: Math.min(vp.height, bottom + 340) };
  throw new Error(`unknown region ${name}`);
}

/** Capture a state; `check` must be visible at the moment of capture. */
async function shot(state, check, { themes = BOTH, area = 'top', keepPointer = false } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    // Park the pointer on the empty foot of the icon rail, away from every toolbar control.
    if (!keepPointer) await win.mouse.move(24, win.viewportSize().height - 60);
    await pause(200);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, clip: await region(area) });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

const escape = async (n = 1) => {
  for (let i = 0; i < n; i++) (await win.keyboard.press('Escape'), await pause(150));
};
const width = async (w) => {
  await win.setViewportSize({ width: w, height: H });
  await pause(900);
};
// AI run states, pushed through the agent's own event channel as the main process sends them.
async function emit(e) {
  // To every window: the editor's is not always the first the app made.
  await app.evaluate(({ BrowserWindow }, ev) => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('ai:event', ev);
  }, e);
  await pause(250);
}
const apply = (operations, label) =>
  win.evaluate(
    async ([operations, label]) => {
      const r = await window.builder.project.apply({ operations, label });
      if (!r.ok) throw new Error(`${label}: ${r.error?.message}`);
    },
    [operations, label]
  );

// ---- A populated project, just opened: nothing to undo or redo ----
const sites = join(WORK, 'sites');
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: true }),
  sites
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 120000 });
await pause(1500);

for (const w of [1920, 1440, 1180, 1120, 1040]) {
  await width(w);
  const tier = await win.locator('.toolbar').getAttribute('data-tier');
  const undo = await win.locator('.toolbar button[aria-label^="Undo"]').first().getAttribute('aria-label');
  console.log(`tier at ${w}: ${tier}; ${undo}`);
  await shot(`rest-${w}`, '.toolbar button[aria-label^="Redo"]:is([disabled], [aria-disabled="true"])');
}
// The column grid on, where the bar has room for its toggle.
await width(1920);
const grid = win.locator('.toolbar .column-grid-split > [aria-label="Column grid"]');
await grid.click();
await shot('grid-on-1920', '.toolbar .column-grid-split > [aria-pressed="true"]');
await grid.click();
await win.locator('.toolbar .column-grid-split > [aria-pressed="false"]').waitFor();
// Off the toggle before the window narrows: at 1440 the Mode tray is where it was, and would show Preview's tooltip.
await win.mouse.move(24, H - 60);
await width(1440);

// An edit made: Undo names it, Redo has nothing yet.
const home = await win.evaluate(async () => {
  const s = await window.builder.project.snapshot();
  return s.state.site.homePageId;
});
await apply([{ type: 'page.update', pageId: home, seoTitle: 'Harbour Lane Studio, interior design in Wellington' }], 'Change search title');
await win.locator('.toolbar [aria-label^="Undo "]:not([disabled])').waitFor();
await shot('undo-1440', '.toolbar [aria-label^="Undo "]:not([disabled])');

// Preview mode.
await win.locator('.toolbar .segmented[aria-label="Mode"] [role="radio"]').nth(1).click();
await pause(700);
await shot('preview-1440', '.segmented[aria-label="Mode"] [role="radio"]:nth-child(2)[aria-checked="true"]');
await width(1040);
await shot('preview-1040', '.segmented[aria-label="Mode"] [role="radio"]:nth-child(2)[aria-checked="true"]');
await width(1440);
await win.locator('.toolbar .segmented[aria-label="Mode"] [role="radio"]').nth(0).click();
// Back in Edit, nothing in the bar keeps focus, so no tooltip stays up into the next capture.
await win.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
await pause(500);

// The AI working on the site, then waiting for the author's answer, in the conversation the project has open.
const conversationId = (await win.evaluate(() => window.builder.ai.conversations())).active.id;
const aiRun = { runId: 'r_toolbar', conversationId, kind: 'status', mode: 'edit' };
await emit({ ...aiRun, status: 'running' });
await win.locator('.save-state', { hasText: 'AI is working' }).waitFor();
await shot('ai-working-1440', '.save-state:has-text("AI is working")');
// Where the names are crowded, the same state in its shorter words, in the slot Saved had.
await width(1120);
await shot('ai-working-1120', '.save-state.ai .save-short', { themes: ['light'] });
await width(1440);
// Sent again once the thread the request started has been read, which brings its status with it.
await emit({ ...aiRun, status: 'awaiting-input' });
await pause(600);
await emit({ ...aiRun, status: 'awaiting-input' });
await win.locator('.save-state', { hasText: 'AI is waiting for you' }).waitFor();
await shot('ai-asking-1440', '.save-state:has-text("AI is waiting for you")');
await width(1040);
await shot('ai-asking-1040', '.save-state:has-text("AI is waiting for you")', { themes: ['light'] });
await width(1440);
await emit({ ...aiRun, status: 'cancelled' });
await pause(600);

// The Zoom menu open, then a custom width at 75%.
await win.locator('.toolbar .zoom-btn').click();
await pause(300);
await shot('zoom-menu', '.menu', { area: 'menu', keepPointer: true });
await escape();
const field = win.locator('.width-input');
await field.fill('600');
await field.press('Enter');
await win.locator('.toolbar .zoom-btn').click();
await win.getByRole('menuitemradio', { name: '75%' }).click();
await pause(900);
await shot('custom-width', '.width-input', { themes: ['light'] });
await win.locator('.toolbar .zoom-btn').click();
await win.getByRole('menuitemradio', { name: /Fit/ }).click();
await win.getByRole('radio', { name: 'Desktop', exact: true }).first().click();
await pause(700);

// A site with a dark palette: Preview colors joins the canvas controls, and at 1040 they move into More.
await apply([{ type: 'token.setColorScheme', mode: 'system' }], 'Add a dark palette');
await win.locator('.toolbar .scheme-btn').waitFor();
await pause(600);
await shot('dark-palette-1440', '.toolbar .scheme-btn');
await width(1040);
await shot('dark-palette-1040', '.toolbar :is(.toolbar-more, .scheme-btn)');
const more = win.locator('.toolbar .toolbar-more');
if (await more.count()) {
  await more.click();
  await pause(300);
  await shot('more-menu-1040', '.menu', { themes: ['light'], area: 'menu', keepPointer: true });
  await escape();
}
await width(1440);

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`editor toolbar capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');

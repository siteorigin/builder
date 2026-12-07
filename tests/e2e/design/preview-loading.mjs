// Design capture for the page on its way: the outline the canvas draws while a project opens and its preview starts,
// from the first moment after the click, through the wait, to the editor's first page loading, at a phone width, with
// motion reduced, and the cards and strip that take over when the wait runs long or another page opens. Opt-in only,
// never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/preview-loading.mjs
//
// Drives the real (built) app on a real project. The open is held at the main process's own handler, and the page's
// requests at the preview's origin, so each stage holds still. Stills freeze every running animation at one moment
// (FREEZE_MS) so the same state captures the same way each run; the filmstrip seeks them through one cycle (SPAN_MS)
// and tiles the frames. Every still checks its state on screen and throws rather than writing a wrong image.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createProject, launch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('preview loading capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT || !isAbsolute(OUT)) throw new Error('DESIGN_CAPTURE_DIR must be an absolute path outside the repository');
mkdirSync(OUT, { recursive: true });
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-loading-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const FULL = { width: 1440, height: 900 };
const SMALLEST = { width: 1100, height: 700 };
const NAME = 'Harbour Lane Studio';
/** Where in their cycle running animations are held for a still. */
const FREEZE_MS = Number(process.env.FREEZE_MS ?? 700);
/** How long a cycle the filmstrip seeks through, and how many frames it takes of it. */
const SPAN_MS = Number(process.env.SPAN_MS ?? 1800);
const FRAMES = 8;

const { app, win, errors } = await launch(WORK);
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));

let motion = 'no-preference';
async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme, reducedMotion: motion });
  await pause(200);
}
/** Hold every running animation at `t` ms into its own timeline, or let them all run again. */
// Held `t` ms into each animation's own cycle, its delay set aside (a sweep kept in step with an earlier one starts
// part-way through), so the same state captures the same way each run.
const freeze = (t) =>
  win.evaluate((t) => document.getAnimations().forEach((a) => (a.pause(), a.effect?.updateTiming({ delay: 0 }), (a.currentTime = t))), t);
const thaw = () => win.evaluate(() => document.getAnimations().forEach((a) => a.play()));
/** Throw, refusing to write, unless `ok`. */
const must = (ok, what) => {
  if (!ok) throw new Error(`${what}; refusing to write`);
};

/** Capture a state in each theme, animations held at FREEZE_MS; `check` must be visible at the moment of capture. */
async function shot(state, check, themes = BOTH, text = null) {
  for (const theme of themes) {
    await setTheme(theme);
    await freeze(FREEZE_MS);
    const target = win.locator(check).first();
    must(await target.isVisible().catch(() => false), `state "${state}" (${theme}) did not render "${check}"`);
    if (text) must((await target.innerText()).includes(text), `state "${state}" (${theme}) is missing "${text}"`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path });
    written.push(path);
    console.log('wrote', path);
    await thaw();
  }
  await setTheme('light');
}

/** Seek the running animations through one cycle and tile FRAMES of `region` into one labelled sheet. */
async function filmstrip(sheet, region) {
  const box = await win.locator(region).first().boundingBox();
  must(box, `the filmstrip region "${region}" is not on screen`);
  const clip = { x: Math.round(box.x), y: Math.round(box.y), width: Math.floor(box.width), height: Math.floor(box.height) };
  const dir = join(OUT, `${sheet}-frames`);
  mkdirSync(dir, { recursive: true });
  const frames = [];
  for (let i = 0; i < FRAMES; i++) {
    const t = Math.round((SPAN_MS * i) / FRAMES);
    await freeze(t);
    const path = join(dir, `t${String(t).padStart(4, '0')}ms.png`);
    await win.screenshot({ path, clip });
    frames.push(path);
  }
  await thaw();
  const path = join(OUT, `${sheet}--light.png`);
  execFileSync('bash', [join(homedir(), '.claude/skills/design-review/scripts/filmstrip.sh'), 'sheet', path, '4', ...frames]);
  rmSync(dir, { recursive: true, force: true });
  written.push(path);
  console.log(`wrote ${path}: ${FRAMES} frames over ${SPAN_MS} ms`);
}

// A real project, made and closed again, so Welcome lists it.
await createProject(win, { name: NAME, parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });
await pause(1000);
await win.evaluate(() => window.builder.projects.close());
await win.locator('.recent-card', { hasText: NAME }).waitFor({ timeout: 30000 });
const KEPT = join(WORK, 'userdata', 'kept-pages');
/** Forget the picture kept of the page, so the next opening draws the outline rather than the picture (#1766). */
const forgetKept = () => existsSync(KEPT) && rmSync(KEPT, { recursive: true, force: true });
const card = () => win.locator('.recent-card', { hasText: NAME });

/** Hold the main process's open until released: the real handler runs when it is. */
const holdOpen = () =>
  app.evaluate(({ ipcMain }) => {
    const handlers = ipcMain._invokeHandlers;
    const real = globalThis.__realOpen ?? handlers.get('projects:open');
    globalThis.__realOpen = real;
    let release;
    globalThis.__openGate = new Promise((r) => (release = r));
    globalThis.__releaseOpen = release;
    ipcMain.removeHandler('projects:open');
    ipcMain.handle('projects:open', async (...args) => {
      await globalThis.__openGate;
      return real(...args);
    });
  });
const releaseOpen = () => app.evaluate(() => globalThis.__releaseOpen());

/** Every page the preview serves waits until released, so the frame stays loading. */
let releasePage = () => undefined;
const PREVIEW = /^https?:\/\/(127\.0\.0\.1|localhost|[^/]+\.localhost):\d+\//;
const holdPages = async () => {
  const gate = new Promise((r) => (releasePage = r));
  await app.context().route(PREVIEW, async (route) => {
    await gate;
    await route.continue().catch(() => undefined);
  });
};
const letPagesGo = async () => {
  releasePage();
  await app.context().unroute(PREVIEW);
};
const status = (s) =>
  app.evaluate(
    ({ BrowserWindow }, s) =>
      (
        BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('app://editor')) ?? BrowserWindow.getAllWindows()[0]
      ).webContents.send('runtime:status', s),
    s
  );
const away = () => win.mouse.move(FULL.width - 4, FULL.height - 4);
const closeProject = async () => {
  await win.evaluate(() => window.builder.projects.close());
  await card().waitFor({ timeout: 30000 });
};

// ---- The window's outline while the project opens ----
await win.setViewportSize(FULL);
await setTheme('light');
forgetKept();
await holdOpen();
await holdPages();
await away();
await card().click();
await pause(120);
await away();
// The first moment after the click, before the wait is long enough to say anything.
await shot('opening-early', '.editor-skeleton [data-testid="canvas-skeleton"]', LIGHT);
await pause(1400);
await shot('opening-wait', '.editor-skeleton [data-testid="canvas-skeleton"]');
await filmstrip('opening-filmstrip', '.editor-skeleton .sk-canvas');
motion = 'reduce';
await shot('opening-reduced-motion', '.editor-skeleton [data-testid="canvas-skeleton"]', LIGHT);
motion = 'no-preference';
await win.setViewportSize(SMALLEST);
await pause(250);
await shot('opening-smallest', '.editor-skeleton [data-testid="canvas-skeleton"]', LIGHT);
await win.setViewportSize(FULL);
await pause(250);

// ---- The editor's first page: the outline over the page loading ----
await releaseOpen();
await win.locator('main.canvas').waitFor({ timeout: 60000 });
await win.locator('.frame-box iframe').first().waitFor({ state: 'attached', timeout: 90000 });
const url = await win
  .locator('.frame-box iframe')
  .first()
  .getAttribute('src')
  .then((s) => new URL(s).origin);
await away();
await pause(600);
must(await win.locator('main.canvas[data-frame="loading"]').count(), 'the first page is not loading');
await shot('first-page-loading', 'main.canvas [data-testid="canvas-skeleton"]');

// ---- A start that runs long: the card that takes over from the outline ----
await status({ state: 'starting' });
await pause(16000);
await shot('slow-start', 'main.canvas .canvas-state .status-card', LIGHT, 'longer than usual');
await status({ state: 'ready', url });
await win.locator('.frame-box iframe').first().waitFor({ state: 'attached', timeout: 30000 });
await pause(300);

// ---- The page as it arrives, for what the outline stood in for ----
await letPagesGo();
await win.locator('main.canvas[data-frame="ready"]').waitFor({ timeout: 90000 });
await pause(1500);
await shot('page-ready', 'main.canvas[data-frame="ready"]', LIGHT);

// ---- Another page opening in the editor: the strip above the page ----
await holdPages();
const about = win.locator('.side-panel .list-item[aria-label="About"]').first();
// The rail's button toggles its panel: pressed only when Pages is not the one open.
if (!(await about.isVisible().catch(() => false))) await win.locator('.rail [aria-label="Pages"]').click();
await about.click();
await pause(900);
await away();
await shot('page-switch', '.frame-status', LIGHT, 'About');
await letPagesGo();
await win.locator('main.canvas[data-frame="ready"]').waitFor({ timeout: 90000 });

// ---- Opened at a phone's width: the outline at the frame's own width ----
await win.getByRole('radio', { name: 'Phone' }).click();
await pause(800);
await closeProject();
forgetKept();
await holdPages();
await card().click();
await win.locator('main.canvas [data-testid="canvas-skeleton"]').waitFor({ timeout: 60000 });
await pause(1400);
await away();
await shot('first-page-phone', 'main.canvas [data-testid="canvas-skeleton"]', LIGHT);
await letPagesGo();
await win.locator('main.canvas[data-frame="ready"]').waitFor({ timeout: 90000 });
await win.getByRole('radio', { name: 'Desktop', exact: true }).click();
await pause(500);

await app.close();
const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`preview loading capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));

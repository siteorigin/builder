// Design capture for the canvas's startup progress (StartupProgress, #4403): the bar and phase in the strip above the
// page while a project's first page is on its way. A new project's starter page standing in while its website tools
// are set up, every phase of the preview's start held still, the page opening, the page as it last rendered standing
// in on a second opening, the outline (in the other scheme, at a custom width beside the width label, in the smallest
// window), the sheen with motion allowed, and the whole start at real speed, frame by frame, with its timing.
// Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/startup-progress.mjs
//
// Drives the real (built) app on a real project. Each phase is held by the main process itself: the editor window's
// sends are wrapped so the preview's own `runtime:status` (and the runtime a `project:changed` carries) is held back
// while a phase is shown, and the phase is sent through the same channel; the page's requests are held at the
// preview's origin so the frame stays loading. Every capture checks the phase on screen after it settles and throws
// rather than writing a wrong image. Files are `{state}--{theme}.png`; strip close-ups are `strip-{phase}.png`, drawn
// at 2x so the 12px type and 4px bar can be read, and `realtime/t{ms}.png` the start at real speed.
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import sharp from 'sharp';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { launch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('startup progress capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT || !isAbsolute(OUT)) throw new Error('DESIGN_CAPTURE_DIR must be an absolute path outside the repository');
mkdirSync(join(OUT, 'realtime'), { recursive: true });
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-progress-')));
const FULL = { width: 1440, height: 900 };
const SMALLEST = { width: 1100, height: 700 };
const NAME = 'Harbour Lane Studio';
const STEPS = ['process', 'natives', 'loading', 'creating', 'listening', 'first-page'];

const { app, win, errors } = await launch(WORK);
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const progress = win.locator('[data-testid="startup-progress"]');

// Motion allowed: with it reduced, neither picture stands in (Canvas `standIn`, `keptShown`) and the outline is drawn.
async function setTheme(theme, motion = 'no-preference') {
  await win.emulateMedia({ colorScheme: theme, reducedMotion: motion });
  await pause(200);
}
const must = (ok, what) => {
  if (!ok) throw new Error(`${what}; refusing to write`);
};

/** The progress must be on screen in `phase` (or gone, for null) at the moment of capture. */
async function checkPhase(phase) {
  if (phase === null) return must(!(await progress.count()), 'the startup progress is still shown');
  // Shown once the wait has lasted long enough (StartupProgress APPEAR_MS), then faded in.
  await win
    .locator('[data-testid="startup-progress"].shown')
    .waitFor({ timeout: 3000 })
    .catch(() => undefined);
  await pause(200);
  must(
    await progress.evaluate((el) => el.classList.contains('shown') && getComputedStyle(el).opacity === '1').catch(() => false),
    `the startup progress is not shown for "${phase}"`
  );
  must(
    (await progress.getAttribute('data-phase')) === phase,
    `the startup progress shows "${await progress.getAttribute('data-phase')}", not "${phase}"`
  );
}

/** The whole window in each theme, the progress checked in `phase`. */
async function shot(state, phase, themes = ['light']) {
  for (const theme of themes) {
    await setTheme(theme);
    await win.mouse.move(FULL.width - 4, 300);
    await pause(250);
    await checkPhase(phase);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

/** The canvas's top-left corner around the strip, at 2x. */
async function strip(name, phase, dir = OUT) {
  await checkPhase(phase);
  const c = await win.locator('main.canvas').boundingBox();
  const clip = { x: Math.round(c.x), y: Math.round(c.y), width: Math.min(520, Math.floor(c.width)), height: 120 };
  const png = await win.screenshot({ clip });
  const path = join(dir, `${name}.png`);
  await sharp(png)
    .resize({ width: clip.width * 2, kernel: 'lanczos3' })
    .toFile(path);
  written.push(path);
  return path;
}

// ---- The main process holds the preview's own status back while a phase is shown ----
const editorWindow = ({ BrowserWindow }) =>
  BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('app://editor')) ?? BrowserWindow.getAllWindows()[0];
await app.evaluate((electron, finder) => {
  // oxlint-disable-next-line typescript/no-implied-eval -- the app's main process is handed the function as text
  const w = new Function(`return (${finder})`)()(electron);
  const wc = w.webContents;
  globalThis.__realSend = wc.send.bind(wc);
  globalThis.__held = null;
  globalThis.__lastStatus = null;
  wc.send = (channel, payload) => {
    if (channel === 'runtime:status') globalThis.__lastStatus = payload;
    if (globalThis.__held) {
      if (channel === 'runtime:status') return;
      if (channel === 'project:changed' && payload)
        for (const k of ['snapshot', 'fields'])
          if (payload[k]?.runtime) {
            globalThis.__lastStatus = payload[k].runtime;
            payload = { ...payload, [k]: { ...payload[k], runtime: globalThis.__held } };
          }
    }
    return globalThis.__realSend(channel, payload);
  };
}, editorWindow.toString());
let attempt = 100;
/** Show `status` and hold it: each a start of its own, so the canvas's slow-start timer begins afresh. */
const hold = (status) =>
  app.evaluate((_, s) => {
    globalThis.__held = s;
    globalThis.__realSend('runtime:status', s);
  }, status);
/** Stop holding: the preview's own last status is sent again. */
const unhold = () =>
  app.evaluate(() => {
    globalThis.__held = null;
    if (globalThis.__lastStatus) globalThis.__realSend('runtime:status', globalThis.__lastStatus);
  });
const lastStatus = () => app.evaluate(() => globalThis.__lastStatus);
const starting = (upTo) => {
  const at = Date.now();
  const steps = upTo ? STEPS.slice(0, STEPS.indexOf(upTo) + 1).map((step, i) => ({ step, at: at - (10 - i) * 400 })) : undefined;
  return { state: 'starting', attempt: attempt++, ...(steps ? { steps } : {}) };
};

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
const freePages = async () => {
  releasePage();
  await app.context().unroute(PREVIEW);
};

await win.setViewportSize(FULL);
await setTheme('light');

// ---- A new project: its starter's page stands in while its website tools are set up ----
// Nothing is held until the picture stands in: the main process pictures the starter's page through the preview.
const created = win.evaluate((o) => window.builder.projects.create(o), {
  name: NAME,
  parentDir: join(WORK, 'sites'),
  starter: 'business',
  sampleImages: false
});
await win.locator('main.canvas').waitFor({ timeout: 60000 });
// Its first moment is the preview not asked for yet; the setup is the one held.
await win.locator('[data-testid="startup-progress"][data-phase="setup"]').waitFor({ timeout: 60000 });
await hold({ state: 'preparing', message: 'Setting up website tools' });
await pause(600);
await shot('setup', 'setup', ['light', 'dark']);
const phases = [];
phases.push(await strip('strip-1-setup', 'setup'));

// ---- Each phase of the start, held ----
await hold(starting(null));
await pause(400);
phases.push(await strip('strip-2-starting', 'starting'));
for (const [i, step] of STEPS.entries()) {
  await hold(starting(step));
  await pause(400);
  phases.push(await strip(`strip-${i + 3}-${step}`, step));
  if (step === 'loading') await shot('loading', 'loading', ['light', 'dark']);
}
must((await created).ok, 'the project was not created');

// ---- The preview running, its page loading in the frame ----
for (let t = Date.now(); Date.now() - t < 90000;) {
  const s = await lastStatus();
  if (s?.state === 'ready') break;
  await pause(250);
}
must((await lastStatus())?.state === 'ready', 'the preview never started');
await holdPages();
await unhold();
await win.locator('.frame-box iframe').first().waitFor({ state: 'attached', timeout: 30000 });
await pause(600);
await shot('opening', 'opening');
phases.push(await strip('strip-9-opening', 'opening'));
await freePages();
await win.locator('main.canvas[data-frame="ready"]').waitFor({ timeout: 90000 });
await pause(800);
await checkPhase(null);
// The page settles and the app keeps a picture of it for the next opening.
await pause(3000);

/** Close the project and open it again from Welcome, holding its pages (and, given one, its phase). */
async function reopen(phase) {
  await win.evaluate(() => window.builder.projects.close());
  await win.locator('.recent-card', { hasText: NAME }).waitFor({ timeout: 30000 });
  await holdPages();
  if (phase) await hold(phase);
  await win.locator('.recent-card', { hasText: NAME }).click();
  await progress.waitFor({ timeout: 60000 });
  if (phase) await hold(phase);
  await pause(800);
}
async function settle() {
  await unhold();
  await freePages();
  await win.locator('main.canvas[data-frame="ready"]').waitFor({ timeout: 90000 });
  await pause(1500);
}

// ---- Opened again: the page as it last rendered stands in ----
await reopen(starting('loading'));
must(await win.locator('[data-testid="kept-page"]').count(), 'the kept page is not standing in');
await shot('kept-loading', 'loading');
// The pointer over the picture says the page is on its way: what is under the middle of the page, and its cursor.
const pointer = await win.evaluate(() => {
  const b = document.querySelector('[data-testid="kept-page"]').getBoundingClientRect();
  const el = document.elementFromPoint(b.left + b.width / 2, b.top + 200);
  return { under: el?.className ?? null, cursor: el ? getComputedStyle(el).cursor : null };
});
writeFileSync(join(OUT, 'kept-pointer.json'), JSON.stringify(pointer));
console.log('pointer over the kept page', JSON.stringify(pointer));
await settle();

// ---- Opened again in the other scheme, with motion reduced: the outline, the bar standing still ----
await setTheme('dark', 'reduce');
await win.evaluate(() => window.builder.projects.close());
await win.locator('.recent-card', { hasText: NAME }).waitFor({ timeout: 30000 });
await holdPages();
await hold(starting('creating'));
await win.locator('.recent-card', { hasText: NAME }).click();
await progress.waitFor({ timeout: 60000 });
await hold(starting('creating'));
await pause(800);
must(await win.locator('[data-testid="canvas-skeleton"]').count(), 'the outline is not drawn');
await win.mouse.move(FULL.width - 4, 300);
await checkPhase('creating');
await win.screenshot({ path: join(OUT, 'outline-creating--dark.png') });
written.push(join(OUT, 'outline-creating--dark.png'));
await settle();
await setTheme('light');

// ---- A width between the presets: the strip shares its row with the width label ----
const widthInput = win.locator('input[aria-label="Preview width in pixels"]');
await widthInput.fill('1000');
await widthInput.press('Enter');
await pause(1000);
await reopen(starting('first-page'));
await shot('custom-width', 'first-page');
await settle();
await widthInput.fill('1280');
await widthInput.press('Enter');
await pause(1000);

// ---- The smallest window ----
await win.setViewportSize(SMALLEST);
await pause(600);
await reopen(starting('natives'));
await shot('smallest', 'natives');
await settle();
await win.setViewportSize(FULL);
await pause(600);

// ---- With motion allowed: the sheen across the fill ----
await reopen(starting('listening'));
await setTheme('light', 'no-preference');
const sheen = [];
for (const ms of [0, 300, 600, 900, 1200, 1500]) {
  sheen.push(await strip(`sheen-t${String(ms).padStart(4, '0')}`, 'listening'));
  await pause(300);
}
await settle();

// ---- The whole start at real speed, nothing held: a frame every ~120 ms, and when each phase began ----
// The preview is stopped first, so the opening has to start it again.
await win.evaluate(() => window.builder.projects.close());
await win.locator('.recent-card', { hasText: NAME }).waitFor({ timeout: 30000 });
await pause(1500);
await setTheme('light', 'no-preference');
await win.locator('.recent-card', { hasText: NAME }).click();
const t0 = Date.now();
const timeline = [];
let last = null;
const frames = [];
for (let n = 0; Date.now() - t0 < 30000; n++) {
  // Read after the frame is taken, so a frame is named for what it shows rather than what came just before it.
  const canvasBox = (await win.locator('main.canvas').count())
    ? await win
        .locator('main.canvas')
        .boundingBox()
        .catch(() => null)
    : null;
  const png = canvasBox
    ? await win.screenshot({ clip: { x: Math.round(canvasBox.x), y: Math.round(canvasBox.y), width: 420, height: 60 } })
    : null;
  const shownNow = await progress.evaluate((el) => getComputedStyle(el).opacity !== '0').catch(() => false);
  const phase = shownNow ? ((await progress.getAttribute('data-phase', { timeout: 50 }).catch(() => null)) ?? 'none') : 'none';
  const ms = Date.now() - t0;
  if (phase !== last) {
    timeline.push({ ms, phase, label: phase === 'none' ? '' : await progress.innerText().catch(() => '') });
    last = phase;
  }
  if (png) {
    const p = join(OUT, 'realtime', `t${String(ms).padStart(5, '0')}-${phase}.png`);
    await sharp(png).resize({ width: 840 }).toFile(p);
    frames.push(p);
  }
  if (await win.locator('main.canvas[data-frame="ready"]').count()) {
    if (timeline.at(-1)?.phase === 'none' || ms > 1500 + (timeline.find((t) => t.phase === 'none' && t.ms > 0)?.ms ?? 0)) break;
  }
}
await setTheme('light');
writeFileSync(join(OUT, 'realtime-timeline.json'), JSON.stringify(timeline, null, 2));
console.log('timeline', JSON.stringify(timeline));

console.log(`startup progress: ${written.length} captures, ${frames.length} real-time frames`);
must(!errors.length, `the app reported errors: ${errors.join('; ')}`);
await app.close();
rmSync(WORK, { recursive: true, force: true });
console.log('files', readdirSync(OUT).length);

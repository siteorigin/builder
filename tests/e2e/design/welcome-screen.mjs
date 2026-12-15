// Design capture for the whole Welcome screen and where each of its ways in leads: first run and with recent projects,
// the design finder empty and with an answer, the Themes view, Join live session and New project, in both appearances,
// at a laptop's size, the window's smallest and a wide monitor. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/welcome-screen.mjs
//
// Offline: the catalogue is the signed gallery fixture (tests/e2e/fixtures/gallery-catalogue.ts) and the finder's model a
// local OpenAI-compatible server in this process, scripted reply by reply. The recent projects come from the main
// process's own `projects:recents` handler. Writes `{state}--{theme}.png`; each capture checks its state on screen after
// its pictures are drawn and throws rather than writing a wrong image.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, scratch } from '../harness.mjs';
import { MockOpenAIServer, textReply, toolCallReply } from '../../unit/mock-openai-server.ts';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('welcome screen capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'welcome-screen');
mkdirSync(OUT, { recursive: true });
const { WORK, cleanup } = scratch('design-welcome-screen');
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const LAPTOP = { width: 1440, height: 900 };
const WIDE = { width: 2560, height: 1440 };
const SMALLEST = { width: 1100, height: 700 }; // The window's minimum size.
const written = [];

const made = spawnSync(
  process.execPath,
  [
    join('node_modules', 'tsx', 'dist', 'cli.mjs'),
    '--tsconfig',
    'tsconfig.node.json',
    'tests/e2e/fixtures/gallery-catalogue.ts',
    join(WORK, 'catalogue')
  ],
  { encoding: 'utf8', timeout: 120000 }
);
assert.equal(made.status, 0, `the catalogue is written: ${made.error?.message ?? made.stderr}`);

const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
const home = '/Users/sam/Websites';
const RECENTS = [
  { name: 'Harbour Lane Studio', dir: `${home}/harbour-lane-studio`, openedAt: ago(50), description: 'A florist in Lyttelton.' },
  { name: 'Tide & Timber', dir: `${home}/tide-and-timber`, openedAt: ago(60 * 26) },
  { name: 'Marlow Dental', dir: `${home}/marlow-dental`, openedAt: ago(60 * 24 * 9) },
  { name: 'Northside Physio', dir: `${home}/clients/northside-physio`, openedAt: ago(60 * 24 * 21) }
];

const server = await new MockOpenAIServer().start();
const { app, win, errors } = await launch(join(WORK, 'app'), { SITEORIGIN_CATALOGUE_FIXTURE: join(WORK, 'catalogue') });
const cdp = await win.context().newCDPSession(win);
const pause = (ms) => win.waitForTimeout(ms);

await app.evaluate(({ ipcMain }) => {
  const c = (globalThis.__capture = { recents: [] });
  const swap = (channel, fn) => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, fn);
  };
  swap('projects:recents', () => c.recents);
  swap('projects:recentPicture', () => null);
});
await win.evaluate(
  (baseURL) =>
    window.builder.app.setSettings({
      appearance: 'system',
      ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL, allowRemote: false, toolMode: 'native' } }
    }),
  server.baseURL
);

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await pause(250);
}

/** Every picture in sight drawn. */
async function settle() {
  const deadline = Date.now() + 20000;
  for (;;) {
    const pending = await win.evaluate(() => {
      const inView = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
      };
      const imgs = [...document.querySelectorAll('img')].filter(inView).filter((i) => !i.complete || i.naturalWidth === 0);
      const spinners = [...document.querySelectorAll('.kit-cover > .spinner')].filter(inView);
      return imgs.length + spinners.length;
    });
    if (!pending) break;
    if (Date.now() > deadline) throw new Error(`${pending} pictures in sight never finished loading`);
    await pause(200);
  }
  await pause(300);
}

/** A fresh renderer over `recents` at `viewport`, so nothing carries over from the capture before. */
async function fresh(recents, viewport = LAPTOP) {
  await app.evaluate((_, list) => Object.assign(globalThis.__capture, { recents: list }), recents);
  await win.setViewportSize(viewport);
  // Each state starts with the finder as a new install has it: shown wherever there is room.
  await win.evaluate(() => localStorage.removeItem('siteorigin.welcome.finderHidden'));
  await win.reload();
  await win.waitForSelector('.welcome-main');
  await win
    .locator(recents.length ? '.recent-card' : '.welcome-hero')
    .first()
    .waitFor({ timeout: 30000 });
  await win.mouse.move(viewport.width - 4, viewport.height - 4);
  await setTheme('light');
}

/** The whole window (or `clip`'s element) in each theme; `check` must be on screen. Wide windows at 1x, the rest at 2x. */
async function shot(state, check, { themes = LIGHT, clip } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    await settle();
    if (
      !(await win
        .locator(check)
        .first()
        .isVisible()
        .catch(() => false))
    )
      throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const view = win.viewportSize();
    const box = clip ? await win.locator(clip).first().boundingBox() : { x: 0, y: 0, ...view };
    const scale = view.width > 2000 ? 0.5 : 1;
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...box, scale } });
    const path = join(OUT, `${state}--${theme}.png`);
    writeFileSync(path, Buffer.from(data, 'base64'));
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

/** A Welcome control by its accessible name, wherever the screen puts it. */
const control = (name) => win.locator('.welcome').getByRole('button', { name }).first();

// ---- First run, and returning with recent projects: the finder beside the pane, as Welcome opens ----
await fresh([]);
await shot('first-run', '.welcome-hero', { themes: BOTH });
await fresh(RECENTS);
await shot('recents', '.recent-card', { themes: BOTH });
await shot('rail', '.welcome-side', { themes: BOTH, clip: '.welcome-side' });

// ---- The design finder: empty (as above), then with an answer ----
const finder = win.locator('.welcome-finder');
const box = finder.getByRole('textbox').first();
await box.waitFor();
server.script(
  toolCallReply('recommend_designs', {
    designs: [
      {
        themeId: 'foundation',
        kitId: 'studio',
        variation: 'night',
        rationale: 'A calm studio site with room for your pots and a page for classes.',
        suggestedSiteName: 'Clay & Kiln'
      }
    ],
    fewer: 'Only Studio is a studio site with a page for classes.'
  }),
  textReply('Studio suits a pottery studio. Its Night style gives the glazes a dark backdrop to stand out on.')
);
await box.fill('A site for my pottery studio, Clay & Kiln, with a page for classes');
await box.press('Enter');
await finder.getByRole('region', { name: 'Recommended designs' }).getByRole('listitem').first().waitFor({ timeout: 60000 });
await win.mouse.move(LAPTOP.width / 2, LAPTOP.height - 4);
await shot('finder-answer', '.welcome-finder .finder-rec-list', { themes: BOTH });

// ---- The finder hidden: its strip at the window's edge, and a first run's own prompt back in the hero ----
await fresh(RECENTS);
await control(/^Hide the AI panel/).click();
await win.locator('.welcome-finder-strip').waitFor();
await win.mouse.move(LAPTOP.width / 2, LAPTOP.height - 4);
await shot('finder-hidden', '.welcome-finder-strip', { themes: BOTH });
await fresh([]);
await control(/^Hide the AI panel/).click();
await win.locator('.hero-finder').waitFor();
await win.mouse.move(LAPTOP.width / 2, LAPTOP.height - 4);
await shot('first-run-hidden', '.hero-finder');

// ---- Themes, the rail's other place: the gallery, a design's preview from it, and one opened from Home ----
await fresh(RECENTS);
await control(/^Browse themes/).click();
await win.locator('.themes-view .design-grid .design-card').first().waitFor({ timeout: 30000 });
await win.mouse.move(LAPTOP.width - 4, LAPTOP.height - 4);
await shot('themes', '.themes-view .design-grid .design-card', { themes: BOTH });
await win.locator('.themes-view .design-grid .design-card').first().click();
await win.locator('.themes-view[data-step="preview"]').waitFor({ timeout: 30000 });
await pause(1500);
await win.mouse.move(LAPTOP.width - 4, LAPTOP.height - 4);
await shot('designs-preview', '.themes-view[data-step="preview"]');
await fresh(RECENTS);
await win.locator('.welcome-design').first().click();
await win.locator('.themes-view[data-step="preview"]').waitFor({ timeout: 30000 });
await pause(1500);
await win.mouse.move(LAPTOP.width - 4, LAPTOP.height - 4);
await shot('preview-from-home', '.themes-view[data-step="preview"]');

// ---- Join live session, from the rail ----
await fresh(RECENTS);
await control(/Join live/).click();
await win.getByRole('dialog').first().waitFor();
await pause(300);
await shot('join-live', '[role="dialog"]');

// ---- New project, from the rail ----
await fresh(RECENTS);
await control(/^New project/).click();
await win.getByRole('dialog', { name: /New project/ }).waitFor();
await pause(300);
await shot('new-project', '[role="dialog"]');

// ---- Sizes: the window's smallest and a wide monitor, as the screen is first seen ----
await fresh(RECENTS, SMALLEST);
await shot('recents-smallest', '.recent-card');
await win.locator('.welcome-finder-strip button').click();
await win.locator('.welcome-finder textarea').waitFor();
await win.mouse.move(SMALLEST.width / 2, SMALLEST.height - 4);
await shot('smallest-finder-over', '.welcome-finder textarea');
await fresh(RECENTS, WIDE);
await shot('recents-wide', '.recent-card');
await fresh([{ ...RECENTS[0], openedAt: ago(60) }], WIDE);
await shot('one-recent-wide', '.recent-card');
await fresh([], WIDE);
await shot('first-run-wide', '.welcome-hero', { themes: ['dark'] });

await app.close();
await server.stop();
cleanup();

const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
const missing = written.filter((p) => !files.includes(p.split('/').pop()));
if (missing.length || errors.length) {
  console.error('missing:', missing, 'renderer errors:', errors);
  process.exit(1);
}
console.log(`welcome screen capture: ${written.length} images in ${OUT}`);

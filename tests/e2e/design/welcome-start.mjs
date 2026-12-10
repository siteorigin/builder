// Design capture for how Welcome starts a site from a design: the first run a person sees with today's one theme and
// with a catalogue of several, at a laptop's size, the window's smallest and a wide monitor, and the designs Welcome
// keeps offering once there are projects: one, a few, and a longer list. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] [DESIGN_MIRROR_CACHE=/abs/cache] \
//     node tests/e2e/design/welcome-start.mjs
//
// The catalogue is the production one, mirrored into a signed fixture (tests/e2e/fixtures/mirror-catalogue.ts, the only
// step that reaches the network), alone and with stand-in themes, so the covers are the ones people see. The recent
// projects come from the main process's own handler. Writes `{state}--{theme}.png` of the whole window; each capture
// checks its state on screen after its pictures are drawn and throws rather than writing a wrong image.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('welcome start capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'welcome-start');
mkdirSync(OUT, { recursive: true });
const { WORK, cleanup } = scratch('design-welcome-start');
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const LAPTOP = { width: 1440, height: 900 };
const WIDE = { width: 2560, height: 1440 };
const SMALLEST = { width: 1100, height: 700 }; // The window's minimum size.
const SHORT_LAPTOP = { width: 1440, height: 820 }; // A laptop's window short of the screen: menu bar and Dock.
const written = [];

/** The production catalogue mirrored into `name`, with stand-in themes when `themes`. */
function mirror(name, themes) {
  const dir = join(WORK, name);
  const args = [
    join('node_modules', 'tsx', 'dist', 'cli.mjs'),
    '--tsconfig',
    'tsconfig.node.json',
    'tests/e2e/fixtures/mirror-catalogue.ts',
    dir
  ];
  if (themes) args.push('--themes');
  if (process.env.DESIGN_MIRROR_CACHE) args.push('--cache', process.env.DESIGN_MIRROR_CACHE);
  const made = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 300000 });
  assert.equal(made.status, 0, `the catalogue is mirrored: ${made.error?.message ?? made.stderr}`);
  return dir;
}
const ONE = mirror('catalogue-one', false);
const MANY = mirror('catalogue-many', true);

const ago = (days) => Date.now() - days * 24 * 60 * 60 * 1000;
const PROJECTS = [
  { name: 'Harbour Lane Studio', dir: '/Users/sam/Sites/harbour-lane-studio', openedAt: ago(0.1) },
  { name: 'Northside Dental', dir: '/Users/sam/Sites/northside-dental', openedAt: ago(3) },
  { name: 'Kōwhai Garden Supplies', dir: '/Users/sam/Sites/kowhai-garden', openedAt: ago(9) },
  { name: 'Marlow & Finch Bakery', dir: '/Users/sam/Sites/marlow-finch', openedAt: ago(16) },
  { name: 'Ridgeback Physio', dir: '/Users/sam/Sites/ridgeback-physio', openedAt: ago(30) },
  { name: 'The Quiet Table', dir: '/Users/sam/Sites/quiet-table', openedAt: ago(45) }
];

/** One launch of the app with `recents` as its recent projects, and its capture helpers. */
async function session(name, env, recents = []) {
  const { app, win, errors } = await launch(join(WORK, name), env);
  const cdp = await win.context().newCDPSession(win);
  const pause = (ms) => win.waitForTimeout(ms);
  await app.evaluate(({ ipcMain }, list) => {
    ipcMain.removeHandler('projects:recents');
    ipcMain.handle('projects:recents', () => list);
    ipcMain.removeHandler('projects:recentPicture');
    ipcMain.handle('projects:recentPicture', () => null);
  }, recents);

  async function setTheme(theme) {
    await win.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await pause(200);
  }
  /** A fresh renderer at `viewport`, so nothing carries over from the capture before. */
  async function fresh(viewport, ready) {
    await win.setViewportSize(viewport);
    await win.reload();
    await win.waitForSelector('.welcome-main');
    if (ready) await win.locator(ready).first().waitFor({ timeout: 30000 });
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
  /** The whole window in each theme; `check` must be on screen. */
  async function shot(state, check, themes = LIGHT) {
    for (const theme of themes) {
      await setTheme(theme);
      const { width, height } = win.viewportSize();
      await win.mouse.move(width - 4, height - 4);
      await settle();
      if (
        !(await win
          .locator(check)
          .first()
          .isVisible()
          .catch(() => false))
      )
        throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
      const path = join(OUT, `${state}--${theme}.png`);
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, ...win.viewportSize(), scale: 1 } });
      writeFileSync(path, Buffer.from(data, 'base64'));
      written.push(path);
      console.log('wrote', path);
    }
    await setTheme('light');
  }
  return { app, win, errors, fresh, shot };
}

const FIRST_DESIGN = '.welcome-main .welcome-design .kit-cover img';

// ---- First run, today: one theme in the catalogue ----
{
  const s = await session('first-one', { SITEORIGIN_CATALOGUE_FIXTURE: ONE });
  await s.fresh(LAPTOP, FIRST_DESIGN);
  await s.shot('first-laptop', FIRST_DESIGN, BOTH);
  await s.fresh(SMALLEST, FIRST_DESIGN);
  await s.shot('first-smallest', FIRST_DESIGN);
  await s.fresh(WIDE, FIRST_DESIGN);
  await s.shot('first-wide', FIRST_DESIGN);
  // Where its ways in lead: every design, and a blank site's preview.
  await s.fresh(LAPTOP, FIRST_DESIGN);
  await s.win
    .locator('.welcome-main')
    .getByRole('button', { name: /^(See all|Browse)/ })
    .first()
    .click();
  await s.win.waitForFunction(() => document.querySelector('.themes-view')?.getAttribute('data-step') === 'gallery');
  await s.shot('see-all', '.themes-view .design-grid .design-card');
  await s.fresh(LAPTOP, FIRST_DESIGN);
  await s.win.locator('.welcome-main').getByRole('button', { name: 'Start from a blank site' }).click();
  await s.win.waitForFunction(() => document.querySelector('.themes-view')?.getAttribute('data-step') === 'preview');
  await s.win.waitForTimeout(800);
  await s.shot('blank-site', '.themes-view[data-step="preview"]');
  if (s.errors.length) throw new Error(`the page threw: ${s.errors.join('\n')}`);
  await s.app.close();
}

// ---- First run, tomorrow: several themes ----
{
  const s = await session('first-many', { SITEORIGIN_CATALOGUE_FIXTURE: MANY });
  await s.fresh(LAPTOP, FIRST_DESIGN);
  await s.shot('first-many-laptop', FIRST_DESIGN, BOTH);
  await s.fresh(WIDE, FIRST_DESIGN);
  await s.shot('first-many-wide', FIRST_DESIGN);
  await s.fresh(SHORT_LAPTOP, FIRST_DESIGN);
  await s.shot('first-many-short', FIRST_DESIGN);
  if (s.errors.length) throw new Error(`the page threw: ${s.errors.join('\n')}`);
  await s.app.close();
}

// ---- First run with a model ready: the hero also offers to describe the site (#5339). The key is a stand-in:
// nothing is sent, so no provider is called. ----
{
  const s = await session('first-ai', { SITEORIGIN_CATALOGUE_FIXTURE: MANY, OPENAI_API_KEY: 'sk-design-capture' });
  await s.fresh(LAPTOP, FIRST_DESIGN);
  await s.win.locator('.hero-finder').waitFor({ timeout: 15000 });
  await s.shot('first-ai-laptop', '.hero-finder', BOTH);
  await s.fresh(SHORT_LAPTOP, FIRST_DESIGN);
  await s.win.locator('.hero-finder').waitFor({ timeout: 15000 });
  await s.shot('first-ai-short', '.hero-finder');
  if (s.errors.length) throw new Error(`the page threw: ${s.errors.join('\n')}`);
  await s.app.close();
}

// ---- With projects: one, a few, and a longer list ----
for (const [state, count, env] of [
  ['recent-one', 1, ONE],
  ['recent-few', 3, MANY],
  ['recent-many', 6, MANY]
]) {
  const s = await session(state, { SITEORIGIN_CATALOGUE_FIXTURE: env }, PROJECTS.slice(0, count));
  await s.fresh(LAPTOP, '.recent-card');
  // The designs, wherever Welcome offers them, have their pictures by the time of the capture.
  await s.win.waitForTimeout(1500);
  await s.shot(state, '.recent-card');
  if (s.errors.length) throw new Error(`the page threw: ${s.errors.join('\n')}`);
  await s.app.close();
}

const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
for (const p of written) if (!files.includes(p.slice(OUT.length + 1))) throw new Error(`missing ${p}`);
console.log(`welcome start capture: ${written.length} images in ${OUT}`);
cleanup();

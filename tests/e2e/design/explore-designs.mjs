// Design capture for exploring designs with the real catalogue's pictures: Welcome's first run and its row of designs
// under a short list of projects, the Themes view's gallery with today's one theme and with several, a design on its
// stage on each device and in another of its styles, its details, and the window's smallest and widest sizes, in light
// and dark. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] [DESIGN_MIRROR_CACHE=/abs/cache] \
//     node tests/e2e/design/explore-designs.mjs
//
// The catalogue is the production one, mirrored into a signed fixture (tests/e2e/fixtures/mirror-catalogue.ts, the
// only step that reaches the network), alone and with stand-in themes derived from its first theme's styles, so the
// covers are the ones people see. Drives the real (built) app and writes `{state}--{theme}.png` of the whole window.
// Each capture checks its state on screen after it settles, waits for the pictures in sight to be drawn, and throws
// rather than writing a wrong image.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('explore designs capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'explore-designs');
mkdirSync(OUT, { recursive: true });
const { WORK, cleanup } = scratch('design-explore-designs');
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const LAPTOP = { width: 1440, height: 900 };
const WIDE = { width: 2560, height: 1440 };
const SMALLEST = { width: 1100, height: 700 }; // The window's minimum size.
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
/** A short list of projects, so Welcome has room for its row of designs. */
const RECENTS = [
  { name: 'Harbour Lane Studio', dir: '/Users/sam/Sites/harbour-lane-studio', openedAt: ago(0.1) },
  { name: 'Northside Dental', dir: '/Users/sam/Sites/northside-dental', openedAt: ago(3) }
];

/** One launch of the app, with its own capture helpers. */
async function session(name, env, { recents = [] } = {}) {
  const { app, win, errors } = await launch(join(WORK, name), env);
  const cdp = await win.context().newCDPSession(win);
  const pause = (ms) => win.waitForTimeout(ms);
  const themes = win.locator('.themes-view');

  // Welcome's list of projects comes from the script, through the main process's own handler.
  await app.evaluate(({ ipcMain }, list) => {
    ipcMain.removeHandler('projects:recents');
    ipcMain.handle('projects:recents', () => list);
    ipcMain.removeHandler('projects:recentPicture');
    ipcMain.handle('projects:recentPicture', () => null);
  }, recents);
  await win.setViewportSize(LAPTOP);
  await win.reload();
  await win.waitForSelector('.welcome-main');

  async function setTheme(theme) {
    await win.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await pause(200);
  }

  /** Every picture in sight drawn, and no cover still loading in sight. */
  async function settle() {
    const deadline = Date.now() + 20000;
    for (;;) {
      const pending = await win.evaluate(() => {
        const inView = (el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
        };
        const imgs = [...document.querySelectorAll('img')].filter(inView).filter((i) => !i.complete || i.naturalWidth === 0);
        const spinners = [...document.querySelectorAll('.kit-cover > .spinner, .kit-stage .spinner')].filter(inView);
        return imgs.length + spinners.length;
      });
      if (!pending) break;
      if (Date.now() > deadline) throw new Error(`${pending} pictures in sight never finished loading`);
      await pause(200);
    }
    await pause(300);
  }

  /** Capture the window in each theme; `check` must be on screen. */
  async function shot(state, check, { themes: schemes = LIGHT, park = true } = {}) {
    for (const theme of schemes) {
      await setTheme(theme);
      if (park) {
        const { width, height } = win.viewportSize();
        await win.mouse.move(width - 4, height - 4);
      }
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

  async function openThemes() {
    await win.locator('.welcome-side').getByRole('button', { name: 'Browse themes', exact: true }).click();
    await themes.waitFor();
    await win.waitForFunction(() => document.querySelector('.themes-view')?.getAttribute('data-step') === 'gallery');
  }
  async function closeThemes() {
    for (let i = 0; i < 4 && (await themes.count()); i++) {
      await win.keyboard.press('Escape');
      await pause(200);
    }
    await themes.waitFor({ state: 'detached' });
  }
  /** Open the preview of the first card the filter finds. */
  async function openCard(filter = {}) {
    const card = themes.locator('.design-card').filter(filter).first();
    await card.scrollIntoViewIfNeeded();
    const name = (await card.locator('.design-name strong').innerText()).trim();
    await card.click();
    await themes.getByRole('heading', { name, level: 3 }).waitFor();
    return name;
  }
  async function back() {
    await win.keyboard.press('Escape');
    await win.waitForFunction(() => document.querySelector('.themes-view')?.getAttribute('data-step') === 'gallery');
  }
  async function device(name) {
    await themes.getByRole('radiogroup', { name: 'Preview device' }).getByRole('radio', { name }).click();
    await pause(400);
  }
  await setTheme('light');
  return { app, win, errors, pause, themes, shot, settle, setTheme, openThemes, closeThemes, openCard, back, device };
}

// ---- Today: Foundation installed, and the catalogue listing it alone ----
{
  const s = await session('one', { SITEORIGIN_CATALOGUE_FIXTURE: ONE });
  const { win, themes, shot, pause } = s;

  // Welcome's first run leads with the designs.
  await win.locator('.welcome-hero .welcome-design').nth(2).waitFor({ timeout: 30000 });
  await shot('welcome-first', '.welcome-hero .welcome-design .kit-cover img', { themes: BOTH });

  // The gallery: today's three designs, laid out as a showcase.
  await s.openThemes();
  await themes.locator('.design-grid .design-card').nth(2).waitFor({ timeout: 30000 });
  await shot('gallery-one', '.themes-view .design-grid .design-card', { themes: BOTH });

  // A design on its stage, on a desktop, a phone and both.
  await s.openCard({ hasText: 'Business' });
  await shot('preview-desktop', '.themes-view[data-step="preview"] .kit-stage', { themes: BOTH });
  await s.device('Phone');
  await shot('preview-phone', '.themes-view .kit-stage-layer[data-device="phone"]');
  await s.device('Side by side');
  await shot('preview-both', '.themes-view .kit-stage-layer[data-device="both"]');
  await s.device('Desktop');

  // Another of its styles, and the rest of the panel beside the stage.
  const style = themes.locator('[role="radiogroup"] [role="radio"]').nth(4);
  if (await style.count()) {
    await style.click();
    await pause(400);
    await shot('preview-style', '.themes-view [role="radio"][aria-checked="true"]');
  }
  // The panel beside the stage, scrolled to its end: what the design includes and the theme's other designs.
  await themes.locator('.np-aside').evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await pause(300);
  await shot('preview-details', '.themes-view .np-aside .np-more-section');
  await s.back();

  // A writing-led design, whose Home has the least in its first screen.
  await s.openCard({ hasText: 'Journal' });
  await shot('preview-journal', '.themes-view[data-step="preview"] .kit-stage');
  await s.back();

  // The window's smallest size and a wide monitor.
  await win.setViewportSize(SMALLEST);
  await pause(300);
  await shot('gallery-one-narrow', '.themes-view .design-grid');
  await s.openCard({ hasText: 'Studio' });
  await shot('preview-narrow', '.themes-view[data-step="preview"] .kit-stage');
  await s.back();
  await win.setViewportSize(WIDE);
  await pause(300);
  await shot('gallery-one-wide', '.themes-view .design-grid');
  await s.openCard({ hasText: 'Studio' });
  await shot('preview-wide', '.themes-view[data-step="preview"] .kit-stage');
  await s.back();
  await win.setViewportSize(LAPTOP);
  await s.closeThemes();

  if (s.errors.length) throw new Error(`the page threw: ${s.errors.join('\n')}`);
  await s.app.close();
}

// ---- Today, with a short list of projects: Welcome's row of designs under them ----
{
  const s = await session('recent', { SITEORIGIN_CATALOGUE_FIXTURE: ONE }, { recents: RECENTS });
  const { win, shot } = s;
  await win.locator('.recent-designs .welcome-design').nth(2).waitFor({ timeout: 30000 });
  await shot('welcome-recent', '.recent-designs .welcome-design .kit-cover img', { themes: BOTH });
  if (s.errors.length) throw new Error(`the page threw: ${s.errors.join('\n')}`);
  await s.app.close();
}

// ---- Tomorrow: several themes in the catalogue ----
{
  const s = await session('many', { SITEORIGIN_CATALOGUE_FIXTURE: MANY });
  const { win, themes, shot, pause } = s;
  await win.locator('.welcome-hero .welcome-design').nth(5).waitFor({ timeout: 30000 });
  await shot('welcome-first-many', '.welcome-hero .welcome-design .kit-cover img');

  await s.openThemes();
  await themes.locator('.design-grid .design-card').nth(8).waitFor({ timeout: 30000 });
  await shot('gallery-many', '.themes-view .design-grid .design-card', { themes: BOTH });

  const search = themes.getByRole('searchbox', { name: 'Search theme designs' });
  await search.fill('cafe');
  await pause(300);
  await shot('gallery-many-search', '.themes-view .design-grid .design-card');
  await search.fill('zzzz');
  await pause(300);
  await shot('gallery-many-no-match', '.themes-view .np-empty');
  await search.fill('');
  await pause(300);

  // A design whose theme the catalogue offers, still to download.
  await s.openCard({ hasNot: win.locator('.badge', { hasText: 'Installed' }) });
  await shot('preview-catalogue', '.themes-view[data-step="preview"] .kit-stage');
  await s.back();

  // A style the design has no pictures in: shown by its colours and fonts.
  await s.openCard({ hasText: 'Agency' });
  await themes.locator('[role="radiogroup"] [role="radio"]').last().click();
  await pause(400);
  await shot('preview-specimen', '.themes-view .np-stage-specimen');
  await s.back();

  await win.setViewportSize(SMALLEST);
  await pause(300);
  await themes.locator('.themes-body').evaluate((el) => (el.scrollTop = 0));
  await shot('gallery-many-narrow', '.themes-view .design-grid');
  await win.setViewportSize(LAPTOP);
  await s.closeThemes();

  if (s.errors.length) throw new Error(`the page threw: ${s.errors.join('\n')}`);
  await s.app.close();
}

const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
for (const p of written) if (!files.includes(p.slice(OUT.length + 1))) throw new Error(`missing ${p}`);
console.log(`explore designs capture: ${written.length} images in ${OUT}`);
cleanup();

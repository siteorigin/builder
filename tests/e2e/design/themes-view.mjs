// Design capture for theme discovery (#5152): Welcome's showcase, the Themes view's gallery with the installed theme
// alone and with the large signed catalogue (tests/e2e/fixtures/gallery-catalogue.ts), a design on its stage, its
// details, and the hand-off into New project's name step; in light and dark, at the window's smallest size, a laptop
// and a wide monitor, with keyboard focus, and offline, with no catalogue and with no theme. Opt-in only, never part
// of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/themes-view.mjs
//
// Drives the real (built) app and writes `{state}--{theme}.png` of the whole window. The catalogue comes through the
// app's own fixture seam (SITEORIGIN_CATALOGUE_FIXTURE), offline is the same launch with the fixture gone (the saved
// copy answers), and no theme is SITEORIGIN_SKIP_BUNDLED_PACKS. Each capture checks its state on screen after it
// settles, waits for the covers in sight to be drawn, and throws rather than writing a wrong image.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('themes view capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'themes-view');
mkdirSync(OUT, { recursive: true });
const { WORK, cleanup } = scratch('design-themes-view');
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const LAPTOP = { width: 1440, height: 900 };
const WIDE = { width: 2560, height: 1440 };
const SMALLEST = { width: 1100, height: 700 }; // The window's minimum size.
const written = [];

const fixture = join(WORK, 'catalogue');
const made = spawnSync(
  process.execPath,
  [join('node_modules', 'tsx', 'dist', 'cli.mjs'), '--tsconfig', 'tsconfig.node.json', 'tests/e2e/fixtures/gallery-catalogue.ts', fixture],
  { encoding: 'utf8', timeout: 120000 }
);
assert.equal(made.status, 0, `the catalogue is written: ${made.error?.message ?? made.stderr}`);

/** One launch of the app, with its own capture helpers. */
async function session(name, env) {
  const { app, win, errors } = await launch(join(WORK, name), env);
  const cdp = await win.context().newCDPSession(win);
  const pause = (ms) => win.waitForTimeout(ms);
  const themes = win.locator('.themes-view');

  async function setTheme(theme) {
    await win.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await pause(200);
  }

  /** Every picture in sight drawn, and no cover still loading in sight. */
  async function settle() {
    const deadline = Date.now() + 15000;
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
    await pause(250);
  }

  /** Capture the window in each theme; `check` must be on screen. */
  async function shot(state, check, { themes: schemes = BOTH, park = true } = {}) {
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
  async function openCard(filter) {
    const card = themes.locator('.design-grid .design-card').filter(filter).first();
    await card.scrollIntoViewIfNeeded();
    const name = await card.locator('strong').innerText();
    await card.click();
    await themes.getByRole('heading', { name, level: 3 }).waitFor();
    return name;
  }
  async function back() {
    await themes.getByRole('button', { name: 'Back to themes' }).click();
    await win.waitForFunction(() => document.querySelector('.themes-view')?.getAttribute('data-step') === 'gallery');
  }
  await setTheme('light');
  return { app, win, errors, pause, themes, shot, settle, setTheme, openThemes, closeThemes, openCard, back };
}

// ---- Many themes: the installed Foundation and the large signed catalogue ----
{
  const s = await session('many', { SITEORIGIN_CATALOGUE_FIXTURE: fixture });
  const { win, themes, shot, pause } = s;

  // Welcome's first run leads with the catalogue's featured designs.
  await win.locator('.welcome-hero .welcome-design').nth(5).waitFor({ timeout: 30000 });
  await shot('welcome-showcase', '.welcome-hero .welcome-design');

  // The gallery, top: the head, the kinds of site, the first rows.
  await s.openThemes();
  await themes.locator('.design-grid .design-card').nth(29).waitFor({ timeout: 30000 });
  await shot('gallery-many', '.themes-view .design-grid .design-card');

  // Keyboard: Tab from the search to the first design, so its ring is drawn.
  await themes.getByRole('searchbox', { name: 'Search theme designs' }).focus();
  for (let i = 0; i < 30; i++) {
    if (await win.evaluate(() => document.activeElement?.classList.contains('design-card'))) break;
    await win.keyboard.press('Tab');
  }
  await pause(150);
  await shot('gallery-focus', '.themes-view .design-card:focus-visible', { themes: LIGHT });

  // Hovered card.
  await themes.locator('.design-grid .design-card').nth(1).hover();
  await pause(200);
  await shot('gallery-hover', '.themes-view .design-card:hover', { themes: LIGHT, park: false });

  // The foot of the gallery: the last designs, and the themes with no site kit when the catalogue has any.
  await themes.locator('.themes-body').evaluate((el) => (el.scrollTop = el.scrollHeight));
  await pause(300);
  await shot('gallery-foot', '.themes-view .design-grid > li:last-child .design-card', { themes: BOTH });
  await themes.locator('.themes-body').evaluate((el) => (el.scrollTop = 0));

  // Narrowed to a kind of site: by its toggle, or by the select that stands in for the toggles when they don't fit
  // beside the search.
  if (await themes.locator('.np-types-row[data-overflow]').count()) {
    const kind = themes.locator('.np-kind-field select');
    await kind.selectOption({ index: 2 });
    await pause(300);
    await shot('gallery-filtered', '.themes-view .np-kind-field', { themes: LIGHT });
    await kind.selectOption({ index: 0 });
  } else {
    await themes.locator('.np-types .np-type').nth(2).click();
    await pause(300);
    await shot('gallery-filtered', '.themes-view .np-type[aria-pressed="true"]', { themes: LIGHT });
    await themes.locator('.np-types .np-type').first().click();
  }

  // A search that finds nothing.
  await themes.getByRole('searchbox', { name: 'Search theme designs' }).fill('zzzz');
  await pause(300);
  await shot('gallery-no-match', '.themes-view .np-empty', { themes: LIGHT });
  await themes.getByRole('searchbox', { name: 'Search theme designs' }).fill('');

  // A design from the catalogue on its stage, on a desktop.
  await s.openCard({ hasNot: win.locator('.badge', { hasText: 'Installed' }) });
  await shot('preview-catalogue', '.themes-view[data-step="preview"] .np-stage');

  // Side by side.
  await win.getByRole('radiogroup', { name: 'Preview device' }).getByRole('radio', { name: 'Side by side' }).click();
  await pause(400);
  await shot('preview-both', '.themes-view .kit-stage-layer[data-device="both"]', { themes: LIGHT });
  await win.getByRole('radiogroup', { name: 'Preview device' }).getByRole('radio', { name: 'Desktop' }).click();

  // Its details unfolded.
  await themes.getByRole('button', { name: 'Design details' }).click();
  await pause(300);
  await shot('preview-details', '.themes-view .np-details[data-open] .np-details-body', { themes: BOTH });
  await themes.getByRole('button', { name: 'Design details' }).click();

  // The hand-off: New project on naming the site, over the view.
  await themes.getByRole('button', { name: /^Start with / }).click();
  await win.locator('.new-project-form[data-step="name"]').waitFor();
  await pause(300);
  await shot('handoff-name', '.new-project-form[data-step="name"] #new-project-name');
  await win.getByRole('button', { name: 'Back', exact: true }).click();
  await win.locator('.new-project-form').waitFor({ state: 'detached' });
  await s.back();

  // The installed theme's design on its stage.
  await s.openCard({ has: win.locator('.badge', { hasText: 'Installed' }) });
  await shot('preview-installed', '.themes-view[data-step="preview"] .np-stage', { themes: LIGHT });
  await s.back();

  // The window's smallest size: the gallery and a preview.
  await win.setViewportSize(SMALLEST);
  await pause(300);
  await themes.locator('.themes-body').evaluate((el) => (el.scrollTop = 0));
  await shot('gallery-narrow', '.themes-view .design-grid', { themes: LIGHT });
  await s.openCard({ hasNot: win.locator('.badge', { hasText: 'Installed' }) });
  await shot('preview-narrow', '.themes-view[data-step="preview"] .np-stage', { themes: LIGHT });
  await s.back();

  // A wide monitor.
  await win.setViewportSize(WIDE);
  await pause(300);
  await themes.locator('.themes-body').evaluate((el) => (el.scrollTop = 0));
  await shot('gallery-wide', '.themes-view .design-grid', { themes: LIGHT });
  await win.setViewportSize(LAPTOP);
  await s.closeThemes();

  if (s.errors.length) throw new Error(`the page threw: ${s.errors.join('\n')}`);
  await s.app.close();
}

// ---- Offline: the same computer, the catalogue out of reach (a fixture launch reads it once and keeps no copy) ----
{
  const s = await session('many', { SITEORIGIN_CATALOGUE_FIXTURE: join(WORK, 'gone') });
  const { win, themes, shot } = s;
  await win.locator('.welcome-hero').waitFor();
  await s.openThemes();
  await themes.locator('.np-offline').waitFor({ timeout: 30000 });
  await shot('gallery-offline', '.themes-view .np-offline', { themes: LIGHT });
  await s.closeThemes();
  await s.app.close();
}

// ---- One theme: the installed Foundation alone, no catalogue ----
{
  const s = await session('one', {});
  const { win, themes, shot } = s;
  await win.locator('.welcome-hero').waitFor();
  await s.openThemes();
  await themes.locator('.design-grid .design-card').first().waitFor({ timeout: 30000 });
  await shot('gallery-one', '.themes-view .design-grid[data-layout="showcase"] .design-card');
  await s.closeThemes();
  await s.app.close();
}

// ---- No theme installed, the catalogue fresh: a design's theme downloads as its site is made ----
{
  const s = await session('none', { SITEORIGIN_CATALOGUE_FIXTURE: fixture, SITEORIGIN_SKIP_BUNDLED_PACKS: '1' });
  const { win, themes, shot } = s;
  await win.locator('.welcome-hero').waitFor();
  await s.openThemes();
  await themes.locator('[data-notice="none-installed"]').waitFor({ timeout: 30000 });
  await shot('gallery-none-installed', '.themes-view [data-notice="none-installed"]', { themes: LIGHT });
  await s.closeThemes();
  await s.app.close();
}

// ---- No theme and no catalogue: nothing to show ----
{
  const s = await session('nothing', { SITEORIGIN_SKIP_BUNDLED_PACKS: '1' });
  const { win, themes, shot } = s;
  await win.locator('.welcome-hero').waitFor();
  await s.openThemes();
  await themes.locator('.np-offline').waitFor({ timeout: 30000 });
  await shot('gallery-no-theme', '.themes-view .np-offline', { themes: LIGHT });
  await s.closeThemes();
  await s.app.close();
}

const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
for (const p of written) if (!files.includes(p.slice(OUT.length + 1))) throw new Error(`missing ${p}`);
console.log(`themes view capture: ${written.length} images in ${OUT}`);
cleanup();

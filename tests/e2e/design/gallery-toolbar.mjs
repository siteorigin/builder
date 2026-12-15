// Design capture for the theme gallery's toolbar (#6388) in both of its hosts: the Themes view on Welcome, beside the
// AI finder, and New project's first step. Its rows (the search, the kind of site, the theme and On this computer; the
// count and the order), the ways to start that are no design, and Manage themes, as a development run offers them (with
// the Component showcase) and as a packaged build does (without), at a laptop's window and the window's smallest size,
// in light, dark and forced colors, at rest, narrowed by the longest kind and theme, with On this computer on, narrowed
// to nothing, with the Manage themes menu open from the keyboard, and scrolled so the tools are stuck over the designs.
// Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/gallery-toolbar.mjs
//
// Offline: the catalogue is the signed gallery fixture (tests/e2e/fixtures/gallery-catalogue.ts) beside the installed
// Foundation, and the finder's model a local OpenAI-compatible server in this process, so the finder shows as it does
// for someone with AI set up. Writes `{state}--{theme}.png` of the whole window; each capture checks its state on
// screen after its pictures are drawn and throws rather than writing a wrong image.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, scratch } from '../harness.mjs';
import { MockOpenAIServer } from '../../unit/mock-openai-server.ts';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('gallery toolbar capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'gallery-toolbar');
mkdirSync(OUT, { recursive: true });
const { WORK, cleanup } = scratch('design-gallery-toolbar');
const LAPTOP = { width: 1440, height: 900 };
const SMALLEST = { width: 1100, height: 700 }; // The window's minimum size.
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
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

const server = await new MockOpenAIServer().start();
const { app, win, errors } = await launch(join(WORK, 'app'), { SITEORIGIN_CATALOGUE_FIXTURE: join(WORK, 'catalogue') });
const cdp = await win.context().newCDPSession(win);
const pause = (ms) => win.waitForTimeout(ms);

// The renderer's seams: no recent projects, and a development run or a packaged one as each capture asks.
await app.evaluate(({ ipcMain, app: electronApp }) => {
  const c = (globalThis.__capture = { dev: true });
  const swap = (channel, fn) => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, fn);
  };
  swap('projects:recents', () => []);
  swap('projects:recentPicture', () => null);
  swap('app:info', () => ({ version: electronApp.getVersion(), platform: process.platform, dev: c.dev }));
});
await win.evaluate(
  (baseURL) =>
    window.builder.app.setSettings({
      appearance: 'system',
      ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL, allowRemote: false, toolMode: 'native' } }
    }),
  server.baseURL
);

async function setScheme(scheme) {
  await win.emulateMedia({
    colorScheme: scheme === 'forced' ? 'light' : scheme,
    forcedColors: scheme === 'forced' ? 'active' : 'none',
    reducedMotion: 'reduce'
  });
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

/** The whole window in each scheme; `check` must be on screen. */
async function shot(state, check, { schemes = LIGHT, park = true } = {}) {
  for (const scheme of schemes) {
    await setScheme(scheme);
    const view = win.viewportSize();
    if (park) await win.mouse.move(view.width - 4, view.height - 4);
    await settle();
    if (
      !(await win
        .locator(check)
        .first()
        .isVisible()
        .catch(() => false))
    )
      throw new Error(`state "${state}" (${scheme}) did not render "${check}"; refusing to write`);
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, ...view, scale: 1 } });
    const path = join(OUT, `${state}--${scheme}.png`);
    writeFileSync(path, Buffer.from(data, 'base64'));
    written.push(path);
    console.log('wrote', path);
  }
  await setScheme('light');
}

/** A fresh renderer at `size`, the finder shown as a new install has it, as a development run or a packaged one. */
async function fresh(size, { dev = true } = {}) {
  await app.evaluate((_, d) => (globalThis.__capture.dev = d), dev);
  await win.setViewportSize(size);
  await win.evaluate(() => localStorage.removeItem('siteorigin.welcome.finderHidden'));
  await win.reload();
  await win.waitForSelector('.welcome-main');
  await setScheme('light');
}

const themes = win.locator('.themes-view');
async function openThemes() {
  await win
    .locator('.welcome')
    .getByRole('button', { name: /^Browse themes/ })
    .first()
    .click();
  await win.waitForFunction(() => document.querySelector('.themes-view')?.getAttribute('data-step') === 'gallery');
  await themes.locator('.design-grid .design-card').nth(5).waitFor({ timeout: 30000 });
  // The finder beside the gallery, as the issue saw it, where the window has room for it (narrower, it folds away).
  if (win.viewportSize().width >= 1200) await win.locator('.welcome-finder').waitFor();
}
async function openNewProject() {
  await win
    .getByRole('button', { name: /^New project/ })
    .first()
    .click();
  const dialog = win.getByRole('dialog', { name: 'New project' });
  await dialog.locator('.design-grid .design-card').nth(5).waitFor({ timeout: 30000 });
  return dialog;
}

/** Choose the longest choice a finder select offers that leaves designs, by its button and then its option. */
async function chooseLongest(scope, facet) {
  await scope.locator(`${facet} .option-select-button`).click();
  await pause(300);
  const names = await win
    .locator('[role="option"]:not([aria-disabled="true"]):visible')
    .evaluateAll((els) =>
      els.map((el) => el.querySelector('.option-select-name, .option-select-label')?.textContent?.trim() ?? el.textContent.trim())
    );
  const pick = names.filter((n) => !/^(Any kind of site|All themes)/.test(n)).sort((a, b) => b.length - a.length)[0];
  assert.ok(pick, `${facet} offers a choice`);
  await win.locator('[role="option"]:not([aria-disabled="true"]):visible').filter({ hasText: pick }).first().click();
  await pause(500);
  return pick;
}
const search = (scope) => scope.getByRole('combobox', { name: 'Search theme designs' });

// ---- The Themes view beside the finder, a development run ----
await fresh(LAPTOP);
await openThemes();
await shot('themes-dev', '.themes-view .np-gallery-tools', { schemes: [...BOTH, 'forced'] });

// Manage themes, opened from the keyboard.
await themes.getByRole('button', { name: 'Manage themes' }).focus();
await win.keyboard.press('Enter');
await pause(300);
await shot('themes-manage-menu', '[role="menu"]', { park: false });
await win.keyboard.press('Escape');
await pause(200);

// On this computer, on.
await themes.getByRole('button', { name: 'On this computer' }).click();
await pause(500);
await shot('themes-local-on', '.themes-view .np-local[aria-pressed="true"]', { schemes: BOTH });
await themes.getByRole('button', { name: 'On this computer' }).click();
await pause(400);

// Narrowed by the longest kind of site and the longest theme name that leave designs together.
const kind = await chooseLongest(themes, '.np-kind-facet');
const theme = await chooseLongest(themes, '.np-theme-facet');
console.log('narrowed by', kind, 'and', theme);
await shot('themes-narrowed', '.themes-view .np-facet[data-active]');

// The same choices with On this computer on: none of those designs installed, the choices kept.
await themes.getByRole('button', { name: 'On this computer' }).click();
await pause(600);
await shot('themes-local-none', '.themes-view .np-empty');
await themes.getByRole('button', { name: 'Include designs not on this computer' }).click();
await pause(500);

// Narrowed to nothing by a search on top of them.
await search(themes).fill('zzzz');
await pause(700);
await shot('themes-no-match', '.themes-view .np-empty');
await themes.getByRole('button', { name: 'Show all designs' }).click();
await pause(500);

// Scrolled: the tools stuck over the designs.
await themes.locator('.themes-body').evaluate((el) => (el.scrollTop = 900));
await pause(500);
await shot('themes-stuck', '.themes-view .np-gallery-tools');

// ---- The Themes view as a packaged build offers it, and at the window's smallest size ----
await fresh(LAPTOP, { dev: false });
await openThemes();
await shot('themes-released', '.themes-view .np-gallery-tools');
await fresh(SMALLEST);
await openThemes();
await shot('themes-smallest', '.themes-view .np-gallery-tools');

// ---- New project's first step, a development run ----
await fresh(LAPTOP);
let dialog = await openNewProject();
await shot('new-dev', '[role="dialog"] .np-gallery-tools', { schemes: [...BOTH, 'forced'] });
await chooseLongest(dialog, '.np-kind-facet');
await chooseLongest(dialog, '.np-theme-facet');
await shot('new-narrowed', '[role="dialog"] .np-facet[data-active]');

// ---- New project as a packaged build offers it, and at the window's smallest size ----
await fresh(LAPTOP, { dev: false });
dialog = await openNewProject();
await shot('new-released', '[role="dialog"] .np-gallery-tools');
await fresh(SMALLEST);
dialog = await openNewProject();
await shot('new-smallest', '[role="dialog"] .np-gallery-tools');

if (errors.length) throw new Error(`the page threw: ${errors.join('\n')}`);
await app.close();
await server.stop?.();

const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
for (const p of written) if (!files.includes(p.slice(OUT.length + 1))) throw new Error(`missing ${p}`);
console.log(`gallery toolbar capture: ${written.length} images in ${OUT}`);
cleanup();

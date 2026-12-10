// Add a collection capture harness: drives the real (built) app to the Content workspace of a project with no
// collections, where the centre offers the starter collections and a custom one, and writes one PNG per state and
// theme: the chooser at rest, under the pointer, with keyboard focus, in a narrow window, the custom collection form,
// and the same chooser in the Content sidebar once a collection exists. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/add-collection.mjs
//
// Each capture is verified after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `{state}--{theme}.png`.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('add collection capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
// Defaults to a folder under the OS temp folder; set DESIGN_CAPTURE_DIR to keep the images elsewhere.
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'add-collection');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-add-collection-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: 1440, height: 900 });
await win.waitForSelector('.welcome');
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));

async function until(check, what, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check().catch(() => false)) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await pause(150);
  }
}

const holder = win.locator('.post-writer-holder');
/**
 * Capture in the given themes; `verify` must hold at the moment of capture. `clip`: 'writer' (the centre), 'window',
 * or 'sidebar' (the rail and the Content sidebar). `pointer`: where the mouse rests, or null to leave it.
 */
async function shot(state, verify, themes = BOTH, { clip = 'writer', pointer = { x: 4, y: 4 } } = {}) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await pause(250);
    if (pointer) await win.mouse.move(pointer.x, pointer.y);
    await pause(250);
    if (!(await verify().catch(() => false))) throw new Error(`state "${state}" (${theme}) did not render; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    if (clip === 'window') await win.screenshot({ path });
    else if (clip === 'sidebar') {
      const box = await win.locator('.side-panel').boundingBox();
      await win.screenshot({ path, clip: { x: 0, y: 0, width: Math.ceil(box.x + box.width + 16), height: 900 } });
    } else await holder.screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
  await pause(120);
}

const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
const chooser = win.locator('.post-writer .content-start');
const starter = (id) => win.locator(`.post-writer [data-starter="${id}"]`);
const chooserShows = async () =>
  (await chooser.isVisible()) && (await starter('posts').isVisible()) && (await starter('testimonials').isVisible());

// ---- A business site with no collections, in the Content workspace ----
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: true }),
  join(WORK, 'sites')
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 90000 });
await pause(1200);
await win.locator('.rail [aria-label="Content"]').click();
await until(chooserShows, 'the collection chooser');
await pause(400);

await shot('start', chooserShows);
await shot('start-window', chooserShows, LIGHT, { clip: 'window' });

// Under the pointer: the second starter, so the hover reads against its neighbours.
const team = await starter('team').boundingBox();
await shot('start-hover', async () => (await chooserShows()) && (await starter('team').evaluate((el) => el.matches(':hover'))), LIGHT, {
  pointer: { x: team.x + team.width / 2, y: team.y + team.height / 2 }
});

// Keyboard focus on the blog: Tab from the field before it, so the focus is drawn as a keyboard user sees it.
await win.mouse.move(4, 4);
const blogFocused = () => starter('posts').evaluate((el) => document.activeElement === el && el.matches(':focus-visible'));
const firstFocusable = win.locator('.post-writer .content-start :is(button, input)').first();
await firstFocusable.focus();
if (!(await blogFocused())) {
  await win.locator('.post-writer .content-start :is(button, input)').nth(1).focus();
  await win.keyboard.press('Shift+Tab');
}
await shot('start-focus', async () => (await chooserShows()) && (await blogFocused()), LIGHT, { pointer: null });
await win.evaluate(() => document.activeElement?.blur());

// A narrow window: the chooser in one column.
await win.setViewportSize({ width: 960, height: 900 });
await pause(600);
await shot('start-narrow', chooserShows, LIGHT);
await win.setViewportSize({ width: 1440, height: 900 });
await pause(600);

// ---- The custom collection form ----
await win.locator('.post-writer .content-start button', { hasText: /Custom collection/ }).click();
const form = win.locator('.post-writer form[aria-label="New collection"]');
await until(() => form.isVisible(), 'the custom collection form');
await form.locator('input').first().fill('Events');
await form.locator('input').nth(1).fill('Event');
await shot('custom', async () => (await form.isVisible()) && (await form.locator('input').first().inputValue()) === 'Events');
await form.locator('input').first().press('Escape');
await until(chooserShows, 'the chooser after Back');

// ---- Content's Add collection, once the blog exists: in the writer's wide pane (#5231) ----
await starter('posts').click();
await until(async () => !!(await snapshot()).state.collections.posts, 'the blog');
await pause(800);
if (await win.locator('.posts-back').count()) await win.locator('.posts-back').click();
await win.locator('.posts-index .posts-head-add').click();
const indexAdd = win.locator('.post-writer .content-start');
await until(() => indexAdd.isVisible(), 'the chooser from Content');
await shot(
  'from-content',
  async () => (await indexAdd.isVisible()) && (await indexAdd.locator('[data-starter="team"]').isVisible()),
  LIGHT,
  { clip: 'window' }
);

if (errors.length) console.log('page errors:', errors.join('\n'));
await app.close();
rmSync(WORK, { recursive: true, force: true });
const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
console.log(`wrote ${written.length} captures; ${files.length} PNGs in ${OUT}`);
if (written.length !== 9) throw new Error(`expected 9 captures, wrote ${written.length}`);

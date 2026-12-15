// Design capture for a theme design's preview on Welcome at a laptop's widths, where the rail, the stage, the design's
// styles and the AI finder all want the same room: the 15-inch MacBook Air's default (1710), the 13-inch's (1470), the
// older 13-inch (1440), 1280 and the narrowest window that still keeps the finder beside the pane (1200), with a wide
// monitor as the reference. Opened from Home, from a finder answer, with the finder hidden, and the gallery itself.
// Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/theme-preview-laptop.mjs
//
// Offline: the catalogue is the signed gallery fixture (tests/e2e/fixtures/gallery-catalogue.ts) and the finder's model a
// local OpenAI-compatible server in this process. Writes `{state}--{theme}.png` of the whole window; each capture checks
// its state on screen after its pictures are drawn and throws rather than writing a wrong image.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, scratch } from '../harness.mjs';
import { MockOpenAIServer, textReply, toolCallReply } from '../../unit/mock-openai-server.ts';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('theme preview laptop capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'theme-preview-laptop');
mkdirSync(OUT, { recursive: true });
const { WORK, cleanup } = scratch('design-theme-preview-laptop');
const SIZES = {
  air15: { width: 1710, height: 1112 },
  air13: { width: 1470, height: 956 },
  mb1440: { width: 1440, height: 900 },
  w1280: { width: 1280, height: 800 },
  w1200: { width: 1200, height: 780 },
  wide: { width: 2560, height: 1440 }
};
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
const RECENTS = [
  { name: 'Harbour Lane Studio', dir: '/Users/sam/Websites/harbour-lane-studio', openedAt: ago(50) },
  { name: 'Tide & Timber', dir: '/Users/sam/Websites/tide-and-timber', openedAt: ago(60 * 26) }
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
      const spinners = [...document.querySelectorAll('.kit-cover > .spinner, .kit-stage .spinner')].filter(inView);
      return imgs.length + spinners.length;
    });
    if (!pending) break;
    if (Date.now() > deadline) throw new Error(`${pending} pictures in sight never finished loading`);
    await pause(200);
  }
  await pause(300);
}

/** A fresh renderer at `size`, the finder shown as a new install has it, so nothing carries over. */
async function fresh(size) {
  await app.evaluate((_, list) => Object.assign(globalThis.__capture, { recents: list }), RECENTS);
  await win.setViewportSize(size);
  await win.evaluate(() => localStorage.removeItem('siteorigin.welcome.finderHidden'));
  await win.reload();
  await win.waitForSelector('.welcome-main');
  await win.locator('.recent-card').first().waitFor({ timeout: 30000 });
  await setTheme('light');
}

/** The whole window in each theme; `check` must be on screen. A wide monitor at half scale. */
async function shot(state, check, themes = ['light']) {
  for (const theme of themes) {
    await setTheme(theme);
    const view = win.viewportSize();
    await win.mouse.move(view.width - 4, view.height - 4);
    await settle();
    if (
      !(await win
        .locator(check)
        .first()
        .isVisible()
        .catch(() => false))
    )
      throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const scale = view.width > 2000 ? 0.5 : 1;
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, ...view, scale } });
    const path = join(OUT, `${state}--${theme}.png`);
    writeFileSync(path, Buffer.from(data, 'base64'));
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

const PREVIEW = '.themes-view[data-step="preview"] .np-stage';
/** Foundation's Business, the installed theme's design with real pictures, opened on its stage from Home when Home
 * shows it, else from the gallery. */
async function previewFromHome() {
  const onHome = win.locator('.welcome-design').filter({ has: win.getByText('Business', { exact: true }) });
  if (await onHome.count()) await onHome.first().click();
  else {
    await win
      .locator('.welcome')
      .getByRole('button', { name: /^Browse themes/ })
      .first()
      .click();
    const themes = win.locator('.themes-view');
    await themes.getByRole('combobox', { name: 'Search theme designs' }).fill('Business');
    const card = themes
      .locator('.design-grid .design-card', { hasText: 'Business' })
      .filter({ has: win.locator('.badge', { hasText: 'Installed' }) });
    await card.first().waitFor({ timeout: 30000 });
    await card.first().click();
  }
  await win.locator('.themes-view[data-step="preview"]').waitFor({ timeout: 30000 });
  await pause(1200);
}

// ---- A design opened from Home, the finder beside it as it opens, at each laptop width ----
for (const [name, size] of Object.entries(SIZES)) {
  await fresh(size);
  await previewFromHome();
  await shot(`preview-${name}`, PREVIEW, name === 'air13' ? ['light', 'dark'] : ['light']);
}

// ---- The 13-inch with the design's details unfolded, where they fold under the stage ----
await fresh(SIZES.air13);
await previewFromHome();
const details = win.locator('.themes-view').getByRole('button', { name: 'Design details' });
if (await details.count()) {
  await details.click();
  await pause(400);
  await shot('preview-details-air13', '.themes-view .np-details[data-open]');
}

// ---- The finder hidden to its strip: the stage takes its room, the styles stay where they were ----
for (const name of ['air13', 'air15']) {
  await fresh(SIZES[name]);
  await win
    .locator('.welcome')
    .getByRole('button', { name: /^Hide the AI panel/ })
    .first()
    .click();
  await win.locator('.welcome-finder-strip').waitFor();
  await previewFromHome();
  await shot(`preview-strip-${name}`, '.welcome-finder-strip');
}

// ---- A catalogue design, its whole page scrolling on the stage, and its theme's details folded open to install it ----
/** Conference, a catalogue design whose theme downloads, from the gallery. */
async function previewCatalogue() {
  await win
    .locator('.welcome')
    .getByRole('button', { name: /^Browse themes/ })
    .first()
    .click();
  const themes = win.locator('.themes-view');
  await themes.getByRole('combobox', { name: 'Search theme designs' }).fill('Conference');
  const card = themes.locator('.design-grid .design-card', { hasText: 'Conference' });
  await card.first().waitFor({ timeout: 30000 });
  await card.first().click();
  await win.locator('.themes-view[data-step="preview"]').waitFor({ timeout: 30000 });
  await pause(1200);
}
await fresh(SIZES.air15);
await previewCatalogue();
await shot('preview-catalogue-air15', '.themes-view .kit-stage-pane[data-mode="scroll"]');
await fresh(SIZES.air13);
await previewCatalogue();
await win.locator('.themes-view').getByRole('button', { name: 'Design details' }).click();
await pause(400);
await shot('details-catalogue-air13', '.themes-view .np-details[data-open] .themes-offer');

// ---- The gallery itself, beside the rail and the finder ----
for (const name of ['air13', 'w1280']) {
  await fresh(SIZES[name]);
  await win
    .locator('.welcome')
    .getByRole('button', { name: /^Browse themes/ })
    .first()
    .click();
  await win.locator('.themes-view .design-grid .design-card').first().waitFor({ timeout: 30000 });
  await shot(`gallery-${name}`, '.themes-view .design-grid .design-card');
}

// ---- A design the finder recommended, previewed beside the conversation ----
for (const name of ['air15', 'air13']) {
  await fresh(SIZES[name]);
  const finder = win.locator('.welcome-finder');
  // Each starts from an empty conversation: the last one's is kept across a reload.
  // The kept conversation comes back a moment after the reload, so wait for whichever the finder shows first.
  const clear = finder.getByRole('button', { name: 'Clear conversation' });
  await finder.locator('.finder-empty, .finder-log').first().waitFor();
  await pause(500);
  if (await clear.isVisible()) {
    await clear.click();
    await finder.locator('.finder-empty').waitFor();
  }
  assert.equal(await finder.locator('.finder-rec-list').count(), 0, 'the finder starts from an empty conversation');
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
  const recs = finder.getByRole('region', { name: 'Recommended designs' });
  await recs.getByRole('listitem').first().waitFor({ timeout: 60000 });
  await recs
    .getByRole('button', { name: /^Preview/ })
    .first()
    .click();
  await win.locator('.themes-view[data-step="preview"]').waitFor({ timeout: 30000 });
  await pause(1200);
  await shot(`finder-preview-${name}`, PREVIEW);
}

await app.close();
await server.stop();
cleanup();

const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
const missing = written.filter((p) => !files.includes(p.split('/').pop()));
if (missing.length || errors.length) {
  console.error('missing:', missing, 'renderer errors:', errors);
  process.exit(1);
}
console.log(`theme preview laptop capture: ${written.length} images in ${OUT}`);

// Design capture for Welcome's first run with the catalogue's designs: the screen a person sees the first time they open
// the app, headed "Make your first website", its designs to start from, the way to every other design under them and the
// way to a blank site. A new install as it opens (AI not set up), with a model ready (the finder beside the pane, then
// hidden with its prompt in the hero), every size from the window's smallest to a wide monitor, the pane scrolled to its
// end, a card under the pointer and the way to more designs focused from the keyboard. Opt-in
// only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/first-website.mjs
//
// With DESIGN_COVERS naming a folder of real covers (16:10 WebP or PNG pictures of real sites, such as a copy of the app's own
// `catalog-images`, 2560x1600 ones), each card's picture is drawn from them in name order once the card has drawn its own:
// the fixture's covers are plain bands, which say nothing of how a card reads with a real site on it.
//
// Offline: the catalogue is the signed gallery fixture (tests/e2e/fixtures/gallery-catalogue.ts, 37 designs) and the
// finder's model a local OpenAI-compatible server in this process. The recent list comes from the main process's own
// `projects:recents` handler, answered empty. Writes `{state}--{theme}.png`; each capture checks its state on screen
// after its pictures are drawn and throws rather than writing a wrong image.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, scratch } from '../harness.mjs';
import { MockOpenAIServer } from '../../unit/mock-openai-server.ts';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('first website capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'first-website');
mkdirSync(OUT, { recursive: true });
const { WORK, cleanup } = scratch('design-first-website');
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const LAPTOP = { width: 1440, height: 900 };
const SMALL_LAPTOP = { width: 1280, height: 800 };
const WIDE = { width: 2560, height: 1440 };
const SMALLEST = { width: 1100, height: 700 }; // The window's minimum size.
const HERO = '.welcome-hero';
const CARD = '.welcome-hero .welcome-design';
const MORE = '.welcome-hero .welcome-designs-more';
// Before the in-place way to more designs, the hero's own Browse all themes was the way to every design.
const TO_MORE = `${MORE}, .welcome-hero .hero-copy > .btn-primary`;
const written = [];
const COVERS = process.env.DESIGN_COVERS
  ? readdirSync(process.env.DESIGN_COVERS)
      .filter((f) => /\.(webp|png)$/i.test(f))
      .sort()
      .map(
        (f) =>
          `data:image/${f.endsWith('png') ? 'png' : 'webp'};base64,${readFileSync(join(process.env.DESIGN_COVERS, f)).toString('base64')}`
      )
  : [];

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

await app.evaluate(({ ipcMain }) => {
  const swap = (channel, fn) => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, fn);
  };
  swap('projects:recents', () => []);
  swap('projects:recentPicture', () => null);
});
const settingsAsInstalled = await win.evaluate(() => window.builder.app.getSettings());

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
      const places = [...document.querySelectorAll('.kit-cover > .spinner, .welcome-design-place')].filter(inView);
      return imgs.length + places.length;
    });
    if (!pending) break;
    if (Date.now() > deadline) throw new Error(`${pending} pictures in sight never finished loading`);
    await pause(200);
  }
  await pause(300);
}

/** A fresh renderer at `viewport`, the finder shown or hidden, so nothing carries over from the capture before. */
async function fresh(viewport = LAPTOP, { finderHidden = false } = {}) {
  await win.setViewportSize(viewport);
  await win.evaluate((hidden) => {
    if (hidden) localStorage.setItem('siteorigin.welcome.finderHidden', '1');
    else localStorage.removeItem('siteorigin.welcome.finderHidden');
  }, finderHidden);
  await win.reload();
  await win.waitForSelector('.welcome-main');
  await win.locator(CARD).first().waitFor({ timeout: 30000 });
  await win.mouse.move(viewport.width - 4, viewport.height - 4);
  await setTheme('light');
}

/** Each card's picture drawn from the real covers, when there are some, in the cards' order. */
async function realCovers() {
  if (!COVERS.length) return;
  await win.evaluate((covers) => {
    document.querySelectorAll('.welcome-design .starter-art img').forEach((img, i) => {
      const src = covers[i % covers.length];
      if (img.getAttribute('src') !== src) {
        img.removeAttribute('srcset');
        img.src = src;
      }
    });
  }, COVERS);
}

/** The window (or `clip`'s element) in each theme; `check` must be on screen. Wide windows at 1x, the rest at 2x. */
async function shot(state, check, { themes = LIGHT, clip } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    await settle();
    await realCovers();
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

/** The pane scrolled to its end, so what sits under the designs is in sight. */
async function toEnd() {
  await win.evaluate(() => {
    const main = document.querySelector('.welcome-main');
    main.scrollTop = main.scrollHeight;
  });
  await pause(200);
}

// ---- A new install, as it opens: AI not set up ----
await fresh(LAPTOP);
await shot('first-run', HERO, { themes: BOTH });
await toEnd();
await shot('first-run-end', HERO, { themes: BOTH });

// ---- Every size ----
await fresh(WIDE);
await shot('wide', HERO, { themes: BOTH });
await fresh(SMALL_LAPTOP);
await shot('small-laptop', HERO);
await fresh(SMALLEST);
await shot('smallest', HERO);
await toEnd();
await shot('smallest-end', HERO);
// Just wide enough for the finder beside the pane: the narrowest the pane gets.
await fresh({ width: 1240, height: 700 });
await shot('finder-narrow', HERO);
// Between a laptop and the narrowest: where a grid of four would wrap its names and one of three would not.
await fresh({ width: 1412, height: 700 });
await shot('finder-between', HERO);

// ---- The pointer on a card, and the way to more designs reached from the keyboard ----
await fresh(LAPTOP);
await win.locator(CARD).first().hover();
await pause(250);
await shot('card-hover', CARD, { clip: '.welcome-hero .welcome-design-grid' });
await fresh(LAPTOP);
const toMore = win.locator(TO_MORE).last();
await toMore.focus();
await win.keyboard.press('Shift+Tab');
await win.keyboard.press('Tab');
await pause(200);
assert.ok(await toMore.evaluate((el) => el.matches(':focus-visible')), 'the way to more designs shows keyboard focus');
await shot('more-focus', TO_MORE, { clip: HERO });

// ---- With a model ready: the finder beside the pane, then hidden with its prompt in the hero ----
await win.evaluate(
  (baseURL) =>
    window.builder.app.setSettings({
      appearance: 'system',
      ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL, allowRemote: false, toolMode: 'native' } }
    }),
  server.baseURL
);
await fresh(LAPTOP);
await shot('ai-finder', '.welcome-finder', { themes: BOTH });
await fresh(LAPTOP, { finderHidden: true });
await shot('ai-hidden', '.hero-finder');
await win.evaluate((s) => window.builder.app.setSettings({ ai: s.ai }), settingsAsInstalled);

await app.close();
await server.stop();
cleanup();

const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
const missing = written.filter((p) => !files.includes(p.split('/').pop()));
if (missing.length || errors.length) {
  console.error('missing:', missing, 'renderer errors:', errors);
  process.exit(1);
}
console.log(`first website capture: ${written.length} images in ${OUT}`);

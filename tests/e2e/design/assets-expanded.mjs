// Design capture harness for Assets widened over the canvas (#4637, #5229): the images with their filter bar, an image's
// details beside them, stepping from one image to the next, List with an image open, a series and a format in force, and
// the details scrolled to their fields; in a 1440×900 window and a 1200×780 one with the Inspector open, light and dark. Opt-in only, never part
// of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/assets-expanded.mjs
//
// The business starter's sample images, plus a numbered series, a vector logo and a few more photos through the app's own
// import seam, so the bar's Series and Format have something to choose. Each capture is verified after it settles; a state
// that did not render throws instead of writing a plausible-looking wrong image. Files are named `wide-{state}--{theme}.png`,
// the whole window. What the keys and clicks did (still widened after a click, what each Escape closed) is written to
// `wide-facts.json` beside them.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createProject, launch, openInspector, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('assets expanded capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'assets-expanded');
mkdirSync(OUT, { recursive: true });
const THEMES = ['light', 'dark'];

const { WORK, cleanup } = scratch('assets-expanded');
// ---- Fixtures: distinct bytes per file (imports dedupe by hash) ----
const STARTER = resolve('tests/fixtures/sample-photos');
const FIX = join(WORK, 'fixtures');
mkdirSync(FIX, { recursive: true });
const photos = ['hero', 'studio', 'kitchen', 'bedroom', 'reading', 'dining', 'person-1', 'person-2', 'person-3'];
const fixtures = [];
for (let i = 1; i <= 6; i++) {
  const dest = join(FIX, `fabric-swatch-${i}.jpg`);
  execFileSync('sips', ['-Z', String(400 + i * 10), join(STARTER, `${photos[i]}.jpg`), '--out', dest], { stdio: 'ignore' });
  fixtures.push(dest);
}
for (const [i, name] of [
  'harbour-lane-living-room-oak-floor-afternoon-light',
  'team-offsite-2026',
  'IMG_4821',
  'kitchen-benchtop-detail'
].entries()) {
  const dest = join(FIX, `${name}.jpg`);
  execFileSync('sips', ['-Z', String(900 + i * 7), join(STARTER, `${photos[(i + 2) % photos.length]}.jpg`), '--out', dest], {
    stdio: 'ignore'
  });
  fixtures.push(dest);
}
const logo = join(FIX, 'harbour-lane-logo.svg');
writeFileSync(
  logo,
  '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="140" viewBox="0 0 640 140"><circle cx="70" cy="70" r="46" fill="#1b5e7a"/><text x="140" y="92" font-family="Georgia" font-size="64" fill="#1b5e7a">Harbour Lane</text></svg>'
);
fixtures.push(logo);

const { app, win, errors } = await launch(WORK, {}, { viewport: { width: 1440, height: 900 } });
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const pause = (ms) => win.waitForTimeout(ms);
const view = '.side-panel-view:not([hidden])';
/** Assets' Format, Group and Series are in the panel Filter opens (#6805): open it, change them, and close it. */
const inFilter = async (scope, fn) => {
  await win
    .locator(`${scope} .asset-tools`)
    .getByRole('button', { name: /^Filter/ })
    .click();
  await fn(win.getByRole('dialog', { name: 'Filter images' }));
  await win.keyboard.press('Escape');
};
const written = [];
const facts = {};

/** Capture the window in every theme asked; each `check` must be visible at the moment of capture. */
async function shot(state, checks, { themes = THEMES, keep = false } = {}) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    if (!keep) await win.mouse.move(2, 600);
    await pause(350);
    for (const check of [checks].flat()) {
      if (
        !(await win
          .locator(check)
          .first()
          .isVisible()
          .catch(() => false))
      ) {
        await win.screenshot({ path: join(OUT, `debug-${state}--${theme}.png`) }).catch(() => {});
        throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write (see debug-${state}--${theme}.png)`);
      }
    }
    const path = join(OUT, `wide-${state}--${theme}.png`);
    await win.screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}
const thumbs = async () => {
  await win.waitForFunction(
    () =>
      [...document.querySelectorAll('aside.side-panel .asset-thumb img, aside.side-panel .asset-preview img')]
        .filter((i) => i.getBoundingClientRect().height > 0)
        .every((i) => i.complete && i.naturalWidth > 0),
    null,
    { timeout: 30000 }
  );
  await pause(300);
};
const isWide = () =>
  win
    .locator('aside.side-panel.assets-wide')
    .count()
    .then((n) => n > 0);
const detailShown = () =>
  win
    .locator(`${view} .asset-detail`)
    .isVisible()
    .catch(() => false);
const detailName = () =>
  win
    .locator(`${view} .asset-detail :is(.asset-ident h4, h4.asset-detail-name)`)
    .innerText()
    .catch(() => null);
const tile = (name) => win.locator(`${view} [data-asset]`, { hasText: name }).first();
/** The images browsed, widened over the canvas: any details closed first (Back, or the details' own close). */
async function browseWide() {
  if (await detailShown()) {
    await win.locator(`${view} .asset-detail .asset-back`).click();
    await pause(300);
  }
  if (!(await isWide())) {
    await win.locator(`${view} .asset-expand`).click();
    await win.locator('aside.side-panel.assets-wide').waitFor({ timeout: 5000 });
    await pause(400);
  }
  await thumbs();
}
/** Open an image from the grid, then note whether Assets stayed widened. */
async function open(name, fact) {
  await tile(name).click();
  await win.locator(`${view} .asset-detail`).waitFor({ timeout: 5000 });
  await pause(400);
  await thumbs();
  const focus = await win.evaluate(() => {
    const el = document.activeElement;
    return el?.getAttribute('data-asset')
      ? `tile ${el.getAttribute('aria-current') === 'true' ? 'current' : ''}`.trim()
      : (el?.className ?? null);
  });
  facts[fact] = { wide: await isWide(), detail: await detailName(), focus };
  console.log(fact, JSON.stringify(facts[fact]));
}
async function chooseView(name) {
  await win.locator(`${view} .asset-view`).click();
  await win.getByRole('menuitemradio', { name }).click();
  await pause(400);
}
/** Geometry of the bar above the images and of the panes, for the review: how tall the bar is, how wide each pane. */
async function measure(key) {
  facts[key] = await win.evaluate(() => {
    const box = (sel) => {
      const el = document.querySelector(`aside.side-panel .side-panel-view:not([hidden]) ${sel}`);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    };
    return {
      view: box(''),
      tools: box('.asset-tools'),
      grid: box('.asset-grid'),
      detail: box('.asset-detail'),
      inspector: box('.asset-inspector')
    };
  });
  console.log(key, JSON.stringify(facts[key]));
}

try {
  await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: true });
  await pause(1200);
  const r = await win.evaluate((paths) => window.builder.project.importAssets(paths), fixtures);
  if (!r.ok && !r.assetIds?.length) throw new Error(`fixture import failed: ${r.message}`);
  console.log(`imported ${r.assetIds.length} fixtures`);
  const rail = win.locator('.rail [aria-label="Assets"]');
  if ((await rail.getAttribute('aria-pressed')) !== 'true') await rail.click();
  await win.locator(`${view} .asset-grid`).waitFor({ timeout: 30000 });
  await pause(800);

  // ---- 1440×900 ----
  await browseWide();
  await measure('browse-1440');
  await shot('browse', [`${view} .asset-grid`, `${view} .asset-tools`]);
  await open('Portrait 3', 'click-portrait-3');
  await measure('detail-1440');
  await shot('detail', `${view} .asset-detail`);
  // The next image, one click away while the details show (when the grid is still there to click).
  if (
    await tile('Kitchen')
      .isVisible()
      .catch(() => false)
  ) {
    await open('Kitchen', 'click-next-kitchen');
    await shot('detail-next', `${view} .asset-detail`, { themes: ['light'] });
  } else facts['click-next-kitchen'] = { reachable: false };
  // The details scrolled down to the fields (alt text) and the places it is used.
  await win.evaluate(() => {
    const d = document.querySelector('aside.side-panel .side-panel-view:not([hidden]) .asset-detail');
    const scroller = d?.closest('.asset-inspector-body, .panel-body');
    const alt = document.querySelector('#asset-alt-suggestion, .asset-fields');
    if (scroller && alt)
      scroller.scrollTop = alt.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 120;
  });
  await pause(300);
  await shot('detail-fields', `${view} .asset-fields`, { themes: ['light'] });

  // List, with an image open.
  await browseWide();
  await chooseView('List');
  await thumbs();
  await open('Bedroom', 'click-list-bedroom');
  await shot('detail-list', `${view} .asset-detail`, { themes: ['light'] });
  await browseWide();
  await chooseView('Grid');

  // A series and a format in force, then one of the series opened.
  await browseWide();
  await inFilter(view, async (pop) => {
    const seriesMenu = pop.locator('select.asset-series').last();
    const seriesKey = await seriesMenu.evaluate((s) => [...s.options].find((o) => /fabric/i.test(o.textContent ?? ''))?.value ?? '');
    if (!seriesKey) throw new Error('no fabric swatch series to choose');
    await seriesMenu.selectOption(seriesKey);
    await pop.locator('select.asset-format').selectOption('photos');
  });
  await pause(400);
  await thumbs();
  await measure('filtered-1440');
  await shot('filtered', [`${view} .asset-filter.active`], { themes: ['light'] });
  await open('swatch 2', 'click-filtered-swatch');
  await shot('detail-filtered', `${view} .asset-detail`, { themes: ['light'] });
  await browseWide();
  await win.locator(`${view} .asset-tools`).getByRole('button', { name: 'Clear filters' }).click();
  await pause(300);

  // Escape: the first closes the details, the next puts Assets back in the sidebar.
  await browseWide();
  await open('Portrait 1', 'click-escape-start');
  await win.locator(`${view} .asset-detail .asset-back`).focus();
  await win.keyboard.press('Escape');
  await pause(400);
  facts['escape-1'] = { wide: await isWide(), detail: await detailShown() };
  await win.keyboard.press('Escape');
  await pause(400);
  facts['escape-2'] = { wide: await isWide(), detail: await detailShown() };
  console.log('escape', JSON.stringify([facts['escape-1'], facts['escape-2']]));

  // ---- 1200×780, with the Inspector open on the right: the narrowest the widened panel gets ----
  await win.setViewportSize({ width: 1200, height: 780 });
  await pause(800);
  await openInspector(win);
  await pause(400);
  await browseWide();
  await measure('browse-1200');
  await shot('browse-1200', [`${view} .asset-grid`, `${view} .asset-tools`]);
  await open('Portrait 3', 'click-1200');
  await measure('detail-1200');
  await shot('detail-1200', `${view} .asset-detail`);

  // Place on page puts Assets back in the sidebar first, so the image lands where the author can see it.
  await browseWide();
  await open('Dining room', 'click-place-start');
  const place = win.locator(`${view} .asset-place .btn-primary`).first();
  if (await place.isVisible().catch(() => false)) {
    await place.click();
    await pause(800);
    facts['place-on-page'] = { wide: await isWide() };
  } else facts['place-on-page'] = { reachable: false };

  // ---- The sidebar's own details, unchanged by widening: 1440×900 ----
  await win.setViewportSize({ width: 1440, height: 900 });
  await pause(600);
  if (await isWide()) {
    await win.locator(`${view} .asset-expand`).click();
    await pause(400);
  }
  if (await detailShown()) {
    await win.locator(`${view} .asset-detail .asset-back`).click();
    await pause(300);
  }
  await open('Portrait 3', 'click-sidebar');
  await shot('sidebar-detail', `${view} .asset-detail`, { themes: ['light'] });
} finally {
  writeFileSync(join(OUT, 'wide-facts.json'), JSON.stringify(facts, null, 2));
  await app.close().catch(() => {});
}
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
const files = readdirSync(OUT).filter((f) => f.startsWith('wide-') && f.endsWith('.png'));
console.log(`assets expanded: ${written.length} written, ${files.length} wide-*.png in ${OUT}`);
console.log('facts:', JSON.stringify(facts));
cleanup();

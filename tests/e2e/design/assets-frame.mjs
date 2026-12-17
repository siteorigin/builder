// Design capture harness for the Assets panel's frame: the header and its add actions, the five kind tabs, the search,
// sort and series toolbar, each kind's empty state, and the storage footer. Captured at the sidebar's default width
// and its narrowest (200px) in a 1280×800 window (where the default is drawn at 224px to leave the canvas room), plus
// the full 260px default in a 1440×900 one, in light and dark. The tile grid and an image's details have
// their own harnesses (assets-tiles.mjs, asset-detail.mjs). Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/assets-frame.mjs
//
// Two projects go through the app's own create call: a blank one with nothing in Assets (every kind empty), then the
// business starter with its sample images (a populated grid, a series, the storage footer). Each capture is verified
// after it settles; a state that did not render throws instead of writing a plausible-looking wrong image. Files are
// named `frame-{state}--{theme}.png`, cropped to the sidebar. One picture's files are then taken from the project folder,
// so the Images tab carries its missing-files warning.
import { mkdirSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, launch, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('assets frame capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'assets-frame');
mkdirSync(OUT, { recursive: true });
const THEMES = ['light', 'dark'];

const { WORK, cleanup } = scratch('assets-frame');
const { app, win, errors } = await launch(WORK, {}, { viewport: { width: 1280, height: 800 } });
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
const panel = win.locator('aside.side-panel');
const written = [];

/** Capture a state in every theme; each `check` must be visible at the moment of capture. */
async function shot(state, checks) {
  for (const theme of THEMES) {
    await win.emulateMedia({ colorScheme: theme });
    await win.mouse.move(900, 450);
    // Nothing keeps focus from the step before (the resize grip's ring would sit on the panel's edge).
    await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await pause(300);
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
    const path = join(OUT, `frame-${state}--${theme}.png`);
    await panel.screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}
const tab = (name) => win.locator(`${view} [role="tab"]`).filter({ hasText: name }).first();
async function openTab(name, id) {
  await tab(name).click();
  await win.locator(`${view} #asset-section-tab-${id}[aria-selected="true"]`).waitFor({ timeout: 5000 });
  await pause(400);
}
/** The sidebar at its narrowest (Home on the grip) or its default 260px (the grip's menu resets it). */
async function width(px) {
  const grip = win.getByRole('separator', { name: 'Resize sidebar' });
  await grip.focus();
  if (px === 200) await win.keyboard.press('Home');
  else {
    // The grip's own menu (Shift+F10) resets it to the default width, unless it is there already. The window may draw
    // the default a little narrower to leave the canvas room (lib/layout fitPanels): that drawn width is the default here.
    await win.keyboard.press('Shift+F10');
    const reset = win.getByRole('menuitem', { name: /Default width/ });
    await reset.waitFor();
    if ((await reset.getAttribute('aria-disabled')) === 'true') await win.keyboard.press('Escape');
    else await reset.click();
  }
  await win.mouse.move(900, 450);
  await pause(500);
  const got = Math.round((await panel.boundingBox()).width);
  if (px === 200 && Math.abs(got - px) > 2) throw new Error(`the sidebar is ${got}px wide, not ${px}px`);
  console.log(`sidebar: ${got}px`);
}
const thumbs = async () => {
  await win.waitForFunction(
    () =>
      [...document.querySelectorAll('aside.side-panel .asset-thumb img')]
        .filter((i) => i.getBoundingClientRect().height > 0)
        .every((i) => i.complete && i.naturalWidth > 0),
    null,
    { timeout: 30000 }
  );
  await pause(400);
};

try {
  // ---- A blank project: every kind empty ----
  await createProject(win, { name: 'Empty Shelf', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });
  await pause(1200);
  await win.locator('.rail [aria-label="Assets"]').click();
  await win.locator(`${view} .asset-sections`).waitFor();
  await width(260);
  await openTab('Images', 'images');
  await shot('empty-images', [`${view} .asset-empty .asset-drop`, `${view} .asset-sections`]);
  await openTab('Videos', 'videos');
  await shot('empty-videos', `${view} .asset-empty .asset-drop`);
  await openTab('Fonts', 'fonts');
  await shot('empty-fonts', `${view} .panel-body`);
  await openTab('Docs', 'documents');
  await shot('empty-documents', `${view} .asset-empty .asset-drop`);
  await openTab('Audio', 'audio');
  await shot('empty-audio', `${view} .asset-empty .asset-drop`);
  await width(200);
  await shot('empty-audio-narrow', `${view} .asset-empty .asset-drop`);
  await openTab('Images', 'images');
  await shot('empty-images-narrow', `${view} .asset-empty .asset-drop`);

  // ---- The business starter with its sample images: a populated grid, series and the storage footer ----
  await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites2'), starter: 'business', sampleImages: true });
  await pause(1500);
  if (
    !(await win
      .locator(`${view} .asset-sections`)
      .isVisible()
      .catch(() => false))
  )
    await win.locator('.rail [aria-label="Assets"]').click();
  await win.locator(`${view} .asset-grid`).waitFor({ timeout: 30000 });
  await width(260);
  await openTab('Images', 'images');
  await thumbs();
  await win.locator(`${view} [data-testid="asset-storage"]`).waitFor({ timeout: 15000 });
  await shot('images', [`${view} .asset-grid`, `${view} .asset-tools`, `${view} [data-testid="asset-storage"]`]);
  await openTab('Fonts', 'fonts');
  await shot('fonts', `${view} .panel-head .asset-lib`);
  await openTab('Videos', 'videos');
  await shot('populated-empty-videos', `${view} .asset-empty .asset-drop`);
  await openTab('Images', 'images');
  await width(200);
  await thumbs();
  await shot('images-narrow', [`${view} .asset-grid`, `${view} .asset-tools`]);
  // A series in force at the narrowest width: its name in the closed menu and in the result line.
  await inFilter(view, (pop) => pop.locator('select.asset-series').last().selectOption({ index: 1 }));
  await pause(400);
  await thumbs();
  await shot('images-series-narrow', [`${view} .asset-filter.active`, `${view} .asset-result`]);
  await win.locator(`${view} .asset-tools`).getByRole('button', { name: 'Clear filters' }).click();
  await pause(300);
  await openTab('Fonts', 'fonts');
  await shot('fonts-narrow', `${view} .panel-head .asset-lib`);
  await width(260);
  await openTab('Images', 'images');
  // Searching, as typed: the result line and Clear.
  await win.locator(`${view} .asset-tools input[type="search"]`).fill('kitchen');
  await pause(500);
  await shot('images-search', `${view} .asset-tools input[type="search"]`);
  await win.locator(`${view} .asset-tools input[type="search"]`).fill('');
  await pause(300);
  // A picture whose files have gone, as a user moving them away would: the Images tab carries its warning, at 200px.
  const snap = await win.evaluate(() => window.builder.project.snapshot());
  const lost = Object.values(snap.state.assets.assets).find((a) => a.kind === 'image');
  for (const f of [lost.file, ...(lost.variants ?? []).map((v) => v.file)]) rmSync(join(snap.dir, f), { force: true });
  await win.locator(`${view} .asset-tab-warn`).waitFor({ timeout: 30000 });
  await width(200);
  await shot('images-missing-narrow', [`${view} .asset-tab-warn`, `${view} .asset-grid`]);
  await width(260);
  // A larger window, where the sidebar is drawn at its full 260px default.
  await win.setViewportSize({ width: 1440, height: 900 });
  await pause(600);
  await width(260);
  await thumbs();
  await shot('images-wide', [`${view} .asset-grid`, `${view} [data-testid="asset-storage"]`]);
} finally {
  await app.close().catch(() => {});
}
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
const files = readdirSync(OUT).filter((f) => f.startsWith('frame-') && f.endsWith('.png'));
console.log(`assets frame: ${written.length} written, ${files.length} frame-*.png in ${OUT}`);
cleanup();

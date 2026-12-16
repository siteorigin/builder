// Design capture for the font library dialog and the Assets panel's Fonts tab it feeds: the tab empty, the dialog's
// Included list in a site with a long business name, two similar sans faces and a very different serif, the author's own
// headline typed over the specimen, a family pinned and compared with two others, a kind of font, a search with no
// matches and the whole of Fontsource, then the tab with the family it added (open and closed) and with three families. Opt-in only, never
// part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/font-library.mjs
//
// The Fontsource states fetch Fontsource's real list and files, so they need the network. Families are added through
// the dialog's own Add button and the same project.addLibraryFont call it makes, so the tab shows real files, samples
// and usage. Each capture is checked on screen after it settles; a state that did not render throws instead of writing
// a plausible-looking wrong image. Files are named `fontlib-{state}--{theme}.png`: `tab-*` the sidebar, `lib-*` the dialog.
import { mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, launch, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('font library capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'font-library');
mkdirSync(OUT, { recursive: true });
const BOTH = ['light', 'dark'];

const { WORK, cleanup } = scratch('design-font-library');
const { app, win, errors } = await launch(WORK, {}, { viewport: { width: 1280, height: 800 } });
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
await createProject(win, { name: 'Harbour Lane Sourdough & Coffee Roasters', parentDir: join(WORK, 'sites'), starter: 'blank' });
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const panel = win.locator('aside.side-panel');
const modal = win.locator('.modal').filter({ has: win.locator('[data-testid="font-library"]') });

/** Capture a state; `check` must be visible when it is taken. `el` is what is captured (the sidebar by default). */
async function shot(state, check, { themes = BOTH, el = panel } = {}) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await win.mouse.move(1270, 790);
    await pause(350);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) {
      await win.screenshot({ path: join(OUT, `debug-${state}--${theme}.png`) }).catch(() => {});
      throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write (see debug-${state}--${theme}.png)`);
    }
    const path = join(OUT, `fontlib-${state}--${theme}.png`);
    await el.first().screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}
/** The picked family's preview drawn in the family itself, and every face the page asked for loaded. */
const previewReady = async (id) => {
  await win
    .locator(id ? `[data-font-library-sample="${id}"]` : '[data-font-library-sample]')
    .first()
    .waitFor({ timeout: 60000 });
  await win.evaluate(() => document.fonts.ready);
  await pause(600);
};
/** A kind-of-font filter, whether it is drawn as toggle buttons or as radios. */
const kind = (name) =>
  win
    .locator('[data-testid="font-library"]')
    .getByRole('radio', { name, exact: true })
    .or(win.locator('[data-testid="font-library"]').getByRole('button', { name, exact: true }));
const source = (name) => win.locator('[data-testid="font-library"]').getByRole('radio', { name, exact: true });
const search = () => win.locator('[data-testid="font-library"]').getByRole('searchbox');
const sampleBox = () => win.locator('[data-testid="font-library"]').getByRole('textbox', { name: /^(headline|preview text)$/i });
const openLibrary = async () => {
  await panel
    .getByRole('button', { name: /^(Font library|Browse font library)$/ })
    .first()
    .click();
  await win.locator('[data-testid="font-library"]').waitFor();
};

// ---- The Fonts tab, empty ----
await win.getByRole('button', { name: 'Assets', exact: true }).click();
await panel.getByRole('tab', { name: /^Fonts/ }).click();
await pause(600);
if (await panel.locator('.font-family').count()) throw new Error('a blank project should have no fonts');
await shot('tab-empty', '.asset-section:not([hidden])');

// ---- The dialog ----
await openLibrary();
// The first family listed is picked.
await previewReady();
await shot('lib-included', '[data-font-library-sample]', { el: modal });

// Two similar sans faces, then a very different serif.
await win.locator('[data-font-library="manrope"]').click();
await previewReady('manrope');
await shot('lib-similar', '[data-font-library-sample="manrope"]', { el: modal, themes: ['light'] });

await win.locator('[data-font-library="cormorant-garamond"]').click();
await previewReady('cormorant-garamond');
await shot('lib-picked', '[data-font-library-sample="cormorant-garamond"]', { el: modal });

await sampleBox().fill('Fresh sourdough & coffee since 1998');
await pause(1200);
await win.evaluate(() => document.fonts.ready);
await shot('lib-sample', '[data-font-library-sample="cormorant-garamond"]', { el: modal, themes: ['light'] });
// Back to the site's own words.
const reset = win.locator('[data-testid="font-library"]').getByRole('button', { name: /^(Use your site’s words|Reset words)$/ });
if (await reset.count()) await reset.click();
else await sampleBox().fill('');
await pause(400);

// Comparing: Work Sans pinned, Manrope shown under the same words (where the dialog offers a pin).
const pin = win.locator('[data-testid="font-library"]').getByRole('button', { name: 'Pin to compare' });
if (await pin.count()) {
  await win.locator('[data-font-library="work-sans"]').click();
  await previewReady('work-sans');
  await pin.click();
  await win.locator('[data-font-library="manrope"]').click();
  await previewReady('manrope');
  await win.locator('[data-font-library-pinned="work-sans"] .font-library-sample').waitFor({ timeout: 20000 });
  await pause(600);
  await shot('lib-compare', '[data-font-library-pinned]', { el: modal });
  await win.locator('[data-font-library="cormorant-garamond"]').click();
  await previewReady('cormorant-garamond');
  await pause(600);
  await shot('lib-compare-serif', '[data-font-library-pinned]', { el: modal, themes: ['light'] });
  // A shorter window: the two headlines stay in view together.
  await win.setViewportSize({ width: 1280, height: 600 });
  await pause(600);
  await shot('lib-compare-short', '[data-font-library-pinned]', { el: modal, themes: ['light'] });
  await win.setViewportSize({ width: 1280, height: 800 });
  await pause(400);
  await win.locator('[data-testid="font-library"]').getByRole('button', { name: 'Unpin Work Sans' }).click();
}

await kind('Serif').click();
await pause(400);
await win.locator('[data-font-library="newsreader"]').click();
await previewReady('newsreader');
await shot('lib-category', '[data-font-library-sample="newsreader"]', { el: modal });

await search().fill('zzqx');
await pause(500);
await shot('lib-noresults', '[data-testid="font-library"]', { el: modal });
await search().fill('');
await kind('All').click();
await pause(300);

await source('All of Fontsource').click();
// Fontsource's list arrives over the network, then the first family's preview.
await win.waitForFunction(() => document.querySelectorAll('[data-font-library]').length > 50, null, { timeout: 60000 });
await win.waitForFunction(() => !!document.querySelector('[data-font-library-sample]'), null, { timeout: 60000 });
await win.evaluate(() => document.fonts.ready);
await pause(1500);
await shot('lib-fontsource', '[data-font-library-sample]', { el: modal });

await search().fill('inter');
await pause(500);
await win.waitForFunction(() => !!document.querySelector('[data-font-library-sample]'), null, { timeout: 60000 });
await win.evaluate(() => document.fonts.ready);
await pause(1500);
await shot('lib-fontsource-search', '[data-font-library-sample]', { el: modal, themes: ['light'] });
await search().fill('');

// ---- Adding a family through the dialog: the tab with the family it added ----
await source('Included').click();
await win.locator('[data-font-library="fira-code"]').click();
await previewReady('fira-code');
await win.locator('[data-testid="font-library-add"]').click();
await win.locator('[data-testid="font-library"]').waitFor({ state: 'detached', timeout: 60000 });
await panel.locator('.font-family').first().waitFor({ timeout: 20000 });
await win.waitForFunction(() => document.querySelectorAll('[data-font-sample]').length >= 1, null, { timeout: 30000 });
await win.evaluate(() => document.fonts.ready);
await pause(800);
// A lone family starts open.
await shot('tab-one-open', '.font-family[data-open] [data-font]');
await panel.locator('.font-family-toggle').first().click();
await pause(400);
await shot('tab-one-closed', '.font-family:not([data-open])');

// ---- Three families: two more through the dialog's own call ----
const key = await win.evaluate(() => window.builder.project.snapshot().then((s) => s.workspaceKey));
for (const id of ['newsreader', 'manrope']) {
  const r = await win.evaluate(([id, key]) => window.builder.project.addLibraryFont({ source: 'bundled', id }, key), [id, key]);
  if (!r.ok) throw new Error(`could not add ${id}: ${r.message}`);
}
await win.waitForFunction(() => document.querySelectorAll('.font-family').length >= 3, null, { timeout: 20000 });
await win.evaluate(() => document.fonts.ready);
await pause(1000);
await shot('tab-families', '.font-family');

if (errors.length) throw new Error(`page errors during capture:\n${errors.join('\n')}`);
const pngs = readdirSync(OUT).filter((f) => f.startsWith('fontlib-') && f.endsWith('.png'));
if (pngs.length < written.length) throw new Error(`expected ${written.length} captures in ${OUT}, found ${pngs.length}`);
console.log(`wrote ${written.length} captures to ${OUT}`);
await app.close();
cleanup();

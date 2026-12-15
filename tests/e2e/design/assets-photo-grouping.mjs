// Design capture harness for choosing a set of photos in Assets widened over the canvas and putting them in a group
// (#5984): a workshop shoot of fifteen pictures, eight of them selected, some already in the group being built; a search
// that leaves two of them in view; Grid and List, light and dark; making a new group and adding to one that exists, then
// clearing the search. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/assets-photo-grouping.mjs
//
// The business starter's sample pictures plus six pottery photos through the app's own import seam. Each capture is
// verified after it settles; a state that did not render throws instead of writing a plausible-looking wrong image.
// Files are named `group-{state}--{theme}.png`, the whole window. What each step did (the count said, what a group held
// after Add) is written to `group-facts.json` beside them.
import { mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createProject, launch, openInspector, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('assets photo grouping capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'assets-photo-grouping');
mkdirSync(OUT, { recursive: true });
const THEMES = ['light', 'dark'];

const { WORK, cleanup } = scratch('assets-photo-grouping');
const POTTERY = resolve('tests/e2e/design/readme-photos');
const fixtures = ['glazes', 'studio', 'mugs', 'kiln', 'class', 'bowls'].map((n) => join(POTTERY, `${n}.jpg`));

const { app, win, errors } = await launch(WORK, {}, { viewport: { width: 1440, height: 900 } });
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const pause = (ms) => win.waitForTimeout(ms);
const view = '.side-panel-view:not([hidden])';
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
    const path = join(OUT, `group-${state}--${theme}.png`);
    await win.screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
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
  await pause(300);
};
const isWide = () =>
  win
    .locator('aside.side-panel.assets-wide')
    .count()
    .then((n) => n > 0);
/** Every image tile's ID by the name it shows, in grid order; names that repeat get `#2`, `#3`. */
const tileIds = () =>
  win.evaluate((v) => {
    const out = {};
    for (const el of document.querySelectorAll(`${v} [data-asset]`)) {
      const box = el.querySelector('.asset-name, .asset-row-name');
      const name = (box?.firstElementChild?.textContent ?? box?.textContent ?? '').trim().replace(/\.[a-z]+$/i, '');
      let key = name;
      for (let n = 2; key in out; n++) key = `${name} #${n}`;
      out[key] = el.getAttribute('data-asset');
    }
    return out;
  }, view);
const tile = (id) => win.locator(`${view} [data-asset="${id}"]`);
const selecting = () =>
  win
    .locator(`${view} .asset-select[aria-pressed="true"]`)
    .count()
    .then((n) => n > 0);
async function startSelecting() {
  if (!(await selecting())) await win.locator(`${view} .asset-select`).click();
  await pause(300);
}
async function stopSelecting() {
  if (await selecting()) await win.locator(`${view} .asset-select`).click();
  await pause(300);
}
const searchBox = () => win.locator(`${view} input[type="search"]`).first();
async function search(text) {
  await searchBox().fill(text);
  await pause(500);
  await thumbs();
}
async function chooseView(name) {
  await win.locator(`${view} .asset-view`).click();
  await win.getByRole('menuitemradio', { name }).click();
  await pause(400);
  await thumbs();
}
const destination = () => win.locator(`${view} .asset-group-form input`).first();
async function setDestination(name) {
  await destination().fill(name);
  await pause(300);
}
const countSaid = () =>
  win
    .locator(`${view} .asset-choose-sum`)
    .first()
    .innerText()
    .catch(() => null);
/** The groups each named image is in, as the project has them now. */
const groupsOf = (ids) =>
  win.evaluate(async (list) => {
    const snap = await window.builder.project.snapshot().catch(() => null);
    const assets = snap?.state?.assets?.assets ?? null;
    return assets ? Object.fromEntries(list.map((id) => [id, assets[id]?.groups ?? null])) : null;
  }, ids);

try {
  await createProject(win, { name: 'Bridge Pottery', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: true });
  await pause(1200);
  const r = await win.evaluate((paths) => window.builder.project.importAssets(paths), fixtures);
  if (!r.ok && !r.assetIds?.length) throw new Error(`fixture import failed: ${r.message}`);
  console.log(`imported ${r.assetIds.length} pottery photos`);
  const rail = win.locator('.rail [aria-label="Assets"]');
  if ((await rail.getAttribute('aria-pressed')) !== 'true') await rail.click();
  await win.locator(`${view} .asset-grid`).waitFor({ timeout: 30000 });
  await pause(800);
  if (!(await isWide())) {
    await win.locator(`${view} .asset-expand`).click();
    await win.locator('aside.side-panel.assets-wide').waitFor({ timeout: 5000 });
    await pause(400);
  }
  await thumbs();
  const ids = await tileIds();
  facts.tiles = Object.keys(ids);
  console.log('tiles', JSON.stringify(facts.tiles));
  const need = (name) => {
    const id = ids[name] ?? ids[name.replace(/ /g, '-')];
    if (!id) throw new Error(`no tile named "${name}" among ${Object.keys(ids).join(', ')}`);
    return id;
  };
  const person = (n) => need(`Portrait ${n}`);
  // The pottery photos, imported; the starter's own are named for what they show (Portrait 1, Studio table).
  const shoot = {
    glazes: need('glazes'),
    mugs: need('mugs'),
    kiln: need('kiln'),
    class: need('class'),
    bowls: need('bowls'),
    studio: need('studio')
  };

  // ---- A new group: the kiln, the class and the studio, named "Workshop images" ----
  await startSelecting();
  for (const id of [shoot.kiln, shoot.class, shoot.studio]) await tile(id).click();
  await setDestination('Workshop images');
  facts['new-group-count'] = await countSaid();
  await shot('new-group', [`${view} .asset-group-form`, `${view} [data-asset="${shoot.kiln}"].picked`], { themes: ['light'] });
  await win.locator(`${view} .asset-group-form [type="submit"]`).click();
  await pause(800);
  facts['new-group-made'] = await groupsOf([shoot.kiln, shoot.class, shoot.studio]);
  // Its toast said, and closed, so it covers nothing in the states that follow.
  await win
    .locator('.toast .toast-dismiss')
    .last()
    .click()
    .catch(() => {});
  await stopSelecting();

  // ---- Eight of fifteen: two teachers, the room, the class, the kiln and three product shots ----
  await startSelecting();
  const eight = [person(3), person(1), shoot.glazes, shoot.studio, shoot.mugs, shoot.kiln, shoot.class, shoot.bowls];
  for (const id of eight) await tile(id).click();
  await setDestination('Workshop images');
  facts['eight-count'] = await countSaid();
  await shot('grid-8', [`${view} .asset-group-form`, `${view} [data-asset="${shoot.bowls}"].picked`]);

  // ---- Filtered to the portraits: two of the three shown are selected, six more are out of view ----
  await search('portrait');
  facts['filtered-count'] = await countSaid();
  await shot('grid-filtered', [`${view} [data-asset="${person(1)}"].picked`, `${view} .asset-group-form`]);

  // ---- The keyboard: focus on a tile, moved with the arrows ----
  await tile(person(3)).focus();
  await win.keyboard.press('ArrowRight');
  await pause(200);
  facts['keyboard-focus'] = await win.evaluate(() => document.activeElement?.getAttribute('data-asset'));
  await shot('keyboard', `${view} [data-asset]:focus-visible`, { themes: ['light'], keep: true });

  // ---- List, filtered and then the whole set ----
  await chooseView('List');
  await shot('list-filtered', [`${view} .asset-grid.list`, `${view} .asset-group-form`]);
  await search('');
  facts['list-count'] = await countSaid();
  await shot('list-8', [`${view} .asset-grid.list`, `${view} [data-asset="${shoot.bowls}"].picked`]);
  await chooseView('Grid');

  // ---- Add to the existing group while filtered, then clear the search ----
  await search('portrait');
  await setDestination('Workshop images');
  await win.locator(`${view} .asset-group-form [type="submit"]`).click();
  await pause(900);
  facts['after-add'] = await groupsOf(eight);
  facts['after-add-count'] = await countSaid();
  await shot('after-add', `${view} .asset-group-form`, { themes: ['light'] });
  await search('');
  facts['cleared-count'] = await countSaid();
  await shot('cleared', [`${view} [data-asset="${shoot.bowls}"].picked`, `${view} .asset-group-form`]);

  // ---- A search that matches nothing, with the selection waiting ----
  await search('zzz');
  await shot('nomatch', `${view} .asset-nomatch`, { themes: ['light'] });
  await search('');

  // ---- 1200×780 with the Inspector open: the narrowest the widened panel gets ----
  await win.setViewportSize({ width: 1200, height: 780 });
  await pause(800);
  await openInspector(win);
  await pause(400);
  if (!(await isWide())) {
    await win.locator(`${view} .asset-expand`).click();
    await pause(400);
  }
  await search('portrait');
  await shot('narrow-filtered', [`${view} .asset-group-form`, `${view} [data-asset="${person(1)}"].picked`], { themes: ['light'] });
  await search('');

  // ---- The sidebar's own selection, unwidened, 1440×900 ----
  await win.setViewportSize({ width: 1440, height: 900 });
  await pause(600);
  if (await isWide()) {
    await win.locator(`${view} .asset-expand`).click();
    await pause(500);
  }
  await thumbs();
  await shot('sidebar', `${view} .asset-group-form`, { themes: ['light'] });
} finally {
  writeFileSync(join(OUT, 'group-facts.json'), JSON.stringify(facts, null, 2));
  await app.close().catch(() => {});
}
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
const files = readdirSync(OUT).filter((f) => f.startsWith('group-') && f.endsWith('.png'));
console.log(`assets photo grouping: ${written.length} written, ${files.length} group-*.png in ${OUT}`);
console.log('facts:', JSON.stringify(facts));
cleanup();

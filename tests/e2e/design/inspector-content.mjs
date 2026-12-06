// Inspector Content capture harness: drives the real (built) app to the Content section of the sections whose fields
// combine the most editors (a hero's grouped text, buttons and image; a card grid's list items; a button; a contact
// form; a video; a data table), at the dock's default width and its narrowest, and writes one PNG of the dock per
// state and theme. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/inspector-content.mjs
//
// Each capture is verified after it settles; a state that did not render throws instead of writing a plausible-looking
// wrong image. Files are named `{state}--{theme}.png`.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { showRightPanel } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('inspector content capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'inspector-content');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-insp-content-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
// Tall, so a section's whole Content shows in one image.
await win.setViewportSize({ width: 1440, height: 1800 });
await win.waitForSelector('.welcome');
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
}

/** Capture the dock in the given themes once `check` is visible inside its Content. */
async function shot(state, check, themes = BOTH) {
  for (const theme of themes) {
    await setTheme(theme);
    await win.mouse.move(10, 10);
    await pause(200);
    const visible = await win
      .locator('.dock')
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.locator('.dock').screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

/** Content open, everything else closed, so each image is the Content section. */
async function onlyContent() {
  await win.evaluate(() => {
    for (const k of Object.keys(localStorage)) if (k.startsWith('section:')) localStorage.removeItem(k);
    for (const id of ['content', 'prim-content', 'part-content']) localStorage.setItem(`section:${id}`, '1');
    for (const id of ['style', 'component', 'advanced', 'part-style', 'prim-style', 'prim-actions', 'prim-advanced', 'design'])
      localStorage.setItem(`section:${id}`, '0');
  });
}

async function clearSelection() {
  await win.mouse.click(700, 1790);
  for (let i = 0; i < 4; i++) await win.keyboard.press('Escape');
  await pause(400);
}

const openRail = async (name) => {
  const b = win.locator(`.rail [aria-label="${name}"]`);
  if ((await b.getAttribute('aria-pressed')) !== 'true') await b.click();
  await pause(300);
};

async function until(check, what, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check().catch(() => false)) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await pause(150);
  }
}

const applyOps = (operations, label) =>
  win.evaluate(
    async ({ operations, label }) => {
      const r = await window.builder.project.apply({ operations }, { label });
      if (!r.ok) throw new Error(JSON.stringify(r.error));
    },
    { operations, label }
  );

/** The home page's sections, with their component names and props. */
const homeSections = () =>
  win.evaluate(async () => {
    const { state } = await window.builder.project.snapshot();
    const page = state.pages[state.site.homePageId];
    return {
      pageId: page.id,
      sections: Object.values(page.nodes)
        .filter((n) => n.kind === 'instance')
        .map((n) => ({
          id: n.id,
          name: n.name ?? state.components[n.definitionId]?.name,
          def: state.components[n.definitionId]?.name,
          props: n.props,
          schema: state.components[n.definitionId]?.properties
        }))
    };
  });

/** Select a section through Layers, and wait for the Inspector to name it. */
async function selectSection(name) {
  await clearSelection();
  await openRail('Layers');
  await win.locator('.list-item', { hasText: name }).first().click();
  await win.locator('#dock-panel-inspect .insp-name h3', { hasText: name }).first().waitFor({ timeout: 15000 });
  await showRightPanel(win, 'inspect');
  await pause(700);
}

/** Drag the dock's edge to a width, and confirm it took. */
async function setDockWidth(width) {
  const box = await win.locator('.dock').boundingBox();
  const handle = await win.locator('.seam.right .resizer').boundingBox();
  const y = handle.y + handle.height / 2;
  await win.mouse.move(handle.x + handle.width / 2, y);
  await win.mouse.down();
  await win.mouse.move(handle.x + handle.width / 2 + (box.width - width), y, { steps: 6 });
  await win.mouse.up();
  await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await win.mouse.move(10, 10);
  await pause(300);
  const now = (await win.locator('.dock').boundingBox()).width;
  if (Math.abs(now - width) > 2) throw new Error(`dock is ${now}px wide, expected ${width}`);
}

/** Open one card of the list in the Content section by its title. */
async function openCard(title) {
  const head = win.locator('.dock .list-editor-head', { hasText: title }).first();
  const body = head.locator('xpath=..').locator('.list-editor-body');
  if (await body.isHidden()) await head.locator('button.title').first().click();
  await pause(400);
}

// ---- Project ----
const sites = join(WORK, 'sites');
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: true }),
  sites
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 90000 });
await pause(1500);
await showRightPanel(win, 'inspect');
await onlyContent();
const defaultWidth = Math.round((await win.locator('.dock').boundingBox()).width);
console.log('dock default width', defaultWidth);

const home = await homeSections();
const hero = home.sections.find((s) => s.def === 'Split hero') ?? home.sections[0];
const grid = home.sections.find((s) => s.def === 'Services grid' || s.name === 'Services grid');
if (!hero || !grid) throw new Error(`the starter's home page has no hero or services grid: ${home.sections.map((s) => s.def).join(', ')}`);

// ---- A hero: grouped text, two buttons with links, an image ----
await selectSection(hero.name);
await shot('hero', '.insp-group');

// ---- A card grid: its text, then its cards with the first one open ----
await selectSection(grid.name);
await openCard('Planning');
await shot('grid', '.list-editor-body:not([hidden])');

// ---- Newer sections, added through Insert ----
async function insertNamed(name, query) {
  await clearSelection();
  await openRail('Insert');
  const search = win.getByLabel('Search items to add');
  await search.fill(query);
  await until(
    async () => (await win.getByRole('listbox', { name: 'Results' }).getByRole('option').first().innerText()).startsWith(name),
    `the ${name} result`
  );
  await search.press('Enter');
  await win.locator('#dock-panel-inspect .insp-name h3', { hasText: name }).waitFor({ timeout: 30000 });
  await showRightPanel(win, 'inspect');
  await pause(900);
}
await insertNamed('Contact form', 'contact form');
await shot('form', '.insp-head');
await insertNamed('Video', 'video');
await shot('video', '.insp-head', LIGHT);
await insertNamed('Data table', 'data table');
await shot('table', '.insp-head', LIGHT);

// ---- A button, added from Insert ----
await clearSelection();
await openRail('Insert');
await win.getByLabel('Search items to add').fill('');
await win.locator('.insert-tile.basic', { hasText: 'Button' }).first().click();
await win.locator('#dock-panel-inspect .insp-name h3', { hasText: 'Button' }).waitFor({ timeout: 30000 });
await showRightPanel(win, 'inspect');
await pause(900);
await shot('button', '.insp-head');

// ---- Long words: a hero heading and button label longer than a line ----
const props = hero.props;
const textKey = (want) => Object.entries(hero.schema).find(([, s]) => s.type === 'string' && want.test(s.label))?.[0];
const headingKey = textKey(/^heading$/i);
const primaryLabelKey = textKey(/primary.*label|^button label|^label/i);
const seed = [];
if (headingKey)
  seed.push({
    type: 'instance.setProp',
    owner: { kind: 'page', id: home.pageId },
    nodeId: hero.id,
    prop: headingKey,
    value: 'Calm, considered spaces for everyday living, working and the slow weekend mornings in between'
  });
if (primaryLabelKey)
  seed.push({
    type: 'instance.setProp',
    owner: { kind: 'page', id: home.pageId },
    nodeId: hero.id,
    prop: primaryLabelKey,
    value: `${props[primaryLabelKey] ?? 'Start'} with a free consultation call`
  });
if (!seed.length) throw new Error(`no heading or button label on ${hero.def}: ${Object.keys(hero.schema).join(', ')}`);
await applyOps(seed, 'Seed long hero words');
await selectSection(hero.name);
await shot('hero-long', '.insp-group', LIGHT);

// ---- The narrowest dock ----
await setDockWidth(300);
await selectSection(hero.name);
await shot('narrow-hero', '.insp-group', LIGHT);
await selectSection(grid.name);
await openCard('Planning');
await shot('narrow-grid', '.list-editor-body:not([hidden])', BOTH);

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`inspector content capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');

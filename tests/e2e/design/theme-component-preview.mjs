// Design capture for a theme component opened from the Components tab (#3470, #6838): the read-only preview over the
// canvas and the Inspector beside it, as one place to try a sample before using it. Split hero, three axes of variants,
// just opened and with a look tried (Dark, image first, copy over seven columns), at its actual size, with the right
// panel hidden and with the Inspector read to its end; Contact form, one axis and a long description; a catalogue
// component the site doesn't have yet; at a laptop's 1280 × 800 and a desktop's 1920 × 1080; and, in Developer mode
// with a design of the author’s own made from the hero, compared beside it (at desktop, at laptop, at actual size and
// with the right panel hidden). Drives the real built app and writes one PNG per state and theme. Opt-in only, never
// part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/theme-component-preview.mjs
//
// Each capture is verified on screen after its preview has drawn; a state that did not render throws instead of writing
// a plausible-looking wrong image. Files are named `{state}--{theme}.png`, the whole window.
import { mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, launch, openInspector, scratch, setDeveloperMode } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('theme component preview capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'theme-component-preview');
mkdirSync(OUT, { recursive: true });
const { WORK, cleanup } = scratch('design-theme-component-preview');
const LAPTOP = { width: 1280, height: 800 };
const DESK = { width: 1920, height: 1080 };
const THEMES = ['light', 'dark'];
const written = [];

const { app, win, errors } = await launch(WORK, {}, { viewport: LAPTOP });
const pause = (ms) => win.waitForTimeout(ms);
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const setTheme = async (theme) => {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
};

const apply = (operations, label) =>
  win.evaluate(
    async ([operations, label]) => {
      const r = await window.builder.project.apply({ operations, label });
      if (!r?.ok) throw new Error(`${label}: ${r?.error?.message ?? JSON.stringify(r).slice(0, 200)}`);
      return r.results;
    },
    [operations, label]
  );
const snapshot = async () => (await win.evaluate(async () => await window.builder.project.snapshot())).state;

const preview = win.getByTestId('component-preview');
/** The preview drawn: no state card over it and no frame still loading. */
async function drawn(state) {
  await preview.waitFor();
  const ok = await win
    .waitForFunction(
      () =>
        !!document.querySelector('[data-testid="component-preview"] iframe') &&
        !document.querySelector('[data-testid="component-preview"] .cmp-preview-state') &&
        !document.querySelector('[data-testid="component-preview"] [data-preview-state="loading"]'),
      null,
      { timeout: 45000 }
    )
    .then(() => true)
    .catch(() => false);
  if (!ok) throw new Error(`state "${state}": the preview never finished drawing; refusing to write`);
  await pause(900);
}

/** Capture the whole window in each theme; `check` must be visible at the moment of capture. */
async function shot(state, check, themes = THEMES) {
  for (const theme of themes) {
    await setTheme(theme);
    await win.mouse.move(640, 4);
    await pause(300);
    await drawn(`${state} (${theme})`);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

const rail = (name) => win.getByRole('toolbar', { name: 'Panels' }).getByRole('button', { name, exact: true });
const panel = win.locator('.side-panel-view:not([hidden]) .components-panel');
const openTab = async () => {
  if ((await rail('Components').getAttribute('aria-pressed')) !== 'true') await rail('Components').click();
  await panel.waitFor();
  await pause(300);
};
const esc = (s) => s.replace(/[()[\].*+?^$|\\]/g, '\\$&');
/** Open a theme component's card by its name, from a search of the tab, and wait for its preview. */
async function open(name) {
  await openTab();
  await panel.getByRole('searchbox', { name: 'Search components' }).fill(name);
  await pause(400);
  await panel
    .locator('.cmp-group[data-group="theme"] .cmp-card', { has: win.locator('strong', { hasText: new RegExp(`^${esc(name)}$`) }) })
    .first()
    .click();
  await drawn(`open ${name}`);
}
/** Choose an option of the preview's variants, by whichever control offers it: a radio of its group, or its list. */
async function choose(axis, option) {
  const radio = win.locator(`[data-preview-axis="${axis}"] input[type="radio"][value="${option}"]`).first();
  if ((await radio.count()) && (await radio.isVisible())) await radio.check();
  else await win.locator(`select[data-preview-axis="${axis}"]`).first().selectOption(option);
  await drawn(`${axis} ${option}`);
}
/** The preview's size: its fitted width, or the editor's width as it is. */
async function previewSize(actual) {
  const control = win.locator('[data-preview-size]').first();
  if (await control.count()) {
    const radio = control.locator(`input[type="radio"][value="${actual ? 'actual' : 'fit'}"]`);
    const option = control.getByRole('radio', { name: actual ? /actual/i : /fit/i });
    if (await radio.count()) await radio.check();
    else if (await option.count()) await option.click();
    else if ((await control.evaluate((el) => el.tagName)) === 'SELECT') await control.selectOption(actual ? 'actual' : 'fit');
    else await control.locator(`[data-size="${actual ? 'actual' : 'fit'}"]`).click();
  } else await win.locator('.cmp-preview-size select').selectOption(actual ? 'actual' : 'fit');
  await drawn(`size ${actual ? 'actual' : 'fit'}`);
}
const rightPanel = win.locator('.rail-right [data-rail="inspect"]');
async function hideRightPanel() {
  if ((await rightPanel.getAttribute('aria-pressed')) === 'true') await rightPanel.click();
  await win.locator('#dock-panel-inspect').waitFor({ state: 'hidden' });
}

// ---- A business site: Split hero on Home, as the starter places it, and a Contact form on Contact ----
const st = await (async () => {
  await createProject(win, { name: 'Alder & Finch', parentDir: join(WORK, 'sites'), starter: 'business' });
  return snapshot();
})();
const pages = st.site.pageOrder;
const contactPage = pages.find((id) => /contact/i.test(st.pages[id].title)) ?? pages[pages.length - 1];
await apply(
  [{ type: 'node.insert', owner: { kind: 'page', id: contactPage }, parentId: null, componentId: 'contact.form' }],
  'Insert Contact form'
);
await pause(1500);
// Nothing selected on Home, so Insert here goes at the end of the page, as an author who just arrived sees it.
await win.keyboard.press('Escape');
await win.keyboard.press('Escape');
await openInspector(win);
await setTheme('light');

// ---- Laptop: Split hero just opened, then a look tried ----
await open('Split hero');
await shot('hero-open', '[data-testid="component-preview"] iframe', ['light']);
await choose('tone', 'inverse');
await choose('layout', 'media-start');
await choose('proportions', '7-5');
await shot('hero-tried', '[data-testid="component-preview"] iframe');
// The Inspector with what recedes until it is wanted opened, read to its end; then folded again as it was.
const folded = win.locator('#dock-panel-inspect .panel-body.insp .section-head[aria-expanded="false"]');
const opened = [];
while (await folded.count()) {
  const head = folded.first();
  opened.push((await head.textContent())?.trim() ?? '');
  await head.click();
  await pause(150);
}
await win.locator('#dock-panel-inspect .panel-body.insp').evaluate((el) => el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }));
await pause(300);
await shot('hero-inspector-end', '#dock-panel-inspect .panel-body.insp', ['light']);
await win.locator('#dock-panel-inspect .panel-body.insp').evaluate((el) => el.scrollTo({ top: 0, behavior: 'instant' }));
for (const name of opened) {
  const head = win.locator('#dock-panel-inspect .panel-body.insp .section-head[aria-expanded="true"]').filter({ hasText: name }).first();
  if (await head.count()) await head.click();
  await pause(100);
}
await win.locator('#dock-panel-inspect .panel-body.insp').evaluate((el) => el.scrollTo({ top: 0, behavior: 'instant' }));
// At its actual size, scrolling sideways.
await previewSize(true);
await shot('hero-actual', '[data-testid="component-preview"] iframe', ['light']);
await previewSize(false);
// With the right panel hidden: everything to try it and use it is still here.
await hideRightPanel();
await shot('hero-no-inspector', '[data-testid="component-preview"] iframe', ['light']);
await openInspector(win);
// With the AI column in the Inspector's place, the centre at its narrowest: the options row in its compact form.
const aiRail = win.locator('.rail-right [data-rail="ai"]');
if (await aiRail.count()) {
  await aiRail.click();
  await pause(600);
  await drawn('ai column');
  await shot('hero-ai', '[data-testid="component-preview"] .cmp-preview-bar', ['light']);
  if ((await aiRail.getAttribute('aria-pressed')) === 'true') await aiRail.click();
  await pause(300);
  await openInspector(win);
}

// ---- Laptop: Contact form, one axis and a long description ----
await open('Contact form');
await shot('form', '[data-testid="component-preview"] iframe');

// ---- Laptop: one the site doesn't have yet, from the theme's catalogue ----
await openTab();
await panel.getByRole('searchbox', { name: 'Search components' }).fill('');
await pause(300);
const category = panel.locator('.cmp-section-toggle').first();
if ((await category.getAttribute('aria-expanded')) !== 'true') await category.click();
await pause(300);
const catalogue = panel.locator('.cmp-card[data-source="catalog"]').first();
await catalogue.scrollIntoViewIfNeeded();
await catalogue.click();
await drawn('catalogue');
await shot('catalogue', '[data-testid="component-preview"] iframe', ['light']);

// ---- Desktop ----
await win.setViewportSize(DESK);
await pause(600);
await open('Split hero');
await choose('tone', 'inverse');
await choose('layout', 'media-start');
await choose('proportions', '7-5');
await shot('hero-desk', '[data-testid="component-preview"] iframe', ['light']);
await open('Contact form');
await shot('form-desk', '[data-testid="component-preview"] iframe', ['dark']);

// ---- Developer mode, and a design of the author's own made from the hero, compared beside it ----
await win.keyboard.press('Escape');
await pause(300);
await setDeveloperMode(win, true);
const hero = Object.values((await snapshot()).components).find((d) => d.owner === 'theme' && d.componentId === 'hero.split');
if (!hero) throw new Error('the starter did not install Split hero');
await apply([{ type: 'component.fork', definitionId: hero.id }], 'Make Split hero a project component');
await pause(800);
await open('Split hero');
const compare = win.locator('[data-preview-compare]').first();
// Compare with is among the folded ways to a version of one's own: open them first when they are folded.
const ownHead = win.locator('#dock-panel-inspect [data-section="preview-own"] .section-head[aria-expanded="false"]');
if (!(await compare.count()) && (await ownHead.count())) await ownHead.click();
await compare.waitFor({ timeout: 10000 });
if ((await compare.evaluate((el) => el.tagName)) === 'SELECT') {
  const value = await compare.locator('option').nth(1).getAttribute('value');
  await compare.selectOption(value);
} else await compare.locator('input[type="radio"]').nth(1).check();
await drawn('compare');
await shot('hero-compare-desk', '[data-preview-sheet="compare"]', ['light']);
await win.setViewportSize(LAPTOP);
await pause(600);
await drawn('compare laptop');
await shot('hero-compare', '[data-preview-sheet="compare"]', ['light']);
// Compared at actual size, panned to the far end: the captions still say which is which.
await previewSize(true);
await win
  .locator('[data-testid="component-preview"] .cmp-preview-body')
  .evaluate((el) => el.scrollTo({ left: el.scrollWidth, behavior: 'instant' }));
await pause(300);
await shot('hero-compare-actual', '[data-preview-sheet="compare"]', ['light']);
await previewSize(false);
// Compared with the right panel hidden: the bar's second line holds the ways to a version of one's own, Stop comparing
// and where Insert original goes.
await hideRightPanel();
await drawn('compare without the Inspector');
await shot('hero-compare-bare', '[data-preview-sheet="compare"]', ['light']);

await app.close();
cleanup();
const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`theme component preview capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');

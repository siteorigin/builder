// Design capture for the workspace a collection's layout is edited in (#5922): the band over the canvas, the page shown
// with one sample entry, and the Inspector, across the selections an author moves through while designing every post
// while looking at one. A Journal site from the Foundation kit, opened as an author does (Pages, Edit layout), at rest;
// its Title selected on an illustrated story and on a short post with no photo; its Excerpt selected and made
// conditional, on both; the same on a small laptop (1100 × 700); and the Inspector in full for each selection. Opt-in
// only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/collection-layout-workspace.mjs
//
// Runs headless. The layout and its entries come from the kit, and every change goes through the app's own controls.
// Each capture is verified on screen after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `{state}--{theme}.png`.
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { _electron as electron } from 'playwright';
import { createProject, launchEnv } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('collection layout workspace capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT || !isAbsolute(OUT)) throw new Error('DESIGN_CAPTURE_DIR must be an absolute path outside the repository');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-layout-workspace-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const STRIP = '[data-testid="template-strip"]';
const SAMPLE = '[data-testid="template-sample"]';

const app = await electron.launch({ args: ['.'], env: launchEnv(WORK), timeout: 90000 });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: 1440, height: 900 });
const cdp = await win.context().newCDPSession(win);
await win.waitForSelector('.welcome', { timeout: 90000 });
const written = [];
const pause = (ms) => win.waitForTimeout(ms);
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());

/** Capture the whole window in each theme, once `check` holds. */
async function shot(state, check, { themes = BOTH } = {}) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await pause(300);
    await win.mouse.move(2, 2);
    await pause(300);
    const ok = await check();
    if (!ok) throw new Error(`state "${state}" (${theme}) did not render; refusing to write`);
    const vp = win.viewportSize();
    const { data } = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      clip: { x: 0, y: 0, width: vp.width, height: vp.height, scale: 1 }
    });
    const path = join(OUT, `${state}--${theme}.png`);
    writeFileSync(path, Buffer.from(data, 'base64'));
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

// ---- The Journal kit, with its sample photos ----
const frame = await createProject(win, {
  name: 'Fieldwork Journal',
  parentDir: join(WORK, 'sites'),
  starter: 'journal',
  sampleImages: true
});
await pause(1500);
const { state } = await snapshot();
const [collectionId, collection] =
  Object.entries(state.collections).find(([, c]) => c.settings.template && Object.keys(c.entries).length > 2) ?? [];
if (!collectionId) throw new Error('the journal kit has no collection with a layout');
const entries = Object.values(collection.entries).filter((e) => e.draft === false || e.draft === undefined);
// The two samples the issue compares: an illustrated story, and a short post with no photo (both with an excerpt).
const illustrated = entries.find((e) => e.featuredImage && e.excerpt);
const plain =
  entries.find((e) => !e.featuredImage && e.excerpt) ??
  entries
    .filter((e) => e.excerpt && e !== illustrated)
    .sort((a, b) => JSON.stringify(a.body ?? '').length - JSON.stringify(b.body ?? '').length)[0];
if (!illustrated || !plain) throw new Error(`no illustrated and plain pair among ${entries.length} entries`);
// The short post has no photo, as in the issue: taken off through the app's own apply seam.
if (plain.featuredImage) {
  const r = await win.evaluate((op) => window.builder.project.apply({ operations: [op] }, { label: 'No photo on the short post' }), {
    type: 'entry.update',
    collectionId,
    entryId: plain.id,
    featuredImage: null
  });
  if (!r?.ok) throw new Error(`taking the short post's photo off failed: ${JSON.stringify(r?.error)}`);
  await pause(800);
}
// A third post with no excerpt: where a part shown only on posts with one is hidden.
const bare = entries.find((e) => e !== illustrated && e !== plain);
if (!bare) throw new Error('no third post to leave without an excerpt');
{
  const r = await win.evaluate((op) => window.builder.project.apply({ operations: [op] }, { label: 'No excerpt on the third post' }), {
    type: 'entry.update',
    collectionId,
    entryId: bare.id,
    excerpt: null
  });
  if (!r?.ok) throw new Error(`taking the third post's excerpt off failed: ${JSON.stringify(r?.error)}`);
  await pause(800);
}
console.log('collection', collectionId, 'illustrated', illustrated.id, 'plain', plain.id, 'bare', bare.id);

const showPages = async () => {
  if ((await win.locator('.rail [aria-label="Pages"]').getAttribute('aria-pressed')) !== 'true')
    await win.locator('.rail [aria-label="Pages"]').click();
  await pause(300);
};
/** The band has stopped saying an entry is opening, and the page shows the entry's title. */
async function settled(entry) {
  const end = Date.now() + 40000;
  while (
    (await win
      .locator(STRIP)
      .getAttribute('aria-busy')
      .catch(() => 'true')) === 'true'
  ) {
    if (Date.now() > end) throw new Error('the layout never finished opening');
    await pause(200);
  }
  await frame.getByText(entry.title, { exact: true }).first().waitFor({ timeout: 30000 });
  await pause(1200);
}
/** Show the layout with an entry, through whichever picker the workspace offers. */
const focusLost = [];
async function showWith(entry) {
  // As an author does: the picker focused, then a post chosen in it.
  await win.locator(SAMPLE).first().focus();
  await win.locator(SAMPLE).first().selectOption(entry.id);
  await settled(entry);
  // Switching keeps the picker focused, so a keyboard author can go on to the next post from where they were.
  if (!(await win.evaluate((sel) => !!document.activeElement?.matches(sel), SAMPLE))) focusLost.push(entry.id);
}
const clearSelection = async () => {
  await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await win.keyboard.press('Escape');
  await win
    .locator('.ov-chip')
    .waitFor({ state: 'detached', timeout: 4000 })
    .catch(async () => {
      const box = await win.locator('.canvas-scroll').boundingBox();
      await win.mouse.click(box.x + 8, box.y + box.height - 8);
    });
  await pause(400);
};
/** Select the element on the page showing `text`, as a click on the page does, and wait for the Inspector to name it. */
async function selectText(text, name) {
  const heading = () => win.evaluate(() => document.querySelector('.insp-head h3')?.textContent ?? '');
  // A click selects the outermost part not yet selected, and the next goes one level in, as on the page.
  for (let i = 0; i < 6; i++) {
    await frame.getByText(text, { exact: true }).first().dispatchEvent('click');
    await win.locator('.ov-chip').first().waitFor({ timeout: 8000 });
    await pause(600);
    const now = await heading();
    if (now.trim() === name) return pause(600);
    console.log(`click ${i + 1} on "${text.slice(0, 30)}" selected "${now}"`);
  }
  throw new Error(`never selected ${name}`);
}
const inspectorNames = (name) => () =>
  win.evaluate((n) => !!document.querySelector('.insp')?.textContent?.includes(n), name).catch(() => false);

// 1. Opened as an author does, from Pages: the layout shown with the illustrated story, nothing selected.
await showPages();
await win.locator(`[data-testid="edit-layout-${collectionId}"]`).click();
await win.locator(STRIP).waitFor({ timeout: 20000 });
await showWith(illustrated);
// The Inspector open, as an author who has edited anything has it, and the window settled at its size (a nudge, so
// the shell lays out for the viewport rather than the window it launched in).
const inspectorButton = win.locator('[aria-label="Inspector"][aria-pressed]').first();
await inspectorButton.waitFor({ timeout: 10000 });
if ((await inspectorButton.getAttribute('aria-pressed')) !== 'true') await inspectorButton.click();
await win.setViewportSize({ width: 1439, height: 899 });
await pause(400);
await win.setViewportSize({ width: 1440, height: 900 });
await pause(1200);
const settledShell = async () =>
  (await win.locator(STRIP).isVisible()) &&
  (await win.locator('.insp').first().isVisible()) &&
  (await win.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
await shot('rest', settledShell);

// 2. Its Title selected, on the illustrated story, then on the short post.
await selectText(illustrated.title, 'Title');
await shot('title', async () => (await settledShell()) && (await inspectorNames('Title')()));
// Switching the post the layout is shown with keeps the Title selected.
await showWith(plain);
await shot('title-plain', inspectorNames('Title'), { themes: LIGHT });

// 3. The Inspector in full with the Title selected: a tall window, so nothing in it is below the fold.
await win.setViewportSize({ width: 1440, height: 1500 });
await pause(900);
await shot('title-inspector-full', inspectorNames('Title'), { themes: LIGHT });
await win.setViewportSize({ width: 1440, height: 900 });
await pause(900);

// 4. Its Excerpt selected on the short post and made conditional (shown only where the entry has one), then on the
//    illustrated story.
await selectText(plain.excerpt, 'Excerpt');
// Choosing the field alone shows it only where the entry has one (#6854).
await win.locator('[data-testid="entry-field-when"]').selectOption('excerpt');
await pause(1500);
await shot('excerpt-plain', inspectorNames('Excerpt'), { themes: LIGHT });
await clearSelection();
await showWith(illustrated);
await selectText(illustrated.excerpt, 'Excerpt');
await shot('excerpt', inspectorNames('Excerpt'));

// 4b. The post with no excerpt: the Excerpt is hidden there, so it is selected from the layout's map in the Inspector.
await clearSelection();
await showWith(bare);
await win.locator('[data-testid="layout-parts"] button', { hasText: 'Excerpt' }).first().click();
await pause(900);
await shot('excerpt-hidden', inspectorNames('Excerpt'), { themes: LIGHT });
await clearSelection();
await shot('rest-bare', () => win.locator('[data-testid="layout-parts"]').isVisible(), { themes: LIGHT });
await showWith(illustrated);
await selectText(illustrated.excerpt, 'Excerpt');

// 5. The Inspector in full with the Excerpt selected.
await win.setViewportSize({ width: 1440, height: 1500 });
await pause(900);
await shot('excerpt-inspector-full', inspectorNames('Excerpt'), { themes: LIGHT });

// 6. A small laptop (1100 × 700): the Excerpt selected, then nothing selected.
await win.setViewportSize({ width: 1100, height: 700 });
await pause(1200);
await shot('small-excerpt', inspectorNames('Excerpt'));
await clearSelection();
await shot('small-rest', () => win.locator(STRIP).isVisible(), { themes: LIGHT });

// Sample switching changes nothing saved: the project's revision is the same after switching back and forth.
const before = (await snapshot()).revision;
await showWith(plain);
await showWith(illustrated);
const after = (await snapshot()).revision;
if (before !== undefined && before !== after) throw new Error(`switching samples changed the project (${before} → ${after})`);

if (focusLost.length) throw new Error(`switching the post lost the picker's focus (${focusLost.join(', ')})`);
await app.close();
rmSync(WORK, { recursive: true, force: true });
const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
for (const p of written) if (!files.includes(p.split('/').pop())) throw new Error(`missing capture ${p}`);
if (errors.length) console.log('page errors:', errors);
console.log(`collection layout workspace capture: ${written.length} images in ${OUT}`);

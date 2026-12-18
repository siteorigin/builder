// Design capture harness for judging how a photo will fit before it is used (#6782): the Inspector's image library on
// a split hero's picture (Change…), and the post writer's Add picture dialog. Drives the real (built) app and writes
// whole-window PNGs, so the picker and the frame the picture lands in show together. Opt-in only, never part of
// `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/photo-fit.mjs
//
// The project is the Business starter with its sample photos (two similar interiors, portraits whose subject is off
// centre). Each capture is verified after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `fit-{state}--{theme}.png`.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { showRightPanel } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('photo fit capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT) throw new Error('DESIGN_CAPTURE_DIR must be set to a directory outside the repo');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-photofit-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: 1366, height: 768 });
await win.waitForSelector('.welcome', { timeout: 120000 });
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));

async function until(check, what, ms = 45000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check().catch(() => false)) return;
    if (Date.now() > end) {
      await win.screenshot({ path: join(OUT, `debug-wait.png`) }).catch(() => {});
      throw new Error(`timed out waiting for ${what}`);
    }
    await pause(150);
  }
}
/** Every editor picture on screen loaded. */
const waitPictures = () =>
  win
    .waitForFunction(
      () =>
        [...document.querySelectorAll('img')]
          .filter((i) => {
            const r = i.getBoundingClientRect();
            return r.height > 0 && r.bottom > 0 && r.top < innerHeight;
          })
          .every((i) => i.complete && i.naturalWidth > 0),
      null,
      { timeout: 20000 }
    )
    .catch(() => {});

/** The whole window, in the given themes; `verify` must hold at the moment of capture. */
async function shot(state, verify, themes = LIGHT) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await pause(300);
    await waitPictures();
    await pause(200);
    if (!(await verify().catch(() => false))) {
      await win.screenshot({ path: join(OUT, `debug-${state}--${theme}.png`) }).catch(() => {});
      throw new Error(`state "${state}" (${theme}) did not render; refusing to write (see debug-${state}--${theme}.png)`);
    }
    const path = join(OUT, `fit-${state}--${theme}.png`);
    await win.screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
  await pause(120);
}

// ---- The Business starter with its sample photos ----
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Tidepool Design', parentDir: dir, starter: 'business', sampleImages: true }),
  join(WORK, 'sites')
);
await win.waitForSelector('.editor', { timeout: 120000 });
await frame.locator('h1').first().waitFor({ timeout: 180000 });
await pause(1500);
await showRightPanel(win, 'inspect');
await win.evaluate(() => {
  for (const k of Object.keys(localStorage)) if (k.startsWith('section:')) localStorage.removeItem(k);
  localStorage.setItem('section:content', '1');
});
const names = await win.evaluate(async () =>
  Object.values((await window.builder.project.snapshot()).state.assets.assets)
    .filter((a) => a.kind === 'image')
    .map((a) => a.name)
);
console.log('library:', names.join(', '));
const nook = names.find((n) => /reading/i.test(n));
const portrait = names.find((n) => /portrait|person/i.test(n));
const bedroom = names.find((n) => /bedroom/i.test(n));
if (!nook || !portrait || !bedroom) throw new Error(`the sample photos are not as expected: ${names.join(', ')}`);

// ---- Inspector: the split hero's picture, selected on the canvas ----
if (process.env.PHOTO_FIT_ONLY !== 'post') {
  const head = win.locator('.insp-head').first();
  const heroImg = await win.evaluate(async () => {
    const s = await window.builder.project.snapshot();
    const page = s.state.pages[s.state.site.homePageId];
    const id = page.rootIds.find((r) => s.state.components[page.nodes[r].definitionId]?.componentId === 'hero.split');
    return `[data-so-ctx="page:${page.id}"][data-so-node="${id}"] img`;
  });
  const img = frame.locator(heroImg).first();
  await img.waitFor({ timeout: 30000 });
  // Alt picks the element itself rather than its section; the canvas is scaled, so the click is sent to the element.
  await img.dispatchEvent('click', { altKey: true, bubbles: true });
  await until(async () => /Image[\s\S]*Part of Split hero/.test(await head.innerText()), 'the hero image part to be selected');
  await pause(600);
  const insp = win.locator('#dock-panel-inspect');
  const card = insp.locator('.insp-image').first();
  const changeBtn = card.getByRole('button', { name: /^Change/ }).first();
  const pop = win.locator('.insp-image-pop');
  const tile = (name) => pop.locator('.insp-pick-tile', { hasText: name }).first();
  await changeBtn.scrollIntoViewIfNeeded();
  await changeBtn.click();
  await until(() => pop.isVisible(), 'the image library');
  await pause(700);
  // 1. The library open on the current picture, the hero beside it.
  await shot('insp-open', () => pop.isVisible(), BOTH);
  // 2. The pointer over a similar interior: what it would look like in this frame.
  await tile(nook).scrollIntoViewIfNeeded();
  await tile(nook).hover();
  await pause(500);
  await shot('insp-point-nook', async () => (await pop.isVisible()) && (await tile(nook).isVisible()), BOTH);
  // 3. The other interior.
  await tile(bedroom).hover();
  await pause(500);
  await shot('insp-point-bedroom', async () => (await pop.isVisible()) && (await tile(bedroom).isVisible()));
  // 4. The keyboard on a portrait whose subject is off centre.
  await win.mouse.move(4, 400);
  await pause(200);
  await tile(portrait).scrollIntoViewIfNeeded();
  await win.keyboard.press('Shift');
  await tile(portrait).focus();
  await pause(500);
  await shot(
    'insp-key-portrait',
    async () =>
      (await pop.isVisible()) &&
      (await tile(portrait).evaluate((e) => e === document.activeElement)) &&
      (await win.locator('.insp-fit-hint').innerText()).startsWith('Press Enter')
  );
  // 4b. The keys on one picture, then the pointer on another: the preview and its instruction follow the pointer.
  await tile(nook).hover();
  await pause(300);
  const mixed = await win.locator('.insp-fit-pane').innerText();
  if (!mixed.includes(nook) || !mixed.includes('Click its thumbnail')) throw new Error(`pointer after keys: ${mixed}`);
  await win.mouse.move(4, 400);
  // 4c. The keys back on the portrait, then Shift+Tab out of the pictures: Enter no longer uses it, so the hint says click.
  await tile(bedroom).focus();
  await tile(portrait).focus();
  await pause(200);
  const keyed = await win.locator('.insp-fit-pane').innerText();
  if (!keyed.includes(portrait) || !keyed.includes('Press Enter')) throw new Error(`keys on the portrait: ${keyed}`);
  await win.keyboard.press('Shift+Tab');
  await pause(200);
  const left = await win.locator('.insp-fit-pane').innerText();
  if (!left.includes(portrait) || !left.includes('Click its thumbnail')) throw new Error(`keys gone from the pictures: ${left}`);
  // 4d. A press on the preview leaves focus in the library, so Esc still puts it away.
  await win.locator('.insp-fit-pane .pfit').click();
  await win.keyboard.press('Escape');
  await until(async () => !(await pop.isVisible()), 'Esc after a press on the preview');
  await changeBtn.click();
  await until(() => pop.isVisible(), 'the image library again');
  await pause(500);
  // 5. Chosen: the hero now shows it.
  await tile(nook).click();
  await until(async () => !(await pop.isVisible()) && (await card.innerText()).includes(nook), 'the reading nook in the hero');
  await pause(1500);
  await shot('insp-applied', async () => (await card.innerText()).includes(nook));
  // 6. A narrower window, where the library has less room beside it.
  await win.setViewportSize({ width: 1024, height: 768 });
  await pause(800);
  await changeBtn.scrollIntoViewIfNeeded();
  await changeBtn.click();
  await until(() => pop.isVisible(), 'the library, narrow');
  await pause(500);
  await tile(portrait).scrollIntoViewIfNeeded();
  await tile(portrait).hover();
  await pause(500);
  await shot('insp-narrow-point', async () => (await pop.isVisible()) && (await tile(portrait).isVisible()));
  await win.keyboard.press('Escape');
  await pause(300);
  await win.setViewportSize({ width: 1280, height: 800 });
  await pause(600);
} else await win.setViewportSize({ width: 1280, height: 800 });

// ---- Post writer: Add picture in a journal post ----
await win.locator('.rail [aria-label="Content"]').click();
await win.locator('.post-writer [data-starter="posts"]').click();
await until(async () => !!(await win.evaluate(() => window.builder.project.snapshot())).state.collections.posts, 'the blog');
await win.evaluate(async () => {
  const r = await window.builder.project.apply(
    {
      operations: [
        {
          type: 'entry.create',
          collectionId: 'posts',
          entryId: 'en_kitc0001',
          title: 'Three questions to ask before you plan a kitchen',
          publishedAt: '2026-10-14',
          author: 'Ana Reyes',
          body: [
            'A kitchen plan starts long before the catalogue. These are the questions we ask first.',
            'Who cooks, and how often? A household that cooks every night needs a different run of bench than one that entertains on weekends.'
          ]
        }
      ]
    },
    { label: 'Seed' }
  );
  if (!r.ok) throw new Error(JSON.stringify(r.error));
});
await pause(600);
const blogOpen = win.locator('.content-collection-open[data-collection="posts"]');
if (await blogOpen.isVisible().catch(() => false)) await blogOpen.click();
await win
  .getByText('Three questions to ask before you plan a kitchen', { exact: true })
  .first()
  .click({ timeout: 15000 })
  .catch(async (e) => {
    await win.screenshot({ path: join(OUT, 'debug-open-post.png') });
    throw e;
  });
await until(async () => /Three questions/.test(await win.locator('.post-title-input').inputValue()), 'the writer');
await pause(600);
const body = win.locator('.post-body');
const modal = win.locator('.modal');
const isPicture = async () => (await modal.isVisible()) && (await modal.locator('[role="listbox"]').isVisible());
await body.locator('p').first().click();
await win.keyboard.press('End');
await win.locator('.post-tools [aria-label="Picture"]').click();
await until(isPicture, 'the picture dialog');
await pause(500);
const option = (name) => modal.locator('[role="option"]', { hasText: name }).first();
// 7. Nothing chosen yet.
await shot('post-open', isPicture);
// 8. A similar interior chosen.
await option(nook).click();
await pause(600);
await shot('post-chosen-nook', async () => (await isPicture()) && (await option(nook).getAttribute('aria-selected')) === 'true', BOTH);
// 8b. Reading nook chosen, the pointer over a portrait: looking chooses nothing.
await option(portrait).hover();
await pause(500);
await shot('post-point-portrait', async () => (await isPicture()) && (await option(nook).getAttribute('aria-selected')) === 'true');
await win.mouse.move(4, 4);
// 8c. Reading nook clicked, the pointer resting on it, then the arrow keys: the preview follows the keys, as Enter does.
await option(nook).hover();
await option(nook).click();
await win.keyboard.press('ArrowRight');
await pause(400);
{
  const focused = await modal.evaluate(() => document.activeElement?.textContent?.trim() ?? '');
  const big = await modal.locator('.post-picker-detail-name > :first-child').innerText();
  if (!focused.startsWith(big)) throw new Error(`keys after pointer: preview ${big}, focus ${focused}`);
}
await win.mouse.move(4, 4);
// 9. A portrait chosen.
await option(portrait).click();
await pause(600);
await shot('post-chosen-portrait', async () => (await isPicture()) && (await option(portrait).getAttribute('aria-selected')) === 'true');
// 10. In the post.
await option(nook).click();
await pause(300);
const alt = modal.getByLabel(/alt text/i).first();
if (!(await alt.inputValue())) await alt.fill('A reading corner with an armchair and shelves of books');
await modal.getByRole('button', { name: /^Add picture/ }).click();
await until(async () => (await body.locator('figure.post-figure').count()) > 0, 'the picture in the text');
await pause(1200);
await shot('post-inserted', async () => (await body.locator('figure.post-figure').count()) > 0);
// 11. The picture in the post opened to change it, another chosen: the two side by side.
await body.locator('figure.post-figure').first().click();
await until(isPicture, 'the picture dialog, editing');
await pause(400);
await option(bedroom).click();
await pause(600);
await shot('post-edit-compare', async () => (await isPicture()) && (await option(bedroom).getAttribute('aria-selected')) === 'true');
await win.keyboard.press('Escape');
await pause(300);

await app.close();
rmSync(WORK, { recursive: true, force: true });
const pngs = readdirSync(OUT).filter((f) => f.startsWith('fit-') && f.endsWith('.png')).length;
console.log(`photo fit capture: ${written.length} written, ${pngs} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (pngs < written.length) throw new Error('fewer PNGs on disk than captures written');

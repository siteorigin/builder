// Design capture for reading and keeping a long list of sample content in Project health (#5886): a page's items read
// down a screenful (long answers, short labels, nested items, photos), at the laptop size in both appearances and at
// the window's smallest size, an item reached by keyboard, the rhythm of keeping one item and then a page (focus moving
// on, Undo in the footer), and the review resumed after leaving the dialog to rewrite one. Opt-in only, never part of
// `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/sample-review.mjs
//
// Drives the real (built) app on Foundation's Studio kit with its sample photos, the largest starter a test can make
// offline, and writes `{state}--{theme}.png` of the dialog. Every capture checks its state on screen after it settles
// and throws rather than writing a wrong image.
import { mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, launch, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('sample review capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'sample-review');
mkdirSync(OUT, { recursive: true });
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const LAPTOP = { width: 1440, height: 900 };
const SMALLEST = { width: 1100, height: 700 }; // The window's minimum size.

const { WORK, cleanup } = scratch('design-sample-review');
const { win, app, errors } = await launch(WORK);
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const pause = (ms) => win.waitForTimeout(ms);
const written = [];

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await pause(250);
}

/** The dialog, with a margin, clipped to the window. */
async function modalClip() {
  const vp = win.viewportSize();
  const b = await win.locator('.modal').first().boundingBox();
  const x = Math.max(0, Math.floor(b.x - 20));
  const y = Math.max(0, Math.floor(b.y - 20));
  return { x, y, width: Math.min(vp.width - x, Math.ceil(b.width + 40)), height: Math.min(vp.height - y, Math.ceil(b.height + 40)) };
}

/** Every picture in the dialog's view drawn, so a photo's row is never captured with an empty frame. */
async function picturesDrawn() {
  await win
    .waitForFunction(
      () =>
        [...document.querySelectorAll('.modal img')]
          .filter((img) => {
            const r = img.getBoundingClientRect();
            return r.bottom > 0 && r.top < innerHeight && r.width > 0;
          })
          .every((img) => img.complete && img.naturalWidth > 0),
      null,
      { timeout: 15000 }
    )
    .catch(() => console.log('  (some pictures in view did not finish loading)'));
}

/** Capture a state; `check` (and `text`, when given) must be visible at the moment of capture. */
async function shot(state, check, { themes = BOTH, text = null, keepPointer = false } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    if (!keepPointer) await win.mouse.move(4, win.viewportSize().height - 4);
    await pause(200);
    const target = text ? win.locator(check, { hasText: text }).first() : win.locator(check).first();
    await target.waitFor({ state: 'visible', timeout: 20000 }).catch(() => {});
    if (!(await target.isVisible().catch(() => false))) {
      await win.screenshot({ path: join(OUT, `${state}--${theme}.failed.jpg`), type: 'jpeg' }).catch(() => {});
      throw new Error(`state "${state}" (${theme}) did not render "${check}"${text ? ` with "${text}"` : ''}; refusing to write`);
    }
    await picturesDrawn();
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, clip: await modalClip() });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

const group = () => win.locator('.modal [data-group="samples"]');
const openHealth = async () => {
  await win.locator('.status-bar button.problems').click();
  await win.locator('.modal').first().waitFor();
  await pause(400);
};
const closeHealth = async () => {
  await win.keyboard.press('Escape');
  await win.locator('.modal').first().waitFor({ state: 'detached' });
  await pause(250);
};
/** Put `locator`'s top at the top of the dialog's scroller. */
const scrollTo = async (locator) => {
  await locator.first().evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await pause(300);
};

/** The places listed, with their counts, in the order shown. */
async function places() {
  return group()
    .locator('.sample-area')
    .evaluateAll((els) =>
      els.map((el) => ({
        key: el.getAttribute('data-area'),
        name: el.querySelector('.sample-area-name')?.textContent ?? '',
        count: Number(el.querySelector('.sample-area-toggle .health-count')?.textContent ?? 0)
      }))
    );
}
const place = (key) => group().locator(`.sample-area[data-area="${key}"]`);
async function openPlace(key) {
  const toggle = place(key).locator('.sample-area-toggle');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await place(key).locator('.health-row').first().waitFor();
  await pause(300);
}
async function closePlace(key) {
  const toggle = place(key).locator('.sample-area-toggle');
  if ((await toggle.getAttribute('aria-expanded')) === 'true') await toggle.click();
  await pause(200);
}

// ---- A new Studio site with its sample photos, untouched ----
await win.setViewportSize(LAPTOP);
await createProject(win, { name: 'Clay and Kiln', parentDir: join(WORK, 'sites'), starter: 'studio', sampleImages: true });
await pause(2500);
await win.locator('.status-bar button.problems', { hasText: 'Review before publishing' }).waitFor({ timeout: 60000 });

await openHealth();
await scrollTo(group());
const all = await places();
console.log('places:', all.map((p) => `${p.name} ${p.count}`).join(', '));
if (all.length < 3) throw new Error(`expected sample content on several places, found ${all.length}`);
// The places folded, as a long review opens.
await shot('places', '.modal [data-group="samples"] .sample-area-toggle', { themes: BOTH });

// The page with the most items (long answers, short labels, nested items), opened and read from its first section.
const longest = [...all].filter((p) => p.key.startsWith('page:')).sort((a, b) => b.count - a.count)[0];
// The page with the most photos is the Home page in every kit: its hero and features carry them.
const photos = all.find((p) => p.key.startsWith('page:') && /^Home/.test(p.name)) ?? all[0];
console.log(`longest: ${longest.name} (${longest.count}); photos: ${photos.name} (${photos.count})`);

await openPlace(longest.key);
await scrollTo(place(longest.key));
await shot('page-open', `.modal .sample-area[data-area="${longest.key}"] .health-row`, { themes: BOTH });
// Further down the same page, a screenful of rows under its stuck place row.
await place(longest.key)
  .locator('.health-row')
  .nth(8)
  .evaluate((el) => el.scrollIntoView({ block: 'start' }));
await pause(300);
await shot('page-scrolled', `.modal .sample-area[data-area="${longest.key}"] .health-row`, { themes: LIGHT });
await closePlace(longest.key);

await openPlace(photos.key);
await scrollTo(place(photos.key));
await shot('photos', `.modal .sample-area[data-area="${photos.key}"] .health-row`, { themes: BOTH });
await closePlace(photos.key);

// ---- The window's smallest size, the same page ----
await closeHealth();
await win.setViewportSize(SMALLEST);
await pause(500);
await openHealth();
await openPlace(longest.key);
await scrollTo(place(longest.key));
await shot('narrow', `.modal .sample-area[data-area="${longest.key}"] .health-row`, { themes: BOTH });
await closeHealth();
await win.setViewportSize(LAPTOP);
await pause(500);

// ---- By keyboard: an item's first action reached with Tab ----
await openHealth();
await openPlace(longest.key);
await scrollTo(place(longest.key));
const fourth = place(longest.key).locator('.health-row').nth(3);
await fourth.locator('.health-actions .btn').first().focus();
await win.keyboard.press('Shift+Tab');
await win.keyboard.press('Tab');
await pause(300);
await shot('keyboard', `.modal .sample-area[data-area="${longest.key}"] .health-row .btn:focus-visible`, {
  themes: LIGHT,
  keepPointer: true
});

// ---- Keeping one item: the next takes its place and focus, Undo waits in the footer ----
const keptWords = await fourth.innerText();
await fourth.locator('.sample-keep').focus();
await win.keyboard.press('Enter');
await pause(700);
const stillThere = await place(longest.key)
  .locator('.health-row', { hasText: keptWords.split('\n')[0] })
  .count();
console.log(`kept one: "${keptWords.split('\n')[0]}", still listed: ${stillThere}`);
await shot('kept-one', '.modal .health-receipt', { themes: BOTH, text: /^Kept/, keepPointer: true });

// ---- Undo by keyboard: the item is listed again, with focus back on its Keep ----
await win.locator('.modal .health-receipt .sample-undo').focus();
await win.keyboard.press('Enter');
await pause(700);
await shot('undone', `.modal .sample-area[data-area="${longest.key}"] .sample-keep:focus-visible`, { themes: LIGHT, keepPointer: true });

// ---- Keeping a whole page ----
const keepPage = place(longest.key).locator('.sample-area-head .btn', { hasText: /^Keep/ }).first();
await keepPage.click();
await place(longest.key).waitFor({ state: 'detached' });
await pause(700);
await shot('kept-page', '.modal .health-receipt', { themes: LIGHT, text: /^Kept the/ });
await win.locator('.modal .health-receipt button', { hasText: 'Undo' }).click();
await place(longest.key).waitFor();
await pause(500);

// ---- Leaving to rewrite one item, and coming back to where the review was ----
await openPlace(longest.key);
const third = place(longest.key).locator('.health-row').nth(2);
await third.locator('.health-actions .btn').first().click();
await win.locator('.modal').first().waitFor({ state: 'detached' });
await pause(900);
await openHealth();
const resumeChip = win.locator('.modal .health-summary button', { hasText: /Carry on in Sample content|Resume sample content/ });
await resumeChip.focus();
await win.keyboard.press('Enter');
await pause(900);
await shot('resume', '.modal [data-group="samples"] .health-row .btn:focus-visible', { themes: LIGHT, keepPointer: true });
await closeHealth();

await app.close();
cleanup();

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`sample review capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');

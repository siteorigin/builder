// Design capture for Site styles → Colors → Make a palette from brand (#6762): the moods compared, and on a site with
// light and dark colors, the two palettes judged together, from either view, beside a dark palette changed by hand.
// Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/brand-palettes.mjs
//
// Drives the real (built) app with a populated business project and writes `{state}--{theme}.png`: the dock alone at
// 2x, scrolled to the state. Every capture is checked on screen after it settles, and a state that did not render
// throws instead of writing a wrong image.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { showStylesSection } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('brand palettes capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'brand-palettes');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-brand-palettes-')));
const THEMES = ['light', 'dark'];
const PANEL = '#dock-panel-styles';
const SCROLLER = `${PANEL} .ss-section:not([hidden]) > .panel-body`;
const SCHEMES = `${PANEL} .ss-schemes`;
const FOLD = `${PANEL} [data-testid="ss-harmony-fold"]`;
const HARMONY = `${PANEL} .ss-harmony`;
const HEIGHT = 1300;

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: 1440, height: HEIGHT });
const cdp = await win.context().newCDPSession(win);
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];

const setTheme = async (theme) => {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
};

/** Scroll the panel so `sel` sits `offset` pixels below its top edge. */
const scrollToEl = async (sel, offset) => {
  const top = await win.evaluate(
    ([s, scr, o]) => {
      const el = document.querySelector(s);
      if (!el) throw new Error(`nothing matches ${s}`);
      const box = document.querySelector(scr);
      return el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - o;
    },
    [sel, SCROLLER, offset]
  );
  await win.evaluate(([scr, t]) => (document.querySelector(scr).scrollTop = t), [SCROLLER, top]);
};

/** Capture the dock per theme, scrolled to `at`, once `check` is on screen. */
async function shot(state, check, { themes = THEMES, at = FOLD, offset = 40, scroll = true } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    if (scroll) await scrollToEl(at, offset);
    await win.mouse.move(2, 450);
    await pause(250);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    const b = await win.locator('.dock').boundingBox();
    const { data } = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      clip: { x: b.x, y: b.y, width: b.width, height: b.height, scale: 1 }
    });
    writeFileSync(path, Buffer.from(data, 'base64'));
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

const apply = async (operations, label) => {
  const r = await win.evaluate(([ops, l]) => window.builder.project.apply({ operations: ops }, { label: l }), [operations, label]);
  if (!r?.ok) throw new Error(`could not apply "${label}": ${JSON.stringify(r?.error)}`);
  await pause(900);
};
const radio = (within, label) => win.locator(`${within} [role="radio"]`, { hasText: new RegExp(`^\\s*${label}\\s*$`) }).first();
const chooseIn = async (within, label) => {
  const option = radio(within, label);
  await option.waitFor();
  if ((await option.getAttribute('aria-checked')) !== 'true') await option.click();
  await pause(900);
};
/** A mood, by its card (data-mood) or by the word that names it. */
const chooseMood = async (mood, name) => {
  const card = win.locator(`${HARMONY} [data-mood="${mood}"]`);
  if (await card.count()) await card.first().click();
  else
    await win
      .locator(`${HARMONY} :is(button, [role="radio"])`, { hasText: new RegExp(`^\\s*${name}\\s*$`) })
      .first()
      .click();
  await pause(500);
};
const openFold = async () => {
  const closed = win.locator(`${FOLD}:not([open]) > summary`);
  if (await closed.count()) await closed.click();
  await win.locator(HARMONY).waitFor();
  await pause(300);
};

// ---- A populated business site, open in the editor, at Site styles → Colors ----
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Fieldwork Interiors', parentDir: dir, starter: 'business', sampleImages: true }),
  join(WORK, 'sites')
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 120000 });
await pause(1500);
await apply([{ type: 'token.set', tokenId: 'color.brand', value: '#1f5a4c' }], 'Design capture: brand');
await showStylesSection(win, 'tok-color');
await pause(500);
await openFold();

// ---- One palette: the moods, and the one chosen ----
await shot('single', HARMONY);
await chooseMood('warm', 'Warm');
await shot('single-warm', HARMONY);

// ---- A pale brand only dark grounds carry: every mood is a dark page ----
await apply([{ type: 'token.set', tokenId: 'color.brand', value: '#f4d35e' }], 'Design capture: pale brand');
await shot('dark-page', HARMONY, { themes: ['light'] });
// ---- A mid-tone brand no page carries as it is: the brand moved, and why (only when the theme makes it move) ----
await apply([{ type: 'token.set', tokenId: 'color.brand', value: '#747474' }], 'Design capture: mid-tone brand');
if (await win.locator(`${HARMONY} .ss-harmony-adjusted`).count())
  await shot('adjusted', `${HARMONY} .ss-harmony-adjusted`, { themes: ['light'] });
else console.log('adjusted: this theme carries #747474 as it is; no adjusted state to capture');
await apply([{ type: 'token.set', tokenId: 'color.brand', value: '#1f5a4c' }], 'Design capture: brand again');

// ---- Light and dark, chosen by the device: the maker from the light view ----
await chooseIn(SCHEMES, 'Light and dark');
await openFold();
await chooseMood('tinted', 'Tinted');
await shot('dual-light', HARMONY);

// ---- The same maker from the dark view, as the issue found it ----
await chooseIn(SCHEMES, 'Dark colors');
await openFold();
await shot('dual-dark', HARMONY);
await shot('dual-dark-top', SCHEMES, { at: SCHEMES, offset: 20, themes: ['light'] });
// The way in from the dark palette's switch, where a remake used to be its own button.
{
  const link = win.locator(`${SCHEMES} .link-btn`, { hasText: 'Make a palette from brand' });
  if (await link.count()) {
    await link.first().click();
    await pause(700);
    const on = await win.locator(`${HARMONY} .ss-harmony-scope [aria-checked="true"]`).first().textContent();
    if (!/Dark colors/.test(on ?? '')) throw new Error(`the remake link opened the maker on "${on}", not Dark colors`);
  }
}

// ---- A dark palette changed by hand: what the next step replaces ----
await apply(
  [
    { type: 'token.set', tokenId: 'color.brand', value: '#e0b84a', scheme: 'dark' },
    { type: 'token.set', tokenId: 'color.surface-alt', value: '#2a2418', scheme: 'dark' }
  ],
  'Design capture: dark changed by hand'
);
await openFold();
await shot('dual-dark-edited', HARMONY);
if (await radio(HARMONY, 'Both').count()) {
  await chooseIn(HARMONY, 'Both');
  await shot('dual-both-edited', HARMONY, { themes: ['light'] });
}
await chooseIn(SCHEMES, 'Light colors');
await openFold();
await shot('dual-light-edited', HARMONY, { themes: ['light'] });

// ---- The issue's own window height: where the remake link lands ----
await chooseIn(SCHEMES, 'Dark colors');
await win.setViewportSize({ width: 1440, height: 900 });
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
await pause(400);
await scrollToEl(SCHEMES, 20);
await win.locator(`${SCHEMES} .link-btn`, { hasText: 'Make a palette from brand' }).first().click();
await pause(800);
await shot('landing-900', `${HARMONY} .ss-harmony-scope`, { themes: ['light'], scroll: false });
await win.setViewportSize({ width: 1440, height: HEIGHT });
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
await chooseIn(SCHEMES, 'Light colors');
await pause(400);

// ---- The narrowest dock ----
await win.evaluate(() => document.activeElement?.blur());
const resizer = win.locator('.seam.right .resizer');
const box = await resizer.boundingBox();
if (box) {
  await win.mouse.move(box.x + box.width / 2, box.y + 200);
  await win.mouse.down();
  await win.mouse.move(box.x + 200, box.y + 200, { steps: 6 });
  await win.mouse.up();
  await pause(500);
}
await shot('narrow', HARMONY, { themes: ['light'] });

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`brand palettes capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');

// Design capture for Import design tokens (TokenImport.tsx, with the review it shares with saved styles in
// PresetReview.tsx), #5914. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/token-import.mjs
//
// Drives the real (built) app on a populated business site at a laptop's 1100 × 700, answers the file chooser with
// the unit tests' 20-variable Figma export (tests/unit/helpers/figma-variables.ts) or a tiny DTCG palette with a
// companion dark file, and writes `{state}--{theme}.png`: `-first` is the window as it first shows the review (2x),
// `-full` is the whole dialog at the height its content needs (1x), so the review can be judged as one picture.
// Every capture is checked on screen after it settles, and a state that did not render throws instead of writing a
// wrong image. `metrics.json` records each review's content height against the room it has.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answerChoosers, showStylesSection } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('token import capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'token-import');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-tokens-')));
const W = 1100;
const H = 700;

// ---- The files the chooser answers with ----
const { FILE } = await import('../../unit/helpers/figma-variables.ts');
const FIGMA = join(WORK, 'design-system.json');
writeFileSync(FIGMA, JSON.stringify(FILE));
// A tiny palette as a DTCG file: four of the theme's colors, one of the author's own and a spacing step, and a dark
// file that gives all but the highlight a dark value, plus one path the light file doesn't have.
const DTCG = join(WORK, 'palette.tokens.json');
writeFileSync(
  DTCG,
  JSON.stringify({
    color: {
      $type: 'color',
      brand: { $value: '#0f766e' },
      background: { $value: '#fffdf8' },
      text: { $value: '#1c1917' },
      accent: { $value: '#c2410c' },
      highlight: { $value: '#fde68a' }
    },
    spacing: { $type: 'dimension', md: { $value: { value: 20, unit: 'px' } } }
  })
);
const DTCG_DARK = join(WORK, 'palette.dark.tokens.json');
writeFileSync(
  DTCG_DARK,
  JSON.stringify({
    color: {
      $type: 'color',
      brand: { $value: '#5eead4' },
      background: { $value: '#1c1917' },
      text: { $value: '#f5f5f4' },
      accent: { $value: '#fb923c' },
      border: { $value: '#44403c' }
    }
  })
);

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: W, height: H });
const cdp = await win.context().newCDPSession(win);
const metricsAt = (height, scale) =>
  cdp.send('Emulation.setDeviceMetricsOverride', { width: W, height, deviceScaleFactor: scale, mobile: false });
await metricsAt(H, 2);
await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const metrics = {};

const setTheme = async (theme) => {
  await win.emulateMedia({ colorScheme: theme });
  await pause(300);
};
const MODAL = '.modal:has([data-testid="token-import"], [data-testid="saved-styles"])';
const BODY = `${MODAL} .modal-body`;

/** The review's content against the room the dialog gives it, at the laptop size. */
const measure = (state) =>
  win.evaluate(
    ([sel, s]) => {
      const b = document.querySelector(sel);
      return { state: s, content: b.scrollHeight, room: b.clientHeight };
    },
    [BODY, state]
  );

/**
 * Capture `state` per theme. `first`: the window at the laptop size, scrolled to the top, at 2x. `full`: the dialog
 * alone, the window made as tall as its content needs, at 1x. `check` must be visible at the moment of capture.
 */
async function shot(state, check, { themes = ['light', 'dark'], full = false } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    await win.mouse.move(2, 2);
    await win.evaluate((sel) => (document.querySelector(sel).scrollTop = 0), BODY);
    if (full) {
      const extra = await win.evaluate(
        ([m, b]) => {
          const modal = document.querySelector(m);
          const body = document.querySelector(b);
          return modal.getBoundingClientRect().height - body.clientHeight + body.scrollHeight;
        },
        [MODAL, BODY]
      );
      // Room for a notice's band too (a toast shortens the dialog to stay clear of it).
      await metricsAt(Math.ceil(extra) + 320, 1);
    }
    await pause(400);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    if (full) {
      const clipped = await win.evaluate((b) => {
        const body = document.querySelector(b);
        return body.scrollHeight - body.clientHeight;
      }, BODY);
      if (clipped > 2) throw new Error(`state "${state}" (${theme}) still scrolls by ${clipped}px; refusing to write a cut-off dialog`);
    }
    const path = join(OUT, `${state}--${theme}.png`);
    const b = full
      ? await win.locator(MODAL).boundingBox()
      : { x: 0, y: 0, ...(await win.evaluate(() => ({ width: innerWidth, height: innerHeight }))) };
    const { data } = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      clip: { x: b.x, y: b.y, width: b.width, height: b.height, scale: 1 }
    });
    writeFileSync(path, Buffer.from(data, 'base64'));
    written.push(path);
    console.log('wrote', path);
    if (full) await metricsAt(H, 2);
  }
  await setTheme('light');
}

const dialog = win.locator('[data-testid="token-import"]');
const review = win.locator('[data-testid="token-import-review"]');
/** Choose `path` from Basics' Import tokens and wait for its review. */
const importFile = async (path) => {
  await answerChoosers(app, [{ dialog: 'open', paths: [path] }]);
  await win.locator('[data-token-import-open]').click();
  await dialog.waitFor();
};
const pickFigma = async ({ collection, mode, dark }) => {
  if (collection) await win.locator('[data-token-import-collection]').selectOption({ label: collection });
  if (mode) await win.locator('[data-token-import-mode]').selectOption({ label: mode });
  if (dark) await win.locator('[data-token-import-dark-mode]').selectOption({ label: dark });
  await pause(600);
  await review.waitFor();
};
const closeDialog = async () => {
  await win.keyboard.press('Escape');
  await win.locator(MODAL).waitFor({ state: 'detached' });
  await pause(200);
};

// ---- A populated business site, open in the editor, Site styles' Basics showing ----
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'The Monday Loaf', parentDir: dir, starter: 'business', sampleImages: false }),
  join(WORK, 'sites')
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 120000 });
await pause(1500);
await showStylesSection(win, 'tok-basics');
await win.locator('[data-token-import-open]').waitFor();
await pause(400);

// ---- The issue's import: the Figma export's Theme collection, Light for the site, Dark for the dark palette ----
await importFile(FIGMA);
await pickFigma({ collection: 'Theme (20 variables)', mode: 'Light', dark: 'Dark' });
metrics['figma'] = await measure('figma');
await shot('figma-first', '[data-testid="token-import-review"]');
await shot('figma-full', '[data-testid="token-import-review"]', { full: true });

// ---- The author switches modes: no dark palette, then Dark as the site's own with Light for the dark palette ----
await pickFigma({ dark: 'None' });
metrics['figma-nodark'] = await measure('figma-nodark');
await shot('figma-nodark-full', '[data-testid="token-import-review"]', { themes: ['light'], full: true });
await pickFigma({ mode: 'Dark', dark: 'Light' });
metrics['figma-darkmain'] = await measure('figma-darkmain');
await shot('figma-darkmain-first', '[data-testid="token-import-review"]', { themes: ['light'] });
await closeDialog();

// ---- A tiny DTCG palette with its companion dark file ----
await importFile(DTCG);
await review.waitFor();
await answerChoosers(app, [{ dialog: 'open', paths: [DTCG_DARK] }]);
await win.locator('[data-token-import-dark]').click();
await win.locator('[data-token-import-dark-report]').waitFor();
await pause(600);
await review.waitFor();
metrics['dtcg'] = await measure('dtcg');
// A tokens file this small is reviewed on one screen at the laptop size, with nothing to scroll (#5914).
if (metrics['dtcg'].content > metrics['dtcg'].room + 2)
  throw new Error(`The small DTCG review scrolls: ${metrics['dtcg'].content}px of content in ${metrics['dtcg'].room}px`);
await shot('dtcg-first', '[data-testid="token-import-review"]');
await shot('dtcg-full', '[data-testid="token-import-review"]', { themes: ['light'], full: true });
await closeDialog();

// ---- The same review where saved styles show it: styles saved, then offered back after the site moved on ----
const change = async (operations, label) => {
  const r = await win.evaluate(([ops, l]) => window.builder.project.apply({ operations: ops }, { label: l }), [operations, label]);
  if (!r?.ok) throw new Error(`could not apply "${label}": ${JSON.stringify(r?.error)}`);
  await pause(900);
};
await change(
  [
    { type: 'token.set', tokenId: 'color.brand', value: '#7c3aed' },
    { type: 'token.set', tokenId: 'color.accent', value: '#db2777' },
    { type: 'token.set', tokenId: 'font.body', value: "'Inter', sans-serif" },
    { type: 'token.set', tokenId: 'space.md', value: '20px' },
    { type: 'token.setColorScheme', mode: 'system' },
    { type: 'token.set', tokenId: 'color.brand', value: '#c4b5fd', scheme: 'dark' }
  ],
  'Violet styles'
);
await win.locator('[data-saved-styles-open]').click();
const saved = win.locator('[data-testid="saved-styles"]');
await saved.waitFor();
await win.locator('[data-saved-style-name]').fill('Violet');
await win.locator('[data-saved-style-save]').click();
await saved.locator('[data-saved-style="Violet"]').waitFor();
await closeDialog();
await change(
  [
    { type: 'token.set', tokenId: 'color.brand', value: '#0f766e' },
    { type: 'token.set', tokenId: 'font.body', value: "'Georgia', serif" },
    { type: 'token.setColorScheme', mode: 'single' }
  ],
  'Teal styles'
);
await win.locator('[data-saved-styles-open]').click();
await saved.waitFor();
await saved
  .locator('[data-saved-style="Violet"]')
  .getByRole('button', { name: /^Violet/ })
  .click();
await win.locator('[data-testid="saved-style-review"]').waitFor();
await pause(600);
metrics['saved'] = await measure('saved');
await shot('saved-review-full', '[data-testid="saved-style-review"]', { themes: ['light'], full: true });
await closeDialog();

writeFileSync(join(OUT, 'metrics.json'), JSON.stringify(metrics, null, 2));
console.log(JSON.stringify(metrics));
if (errors.length) console.log('page errors:', errors);
await app.close();
rmSync(WORK, { recursive: true, force: true });
console.log(`done: ${written.length} captures in ${OUT}`);

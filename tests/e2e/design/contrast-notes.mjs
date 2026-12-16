// Design capture for the contrast notes in Site styles (ContrastNotes.tsx): the warning on the colour in Colors
// that owns a fix, the fix in that colour's picker, the "Contrast where it is used" list in the picker's fold
// (#6742), and the brand colour's own block in Basics. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/contrast-notes.mjs
//
// Drives the real (built) app with a populated business project, seeds colours through the same
// project:apply channel the editor uses, and writes `{state}--{theme}.png`: the dock alone at 2x, scrolled
// to the state. Every capture is checked on screen after it settles, and a state that did not render
// throws instead of writing a wrong image.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { showRightPanel, showStylesSection } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('contrast notes capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'contrast-notes');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-contrast-')));
const THEMES = ['light', 'dark'];
const PANEL = '#dock-panel-styles';
const SCROLLER = `${PANEL} .panel-body`;
const row = (id) => `${PANEL} .ss-color-row[data-token-id="${id}"]`;
const POP = '.color-pop';

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: 1440, height: 900 });
// Captures at 2x, so 12px notes and swatch edges are legible to a reviewer.
const cdp = await win.context().newCDPSession(win);
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];

const setTheme = async (theme) => {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
};

/** Scroll the panel so `sel` sits `offset` pixels below its top edge, clear of the sticky header. */
const scrollToEl = async (sel, offset = 150) => {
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

/** Capture `state` per theme: the dock alone (with an open picker, the two together), scrolled so `at` sits under the sticky header. */
async function shot(state, check, { themes = THEMES, at, offset = 150, keepFocus = false, pop = false } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    if (at) await scrollToEl(at, offset);
    if (!keepFocus) await win.mouse.move(2, 450);
    await pause(200);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    const dock = await win.locator('.dock').boundingBox();
    const card = pop ? await win.locator(POP).boundingBox() : null;
    const b = card
      ? (({ x, y, r, btm }) => ({ x, y, width: r - x, height: btm - y }))({
          x: Math.min(dock.x, card.x),
          y: Math.min(dock.y, card.y),
          r: Math.max(dock.x + dock.width, card.x + card.width),
          btm: Math.max(dock.y + dock.height, card.y + card.height)
        })
      : dock;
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

const apply = (operations, label) =>
  win.evaluate(([ops, l]) => window.builder.project.apply({ operations: ops }, { label: l }), [operations, label]);
const mustApply = async (operations, label) => {
  const r = await apply(operations, label);
  if (!r?.ok) throw new Error(`could not apply "${label}": ${JSON.stringify(r?.error)}`);
  await pause(900);
};
const reset = (ids) =>
  apply(
    ids.map((tokenId) => ({ type: 'token.set', tokenId, value: null })),
    'Design capture: reset'
  );

/** Open a colour's picker from its row in Colors, as a person does. */
const openPick = async (id) => {
  await showStylesSection(win, 'tok-color');
  await scrollToEl(row(id), 130);
  await win.locator(`${row(id)} [data-color-pick]`).click();
  await win.locator(POP).waitFor();
  await pause(300);
};
const closePick = async () => {
  await win.keyboard.press('Escape');
  await win.locator(POP).waitFor({ state: 'detached' });
};
/** Open the picker's fold: contrast, with samples and ratios, and where the colour is used. */
const openFold = async () => {
  await win.locator(`${POP} .ss-pick-fold > summary`).click();
  await pause(300);
};
/** A colour that owns no fix says nothing about contrast, in its row or its picker. */
const quiet = async (id) => {
  if (await win.locator(`${row(id)} .ss-color-warn`).count()) throw new Error(`${id} carries a warning it does not own`);
  await openPick(id);
  if (await win.locator(`${POP} .ss-pick-contrast`).count()) throw new Error(`${id}'s picker repeats a problem it does not own`);
};

// ---- A populated business site, open in the editor, Site styles showing every section ----
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: false }),
  join(WORK, 'sites')
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 120000 });
await pause(1500);
await showRightPanel(win, 'styles');
await pause(600);

// ---- 1. A brand colour the button text cannot be read on: the brand block in Basics, then Colors ----
await mustApply([{ type: 'token.set', tokenId: 'color.brand', value: '#f4d35e' }], 'Design capture: low contrast brand');
await showStylesSection(win, 'tok-basics');
await shot('brand-block', `${PANEL} .ss-contrast .ss-pair.fail`, { at: `${PANEL} .ss-contrast`, offset: 230 });
await showStylesSection(win, 'tok-color');
// The summary at the top, and one warning, on Brand: the colour whose shade fixes it.
await shot('summary', `${PANEL} .ss-palette-contrast .ss-verdict.fail`, { at: `${PANEL} .ss-schemes`, offset: 60 });
await shot('brand-row', `${row('color.brand')} .ss-color-warn`, { at: row('color.brand'), offset: 130 });
await openPick('color.brand');
await shot('brand-pick', `${POP} .ss-pick-contrast .ss-contrast-fix`, { pop: true, keepFocus: true });
await closePick();
// Text on brand color is part of the problem, and says nothing about it: the fix is Brand's.
await quiet('color.on-brand');
await shot('on-brand-pick', `${POP} .ss-pick-foot`, { pop: true, keepFocus: true, themes: ['light'] });
await closePick();

// ---- 2. Primary text too light for every ground: its picker's fix, Show the fix by keyboard, and its fold ----
await reset(['color.brand']);
await mustApply([{ type: 'token.set', tokenId: 'color.text', value: '#8d8d8d' }], 'Design capture: light text');
await shot('text-row', `${row('color.text')} .ss-color-warn`, { at: row('color.text'), offset: 130 });
await quiet('color.surface-alt');
await closePick();
// "Show the fix", by keyboard, as a keyboard user reaches it: the picker opens with focus on the fix.
const showFix = win.locator(`${PANEL} .ss-palette-contrast button`, { hasText: 'Show the fix' }).first();
await showFix.focus();
await win.keyboard.press('Enter');
await pause(600);
if (!(await win.evaluate(() => !!document.activeElement?.closest('.color-pop .ss-contrast-fix'))))
  throw new Error('Show the fix did not move focus to the fix in the picker');
await shot('show-the-fix', `${POP} .ss-contrast-fix button`, { pop: true, keepFocus: true });
await openFold();
await shot('text-detail', `${POP} .ss-pick-fold .ss-pair.fail`, { pop: true, keepFocus: true });
await closePick();

// ---- 3. A ground that cannot be measured: the list with a pair that can't be checked ----
await mustApply(
  [{ type: 'token.set', tokenId: 'color.surface', value: 'color-mix(in srgb, currentColor 6%, white)' }],
  'Design capture: unmeasurable surface'
);
await openPick('color.text');
await openFold();
await shot('unknown-detail', `${POP} .ss-pick-fold .ss-pair.unknown`, { pop: true, keepFocus: true });
await closePick();
// Basics, with links on that ground unmeasurable: the brand block says so beside three readable previews.
await showStylesSection(win, 'tok-basics');
await shot('unknown-brand', `${PANEL} .ss-contrast .ss-flag.unknown`, { at: `${PANEL} .ss-contrast`, offset: 230, themes: ['light'] });
await reset(['color.text', 'color.surface']);
await pause(600);

// ---- 4. A readable colour's details: every pair passes, and the list says nothing ----
await openPick('color.muted');
await openFold();
await shot('pass-detail', `${POP} .ss-pick-fold .ss-pair.pass`, { pop: true, keepFocus: true });
await closePick();
if (await win.locator(`${PANEL} .ss-color-warn`).count()) throw new Error('a readable palette shows a warning in the list');

// ---- 5. The narrowest dock, with the brand failing ----
await mustApply([{ type: 'token.set', tokenId: 'color.brand', value: '#f4d35e' }], 'Design capture: low contrast brand');
const resizer = win.locator('.seam.right .resizer');
const box = await resizer.boundingBox();
if (box) {
  await win.mouse.move(box.x + box.width / 2, box.y + 200);
  await win.mouse.down();
  await win.mouse.move(box.x + 200, box.y + 200, { steps: 6 });
  await win.mouse.up();
  await pause(500);
}
await showStylesSection(win, 'tok-basics');
await shot('narrow-brand-block', `${PANEL} .ss-contrast .ss-pair.fail`, { at: `${PANEL} .ss-contrast`, offset: 230, themes: ['light'] });
await showStylesSection(win, 'tok-color');
await shot('narrow-rows', `${row('color.brand')} .ss-color-warn`, { at: row('color.brand'), offset: 130, themes: ['light'] });
await openPick('color.brand');
await shot('narrow-brand-pick', `${POP} .ss-contrast-fix`, { pop: true, keepFocus: true, themes: ['light'] });
await closePick();

await reset(['color.brand', 'color.text', 'color.surface']);
await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`contrast notes capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');

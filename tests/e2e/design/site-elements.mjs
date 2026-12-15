// Design capture for Site styles → Elements: the site's default look for its headings, paragraphs, links and
// buttons. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/site-elements.mjs
//
// Drives the real (built) app with a populated business project and sets element defaults through the same
// project:apply channel the panel uses: the theme untouched, several choices of the owner's own, a colour too faint
// to read, another site palette, and links and buttons with their focus and underline choices. Writes
// `{state}--{theme}.png`: the dock alone at 2x, scrolled to the state, or the whole window for `context`. Every
// capture is checked on screen after it settles, and a state that did not render throws instead of writing a wrong
// image.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { showStylesSection } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('site elements capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'site-elements');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-elements-')));
const THEMES = ['light', 'dark'];
const PANEL = '#dock-panel-styles';
// Each of Site styles' sections scrolls on its own, and only the open one is drawn.
const SCROLLER = `${PANEL} .ss-section:not([hidden]) > .panel-body`;
const ROOT = `${PANEL} [data-testid="site-elements"]`;
const el = (tag) => `${ROOT} [data-element="${tag}"]`;

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: 1440, height: 900 });
// Captures at 2x, so 11px labels and the focus ring's width are legible to a reviewer.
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
const scrollToEl = async (sel, offset = 8) => {
  const top = await win.evaluate(
    ([s, scr, o]) => {
      const node = document.querySelector(s);
      if (!node) throw new Error(`nothing matches ${s}`);
      const box = document.querySelector(scr);
      return node.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - o;
    },
    [sel, SCROLLER, offset]
  );
  await win.evaluate(([scr, t]) => (document.querySelector(scr).scrollTop = t), [SCROLLER, top]);
};

const write = async (state, theme, whole) => {
  const path = join(OUT, `${state}--${theme}.png`);
  const b = whole
    ? { x: 0, y: 0, ...(await win.evaluate(() => ({ width: innerWidth, height: innerHeight }))) }
    : await win.locator('.dock').boundingBox();
  const { data } = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    clip: { x: b.x, y: b.y, width: b.width, height: b.height, scale: 1 }
  });
  writeFileSync(path, Buffer.from(data, 'base64'));
  written.push(path);
  console.log('wrote', path);
};

/** Capture the dock per theme, scrolled to `at`, once `check` is on screen. `keepFocus` leaves focus and pointer alone. */
async function shot(state, check, { themes = THEMES, at = ROOT, offset, whole = false, keepFocus = false } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    if (at) await scrollToEl(at, offset);
    if (!keepFocus) await win.mouse.move(2, 450);
    await pause(250);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    await write(state, theme, whole);
  }
  await setTheme('light');
}

const apply = async (operations, label) => {
  const r = await win.evaluate(([ops, l]) => window.builder.project.apply({ operations: ops }, { label: l }), [operations, label]);
  if (!r?.ok) throw new Error(`could not apply "${label}": ${JSON.stringify(r?.error)}`);
  await pause(900);
};
const setEl = (tag, patch) => ({ type: 'token.setElementDefault', tag, patch });
const tok = (token) => ({ token });

/** Drag the dock's edge `dx` pixels (negative widens it). */
const dragDock = async (dx) => {
  const resizer = win.locator('.seam.right .resizer');
  const box = await resizer.boundingBox();
  if (!box) throw new Error('no dock resizer');
  await win.mouse.move(box.x + box.width / 2, box.y + 200);
  await win.mouse.down();
  await win.mouse.move(box.x + box.width / 2 + dx, box.y + 200, { steps: 8 });
  await win.mouse.up();
  await pause(600);
};

// ---- A populated business site, open in the editor, at Site styles → Elements ----
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Lark & Light Studio', parentDir: dir, starter: 'business', sampleImages: true }),
  join(WORK, 'sites')
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 120000 });
await pause(1500);
await showStylesSection(win, 'tok-elements');
await win.locator(ROOT).waitFor();
await pause(500);

// ---- The theme untouched: the headings, then the paragraphs, links and buttons ----
await shot('untouched', el('h1'));
await shot('untouched-actions', el('a'), { at: el('p') });

// ---- Several choices of the owner's own: a display headline, Heading 2 set as Heading 3, Heading 3 as an eyebrow ----
await apply(
  [
    setEl('h1', { textStyle: tok('text.display') }),
    setEl('h2', { textStyle: tok('text.h3'), color: tok('color.brand') }),
    setEl('h3', { textStyle: tok('text.eyebrow'), color: tok('color.brand-strong') }),
    setEl('p', { color: tok('color.text') })
  ],
  'Design capture: element overrides'
);
await shot('overrides', el('h1'));
await shot('context', el('h1'), { whole: true, themes: ['light'] });

// ---- A row open at its fields: Heading 3, with a reset on each field the site chose ----
const toggle = (tag) => win.locator(`${el(tag)} .ss-el-toggle`);
await toggle('h3').click();
await pause(400);
await shot('open', `${el('h3')} [data-element-field="h3:color"]`, { at: el('h2') });
await toggle('h3').click();
await pause(200);

// ---- A colour too faint to read on the page ----
await apply([setEl('h3', { color: tok('color.surface') })], 'Design capture: a faint Heading 3');
await shot('weak', `${ROOT} [data-element-contrast]`, { at: el('h2') });
await apply([setEl('h3', { color: tok('color.brand-strong') })], 'Design capture: a readable Heading 3');

// ---- Two levels drawn alike: Heading 2 set as Heading 3 in Heading 3's own colour ----
await apply(
  [setEl('h2', { textStyle: tok('text.h3'), color: null }), setEl('h3', { textStyle: null, color: null })],
  'Design capture: Heading 2 drawn as Heading 3'
);
await shot('same', `${el('h2')} .ss-el-same`, { at: el('h1'), themes: ['light'] });
await apply(
  [
    setEl('h2', { textStyle: tok('text.h3'), color: tok('color.brand') }),
    setEl('h3', { textStyle: tok('text.eyebrow'), color: tok('color.brand-strong') })
  ],
  'Design capture: overrides again'
);

// ---- Links and buttons with choices of their own ----
await apply(
  [setEl('a', { color: tok('color.brand'), underline: 'hover', focus: 'strong' }), setEl('button', { focus: 'strong' })],
  'Design capture: link and button choices'
);
await shot('actions', el('a'), { at: el('p') });
await toggle('a').click();
await pause(400);
await shot('open-links', `${el('a')} [data-element-field="a:underline"]`, { at: el('p'), themes: ['light'] });
await toggle('a').click();
await pause(200);

// ---- Another site palette: the same choices in other colours ----
await apply(
  [
    { type: 'token.set', tokenId: 'color.brand', value: '#7a2d5c' },
    { type: 'token.set', tokenId: 'color.brand-strong', value: '#5a1f43' },
    { type: 'token.set', tokenId: 'color.background', value: '#f5f1fa' },
    { type: 'token.set', tokenId: 'color.text', value: '#221c2e' }
  ],
  'Design capture: another palette'
);
await shot('palette', el('h1'), { themes: ['light'] });

// ---- Keyboard focus on a control ----
await setTheme('light');
await scrollToEl(el('h2'));
await win
  .locator(`${el('h2')} :is(select, button, [tabindex="0"])`)
  .first()
  .focus();
await win.keyboard.press('Tab');
await win.keyboard.press('Shift+Tab');
await pause(200);
await shot('focus', `${ROOT} :focus-visible`, { themes: ['light'], at: el('h2'), keepFocus: true });
await win.evaluate(() => document.activeElement?.blur());

// ---- The narrowest dock, then a wide one ----
await dragDock(240);
await shot('narrow', el('h1'), { themes: ['light'] });
await shot('narrow-links', el('a'), { themes: ['light'], at: el('p') });
await dragDock(-420);
await shot('wide', el('h1'), { themes: ['light'] });

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`site elements capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');

// Design capture for Saved styles, the personal style library opened from Site styles → Basics (PersonalStyles.tsx,
// #5312, #5947). Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/saved-styles-library.mjs
//
// Drives the real (built) app: a business site on Foundation takes on the theme's variations and a few changes of its
// own through the same project:apply channel the editor uses, and each look is saved to the library through the same
// IPC the dialog's Save calls, so the library holds six real designs from one project (two sharing their colours and
// differing in type). A second project adds similar names, a long one and a color scheme of the author's own. Writes
// `{state}--{theme}.png`: the dialog alone at 2x. Every capture is checked on screen after it settles, and a state that
// did not render throws instead of writing a wrong image.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { showStylesSection } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('saved styles library capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'saved-styles-library');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-library-')));
const THEMES = ['light', 'dark'];
const DIALOG = '[data-testid="saved-styles"]';

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
const cdp = await win.context().newCDPSession(win);
/** A window size, captured at 2x so swatch edges and 12px facts are legible to a reviewer. */
const size = async (width, height) => {
  await win.setViewportSize({ width, height });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false });
  await pause(400);
};
const pause = (ms) => win.waitForTimeout(ms);
await size(1440, 900);
await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const frame = win.frameLocator('.frame-box iframe');
const written = [];

const setTheme = async (theme) => {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
};

/** Capture `state` per theme: the dialog alone, once `check` is on screen. `keep` leaves the pointer and focus as they are. */
async function shot(state, check, { themes = THEMES, keep = false } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    if (!keep) await win.mouse.move(2, 2);
    await pause(200);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    const b = await win.locator('.modal').first().boundingBox();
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
  await pause(300);
};
/** Save the site's styles now to the library, as the dialog's Save does. */
const save = async (name) => {
  const r = await win.evaluate(async (n) => {
    const { snapshot } = { snapshot: await window.builder.project.snapshot() };
    return window.builder.project.saveStyleToLibrary(n, snapshot.workspaceKey);
  }, name);
  if (!r?.ok) throw new Error(`could not save "${name}": ${r?.message}`);
};
/** A look: a variation (or the theme's own), then the author's own changes over it. */
const look = async (variation, sets, name) => {
  await apply([{ type: 'theme.applyVariation', variationId: variation }], `${name}: variation`);
  if (sets.length)
    await apply(
      sets.map(([tokenId, value]) => ({ type: 'token.set', tokenId, value })),
      `${name}: changes`
    );
  await save(name);
};

const open = async () => {
  await showStylesSection(win, 'tok-basics');
  await win.locator('[data-saved-styles-open]').click();
  await win.locator(DIALOG).waitFor();
  await pause(500);
};
const close = async () => {
  await win.keyboard.press('Escape');
  await win.locator(DIALOG).waitFor({ state: 'detached' });
};
const entry = (name) => win.locator(`${DIALOG} [data-saved-style="${name}"]`).first();
/** Choose a saved style to review: the card's own button (the one that says whether it is chosen). */
const choose = async (name) => {
  await entry(name).locator('[aria-pressed], [role="radio"], [data-saved-style-pick]').first().click();
  await pause(300);
};
/** Start a library action on a saved style: its own button where there is one, else its menu. */
const act = async (name, label) => {
  await entry(name).scrollIntoViewIfNeeded();
  const direct = entry(name).getByRole('button', { name: label, exact: true });
  if (await direct.count()) await direct.first().click();
  else {
    await win.locator(`${DIALOG} [aria-label="Manage ${name}"]`).click();
    await win.getByRole('menuitem', { name: new RegExp(`^${label}`) }).click();
  }
  await pause(300);
};
/** The review has worked out what the chosen style changes. */
const reviewed = async () => {
  await win.locator('[data-testid="saved-style-review"]').waitFor({ timeout: 20000 });
  await pause(300);
};

// ---- A business site on Foundation, "Lark & Light Studio" ----
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Lark & Light Studio', parentDir: dir, starter: 'business', sampleImages: false }),
  join(WORK, 'sites')
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 120000 });
await pause(1200);

// ---- A first save: the library is empty ----
await apply([{ type: 'token.set', tokenId: 'color.brand', value: '#2b6f51' }], 'Brand');
await open();
await shot('first-save', `${DIALOG}`);
await close();

// ---- Six looks from one project: Foundation's variations with changes of the studio's own ----
await look('night', [['color.brand', '#e0a458']], 'After hours');
await look('terracotta', [['color.brand', '#8c3b4a']], 'Clay and rosewood');
await look(
  null,
  [
    ['color.brand', '#2b6f51'],
    ['space.md', '20px']
  ],
  'Forest and stone'
);
await look('harbour', [], 'Harbour light');
await look('mono', [['space.md', '14px']], 'Ink and paper');
// The same colours as Clay and rosewood, set in a sans serif: only the type tells them apart.
await look(
  'terracotta',
  [
    ['color.brand', '#8c3b4a'],
    ['font.display', "'Space Grotesk Variable', 'Space Grotesk', system-ui, -apple-system, 'Segoe UI', sans-serif"]
  ],
  'Weekend edition'
);
await apply([{ type: 'theme.applyVariation', variationId: null }], 'Back to the theme');
await apply([{ type: 'token.set', tokenId: 'color.brand', value: '#2b6f51' }], 'Brand again');

await open();
await shot('library', `${DIALOG} [data-saved-style="Weekend edition"]`);

// ---- Choosing one: which is chosen, its review, and what Apply refers to ----
await choose('Clay and rosewood');
await reviewed();
await shot('chosen', '[data-testid="saved-style-review"]');

// ---- Another tried after it, from the same place ----
await choose('After hours');
await reviewed();
await shot('chosen-next', '[data-testid="saved-style-review"]', { themes: ['dark'] });

// ---- Keyboard focus on a card, with one chosen ----
// The list is one Tab stop: Tab reaches the chosen card, and the arrow keys move between cards from there.
const focusedCard = () =>
  win.evaluate(() => document.activeElement?.closest('[data-saved-style]')?.getAttribute('data-saved-style') ?? null);
await win.locator(`${DIALOG} input`).first().focus();
for (let i = 0; i < 4 && !(await focusedCard()); i++) await win.keyboard.press('Tab');
if ((await focusedCard()) !== 'After hours') throw new Error(`Tab reached ${await focusedCard()}, not the chosen card`);
for (let i = 0; i < 6 && (await focusedCard()) !== 'Forest and stone'; i++) await win.keyboard.press('ArrowDown');
if ((await focusedCard()) !== 'Forest and stone') throw new Error('the arrow keys never reached Forest and stone');
await shot('focus', `${DIALOG} [data-saved-style] :focus-visible`, { keep: true });
// A card's menu closed with Escape hands focus back to its button, and the dialog stays.
await win.keyboard.press('Tab');
await win.keyboard.press('Enter');
await win.getByRole('menuitem', { name: /^Rename/ }).waitFor();
await win.keyboard.press('Escape');
await pause(300);
if (
  !(await win
    .locator(DIALOG)
    .isVisible()
    .catch(() => false))
)
  throw new Error('Escape in a card menu closed the dialog');
const back = await win.evaluate(() => document.activeElement?.getAttribute('aria-label'));
if (back !== 'Manage Forest and stone') throw new Error(`focus went to ${back} after the menu closed`);

// ---- Rename in place ----
await act('Harbour light', 'Rename');
const renameBox = win.getByRole('textbox', { name: 'New name for Harbour light' });
await renameBox.waitFor();
await renameBox.fill('Harbour light, morning');
await shot('rename', `${DIALOG} [aria-label="New name for Harbour light"]`, { keep: true });
// Escape leaves the name as it was and the dialog open, with focus back on the card.
await win.keyboard.press('Escape');
await pause(300);
if (
  !(await win
    .locator(DIALOG)
    .isVisible()
    .catch(() => false))
)
  throw new Error('Escape in rename closed the dialog');
if ((await focusedCard()) !== 'Harbour light') throw new Error('focus did not return to Harbour light after rename');

// ---- Remove, asked before it happens ----
await act('Ink and paper', 'Remove');
await shot('remove', `${DIALOG} :is(.btn-danger, [data-saved-style-remove])`, { keep: true });
// Escape from the question keeps the design and the dialog: Keep has focus, and focus returns to the card.
const onKeep = await win.evaluate(() => {
  const a = document.activeElement;
  return a?.textContent?.trim() === 'Keep' ? null : `${a?.tagName}.${a?.className} "${a?.textContent?.trim().slice(0, 40)}"`;
});
if (onKeep) throw new Error(`the remove question opened without focus on Keep (focus on ${onKeep})`);
await win.keyboard.press('Escape');
await pause(300);
if (
  !(await win
    .locator(DIALOG)
    .isVisible()
    .catch(() => false))
)
  throw new Error('Escape in the remove question closed the dialog');
if (await win.locator(`${DIALOG} [data-saved-style-remove]`).count()) throw new Error('Escape left the remove question open');
if ((await focusedCard()) !== 'Ink and paper') throw new Error('focus did not return to Ink and paper');
await close();

// ---- At laptop height, choosing a style ----
await size(1280, 760);
await open();
await choose('Weekend edition');
await reviewed();
await shot('laptop-chosen', '[data-testid="saved-style-review"]', { themes: ['light'] });
await close();
await size(1440, 900);

// ---- A longer library from several projects: similar names, a long one, and a color scheme of the author's own ----
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');
await win.evaluate(
  (dir) =>
    window.builder.projects.create({
      name: 'Kōwhai Garden Supplies & Landscaping Co-operative',
      parentDir: dir,
      starter: 'business',
      sampleImages: false
    }),
  join(WORK, 'sites')
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 120000 });
await pause(1200);
await look(null, [['color.brand', '#c9a227']], 'Kōwhai spring');
await look(
  null,
  [
    ['color.brand', '#b8901a'],
    ['space.md', '22px']
  ],
  'Kōwhai spring, roomier'
);
await look('harbour', [['color.brand', '#c9a227']], 'Kōwhai spring on harbour blue');
await look('night', [['color.brand', '#f2c14e']], 'Kōwhai at night');
await look('terracotta', [['color.brand', '#6b8e23']], 'Autumn market stalls with olive accents and the warmer paper background');
// A color scheme of the author's own, kept in the same library.
{
  const r = await win.evaluate(async () => {
    const snap = await window.builder.project.snapshot();
    return window.builder.project.saveColorSchemeToLibrary('Kōwhai greens', snap.workspaceKey, snap.revision);
  });
  if (!r?.ok) throw new Error(`could not save the color scheme: ${r?.message}`);
}
await apply([{ type: 'theme.applyVariation', variationId: null }], 'Back to the theme');
await open();
await shot('long-library', `${DIALOG} [data-saved-style="Kōwhai greens"]`);
await choose('Kōwhai greens');
await shot('scheme-chosen', `${DIALOG} [data-saved-scheme-note]`, { themes: ['light'] });
await close();

await app.close();
rmSync(WORK, { recursive: true, force: true });

const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
console.log(`wrote ${written.length} captures (${files.length} PNGs in ${OUT})`);
if (errors.length) {
  console.error('page errors:', errors);
  process.exit(1);
}

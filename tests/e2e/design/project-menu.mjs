// Design capture harness for the toolbar's Project menu (#6138): the project's own commands, the design lock and View
// as, and where each one leads. It opens the menu from the project's name in the toolbar, opens View as's roles, opens
// the design lock in Project settings, previews the editor as each role (the band under the toolbar),
// and opens the menu again while previewing. Drives the real (built) app on a Business starter project and writes crops
// of each menu with its trigger, in light and dark. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/project-menu.mjs
//
// Every capture is checked on screen after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `{state}--{theme}.png`.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MOD } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('project menu capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'project-menu');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-project-menu-')));
const BOTH = ['light', 'dark'];
const W = 1440;
const H = 900;

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: W, height: H });
await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const menuEl = win.locator('[role="menu"]');
const projectButton = '.toolbar .toolbar-project';
// The preview's bar: the band under the toolbar.
const previewBar = '.mode-band.view-as';

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
}

/** Every open menu and the given elements, with room around them. */
async function crop(selectors, { pad = 20, width = W, height = H } = {}) {
  const boxes = [];
  for (const m of await menuEl.all()) boxes.push(await m.boundingBox());
  for (const s of selectors) boxes.push(await win.locator(s).first().boundingBox());
  const bs = boxes.filter(Boolean);
  if (!bs.length) throw new Error('nothing to crop');
  const x0 = Math.max(0, Math.min(...bs.map((b) => b.x)) - pad);
  const y0 = Math.max(0, Math.min(...bs.map((b) => b.y)) - pad);
  const x1 = Math.min(width, Math.max(...bs.map((b) => b.x + b.width)) + pad);
  const y1 = Math.min(height, Math.max(...bs.map((b) => b.y + b.height)) + pad);
  return { x: Math.round(x0), y: Math.round(y0), width: Math.round(x1 - x0), height: Math.round(y1 - y0) };
}

/**
 * Capture a state: `check` must be visible at the moment of capture, and `menus` is how many menus must be open (0 for
 * none). `around` are the elements the crop takes in beside the menus; `clip` overrides the crop.
 */
async function shot(state, { check, menus = 1, around = [], clip, themes = BOTH, keepPointer = false, size = [W, H] } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    if (!keepPointer) await win.mouse.move(size[0] - 6, size[1] - 6);
    await pause(250);
    const open = await menuEl.count();
    const seen = check
      ? await win
          .locator(check)
          .first()
          .isVisible()
          .catch(() => false)
      : true;
    if (open !== menus || !seen) {
      await win.screenshot({ path: join(OUT, `${state}--${theme}.failed.jpg`), type: 'jpeg' });
      throw new Error(`state "${state}" (${theme}): ${open} menus open (wanted ${menus}), "${check}" seen: ${seen}; refusing to write`);
    }
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, clip: clip ?? (await crop(around, { width: size[0], height: size[1] })) });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

const escape = async (n = 1) => {
  for (let i = 0; i < n; i++) (await win.keyboard.press('Escape'), await pause(150));
};
const closeMenus = async () => {
  for (let i = 0; i < 4 && (await menuEl.count()); i++) await escape();
};
async function clearNotices() {
  for (let i = 0; i < 10; i++) {
    const b = win.locator('.toasts .toast-dismiss').first();
    if (!(await b.isVisible().catch(() => false))) return;
    await b.click();
    await pause(120);
  }
}
async function openProjectMenu() {
  await closeMenus();
  await win.locator(projectButton).click();
  await menuEl.first().waitFor();
  await pause(300);
}
/** The View as row that opens the roles, when the menu has one (a submenu trigger). */
const viewAsTrigger = () => win.locator('[role="menu"] [role="menuitem"][aria-haspopup="menu"]').filter({ hasText: /View as/ });
/** Open View as's roles: its submenu, when the menu has one; otherwise they are already in the menu. */
async function openViewAs() {
  const trigger = viewAsTrigger();
  if (await trigger.count()) {
    await trigger.first().hover();
    await pause(150);
    await win.keyboard.press('ArrowRight');
    await win.locator('[role="menu"]').nth(1).waitFor();
    await pause(300);
    return 2;
  }
  return 1;
}
/** Choose a role from View as, by the label it carries. */
async function chooseRole(label) {
  await openProjectMenu();
  await openViewAs();
  await win.getByRole('menuitemradio', { name: label }).last().click();
  await pause(1200);
  await clearNotices();
}
const roleLabel = async (candidates) => {
  await openProjectMenu();
  await openViewAs();
  for (const c of candidates) if (await win.getByRole('menuitemradio', { name: c }).count()) return (await closeMenus(), c);
  await closeMenus();
  throw new Error(`no View as role named ${candidates.join(' or ')}`);
};

// ---- A Business starter project, as the issue describes ----
const sites = join(WORK, 'sites');
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: false }),
  sites
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 90000 });
await pause(1500);
await clearNotices();

// ---- The menu as the author opens it ----
await openProjectMenu();
await shot('menu', { around: [projectButton] });

// ---- View as, open ----
await openProjectMenu();
const viewMenus = await openViewAs();
await shot('menu-view-as', { menus: viewMenus, around: [projectButton], keepPointer: true });
await closeMenus();

// ---- Keyboard: the menu opened from the keyboard lands on its first command ----
await win.locator(projectButton).focus();
await win.keyboard.press('Enter');
await menuEl.first().waitFor();
await pause(300);
await win.keyboard.press('ArrowDown');
await win.keyboard.press('ArrowDown');
await pause(200);
await shot('menu-keys', { around: [projectButton], themes: ['light'], keepPointer: true });
await closeMenus();

// ---- The design locked ----
const opening = await win.evaluate(async () => (await window.builder.project.snapshot()).workspaceKey);
const locked = await win.evaluate((o) => window.builder.project.setEditingMode(o, 'content'), opening);
if (!locked?.ok) throw new Error(`could not lock the design: ${JSON.stringify(locked)}`);
await pause(1200);
await clearNotices();
await openProjectMenu();
await shot('menu-locked', { around: [projectButton], themes: ['light'] });
await closeMenus();
const unlocked = await win.evaluate((o) => window.builder.project.setEditingMode(o, 'full'), opening);
if (!unlocked?.ok) throw new Error(`could not unlock the design: ${JSON.stringify(unlocked)}`);
await pause(1200);
await clearNotices();

// ---- Where the design lock is explained: Project settings, at the lock ----
// Reached from the menu when the menu leads there (a "Lock design…" command), otherwise from the command menu.
await openProjectMenu();
const lockCommand = win.getByRole('menuitem', { name: /^Lock design…/ });
if (await lockCommand.count()) {
  await lockCommand.first().click();
} else {
  await closeMenus();
  await win.keyboard.press(`${MOD}+k`);
  await pause(400);
  await win.keyboard.type('Lock design');
  await pause(400);
  await win.keyboard.press('Enter');
}
await win.locator('#project-content-mode').first().waitFor({ timeout: 10000 });
await pause(800);
// The card that holds the lock, with the dialog's heading row above it when it fits.
const card = await win
  .locator('#project-content-mode')
  .first()
  .evaluate((el) => {
    const box = (el.closest('section, fieldset, .card, .settings-card') ?? el.parentElement).getBoundingClientRect();
    return { x: box.x, y: box.y, width: box.width, height: box.height };
  });
const lockClip = {
  x: Math.max(0, Math.round(card.x - 24)),
  y: Math.max(0, Math.round(card.y - 24)),
  width: Math.round(Math.min(W - card.x + 24, card.width + 48)),
  height: Math.round(Math.min(H - card.y + 24, card.height + 48))
};
await shot('lock-settings', { menus: 0, check: '#project-content-mode', clip: lockClip });
await escape(2);
await pause(400);

// ---- Previewing as each role: the band under the toolbar ----
const client = await roleLabel(['Client', 'Content mode']);
await chooseRole(client);
await win.locator(previewBar).waitFor();
await pause(600);
const top = { x: 0, y: 0, width: W, height: 260 };
await shot('preview-client', { menus: 0, check: previewBar, clip: top });
await openProjectMenu();
const previewMenus = await openViewAs();
await shot('menu-previewing', { menus: previewMenus, around: [projectButton], themes: ['light'], keepPointer: true });
await closeMenus();
await chooseRole('Copy editor');
await win.locator(previewBar).waitFor();
await pause(600);
await shot('preview-copy-editor', { menus: 0, check: previewBar, clip: top, themes: ['light'] });
await win.keyboard.press(`${MOD}+Shift+b`);
await pause(1200);
await clearNotices();
if (
  await win
    .locator(previewBar)
    .isVisible()
    .catch(() => false)
)
  throw new Error('Back to Author did not end the preview');

await app.close();
rmSync(WORK, { recursive: true, force: true });
if (errors.length) console.log('page errors:', errors.join('\n'));
const onDisk = readdirSync(OUT).filter((f) => f.endsWith('.png'));
const missing = written.filter((p) => !onDisk.includes(p.split('/').pop()));
if (missing.length) throw new Error(`captures missing on disk: ${missing.join(', ')}`);
console.log(`DONE ${written.length} captures in ${OUT}`);

// Design capture for turning AI on and off (#3385): the top of App settings' AI assistant tab with AI on (no key yet,
// and a provider set up) and off, and what the editor offers either way: the AI column, an element's menu in Layers,
// and the Command Menu asked for AI. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/ai-switch.mjs
//
// Drives the real (built) app and writes `{state}--{theme}.png`: Settings cropped to its dialog, the editor whole. AI is
// turned off the way the author does it, from Settings. Every capture checks its state on screen after it settles and
// throws rather than writing a wrong image. No key is ever real: provider keys are cleared from the environment, the
// only key saved is a placeholder, and the user data folder is a scratch one, so nothing is sent to a provider.
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { MOD, createProject, launch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('AI switch capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT || !isAbsolute(OUT)) throw new Error('DESIGN_CAPTURE_DIR must be an absolute path outside the repository');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-ai-switch-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const PLACEHOLDER_KEY = 'sk-ant-fixture-placeholder-not-a-key';

const { app, win, errors } = await launch(WORK, { OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' });
const written = [];
const pause = (ms) => win.waitForTimeout(ms);
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system', developerMode: false }));

/** The top dialog with a margin, so its edge and shadow read. */
async function dialogClip() {
  const box = await win.locator('.modal').last().boundingBox();
  const view = win.viewportSize();
  const x = Math.max(0, Math.floor(box.x - 20));
  const y = Math.max(0, Math.floor(box.y - 20));
  return {
    x,
    y,
    width: Math.min(view.width - x, Math.ceil(box.width + 40)),
    height: Math.min(view.height - y, Math.ceil(box.height + 40))
  };
}

/**
 * Capture a state. `check` must be visible at the moment of capture, and `absent` (when given) must not be. `area` is
 * 'dialog' (the top dialog) or 'window'.
 */
async function shot(state, check, { themes = BOTH, area = 'dialog', absent, keepFocus = false } = {}) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await pause(300);
    if (!keepFocus) await win.mouse.move(4, 4);
    await pause(200);
    const visible = await win
      .locator(check)
      .first()
      .waitFor({ state: 'visible', timeout: 8000 })
      .then(
        () => true,
        () => false
      );
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    if (absent && (await win.locator(absent).count()) > 0 && (await win.locator(absent).first().isVisible()))
      throw new Error(`state "${state}" (${theme}) still shows "${absent}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, ...(area === 'dialog' ? { clip: await dialogClip() } : {}) });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

const openSettingsAi = async () => {
  await win.locator('.toolbar .toolbar-mark').click();
  await win.getByRole('menuitem', { name: 'App settings…' }).click();
  await win.locator('.modal').waitFor();
  await win.getByRole('tab', { name: 'AI assistant' }).click();
  await win.locator('.modal [role="tab"][aria-selected="true"]', { hasText: 'AI assistant' }).waitFor();
  await pause(500);
};
const closeModal = async () => {
  await win.keyboard.press('Escape');
  await win.locator('.modal').waitFor({ state: 'detached', timeout: 8000 });
  await pause(300);
};
/** The AI column, shown from the right rail when the editor offers it. */
const aiRail = win.locator('.rail-right [data-rail="ai"]');
const openAiColumn = async () => {
  if ((await aiRail.getAttribute('aria-pressed')) !== 'true') await aiRail.click();
  await win.locator('.ai-column').waitFor();
  await pause(500);
};
/** The menu of the first element row in Layers, opened as a right-click does. */
const openLayerMenu = async () => {
  const layers = win.locator('.rail [data-rail="layers"]');
  if ((await layers.getAttribute('aria-pressed')) !== 'true') await layers.click();
  const row = win.locator('.layer-row').nth(1);
  await row.waitFor();
  await row.click({ button: 'right' });
  await win.getByRole('menu').first().waitFor();
  await pause(300);
};
const closeMenu = async () => {
  await win.keyboard.press('Escape');
  await pause(300);
};
const openCommandMenu = async (query) => {
  await win.keyboard.press(`${MOD}+K`);
  await win.locator('.cmdk input').first().waitFor();
  await win.keyboard.type(query);
  await pause(500);
};

// ---- A project to work in, with AI on (no key yet), as a first launch has it ----
await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: true });
await pause(1500);
await openAiColumn();
await shot('editor-ai-on', '.ai-column', { themes: LIGHT, area: 'window' });
await openLayerMenu();
await shot('layer-menu-ai-on', '[role="menu"]', { themes: LIGHT, area: 'window' });
await closeMenu();

// ---- Settings: AI on, nothing set up ----
await openSettingsAi();
await shot('settings-ai-on', '.modal .settings-panel:not([hidden])');

// ---- Settings: AI on, Anthropic set up as the author does it, which makes it the one in use ----
await win
  .locator('.modal [role="tab"], .modal [role="radio"], .modal button')
  .filter({ hasText: /^\s*Anthropic\s*$/ })
  .first()
  .click();
await pause(400);
await win.locator('#settings-api-key').fill(PLACEHOLDER_KEY);
await win.locator('#settings-api-key').press('Enter');
await win.locator('.modal .settings-key-saved').waitFor({ timeout: 10000 });
await pause(800);
await shot('settings-ai-ready', '.modal .settings-key-saved', { themes: LIGHT });

// ---- Settings: AI turned off, as the author does it ----
// The AI features switch; before it existed, the Turn off AI button in the line naming the provider in use.
const master = win.getByRole('switch', { name: 'AI features' });
if ((await master.count()) > 0) await master.click();
else await win.getByRole('button', { name: 'Turn off AI', exact: true }).click();
await pause(800);
await shot('settings-ai-off', '.modal .settings-panel:not([hidden])', { absent: '.modal button:has-text("Turn off AI")' });
await closeModal();

// ---- The editor with AI off ----
await shot('editor-ai-off', '.editor', { themes: LIGHT, area: 'window' });
await openLayerMenu();
await shot('layer-menu-ai-off', '[role="menu"]', { themes: LIGHT, area: 'window' });
await closeMenu();
await openCommandMenu('AI');
await shot('cmdk-ai-off', '.cmdk', { themes: LIGHT, area: 'window', keepFocus: true });
await win.keyboard.press('Escape');
await pause(300);

if (errors.length) throw new Error(`page errors during capture:\n${errors.join('\n')}`);
await app.close();
rmSync(WORK, { recursive: true, force: true });
const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
console.log(`AI switch capture: wrote ${written.length} images (${files.length} in ${OUT})`);

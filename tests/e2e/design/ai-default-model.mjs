// Design capture for choosing the AI model (#3393): App settings › AI assistant (the default model for new chats and
// the providers it can come from) and the model menu on the chat's message box, which picks for that chat alone.
// Opt-in only, never part of `npm run test:e2e`, and it never calls a real provider:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/ai-default-model.mjs
//
// Writes `{state}--{theme}.png`: Settings states cropped to the dialog (plus `{state}-end` when its section scrolls),
// composer states cropped to the foot of the AI column. Every capture checks its state on screen after it settles and
// throws rather than writing a wrong image. Keys are placeholders, connection tests are answered by a fixture in the
// main process, and the local model server is a fixture on loopback.
import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('AI default model capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'ai-default-model');
mkdirSync(OUT, { recursive: true });
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-default-model-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const KEY = 'sk-design-capture-not-a-real-key';
const LOCAL_MODELS = ['qwen3.5-coder-32b-instruct', 'llama-4-scout-17b-instruct', 'gemma-4-27b-it'];

// An OpenAI-compatible model server on loopback.
const server = createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  if (req.url?.endsWith('/models')) res.end(JSON.stringify({ object: 'list', data: LOCAL_MODELS.map((id) => ({ id, object: 'model' })) }));
  else {
    res.statusCode = 404;
    res.end('{}');
  }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const FIXTURE_URL = `http://127.0.0.1:${server.address().port}/v1`;

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
const pause = (ms) => win.waitForTimeout(ms);
await win.waitForSelector('.welcome');
await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows()[0];
  w.unmaximize();
  w.setContentSize(1440, 900);
});
await pause(600);
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
// Connection tests answer from here, so a placeholder key never reaches a provider.
await app.evaluate(({ ipcMain }) => {
  ipcMain.removeHandler('ai:test');
  ipcMain.handle('ai:test', () => ({ ok: true, message: 'Connected.' }));
});
const written = [];

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
}
const settled = (sel) =>
  win
    .locator(sel)
    .first()
    .waitFor({ state: 'visible', timeout: 15000 })
    .then(
      () => true,
      () => false
    );

/** The top dialog with a margin, so its edge and shadow read. */
async function dialogClip() {
  const box = await win.locator('.modal').last().boundingBox();
  const view = await win.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const x = Math.max(0, Math.floor(box.x - 20));
  const y = Math.max(0, Math.floor(box.y - 20));
  return {
    x,
    y,
    width: Math.min(view.width - x, Math.ceil(box.width + 40)),
    height: Math.min(view.height - y, Math.ceil(box.height + 40))
  };
}

/** The foot of the AI column: from just above the composer and anything over it (an open menu) to the window's edge. */
async function footClip() {
  const dock = await win.locator('.ai-column').boundingBox();
  let top = Infinity;
  for (const sel of ['.chat .composer', '.menu']) {
    const loc = win.locator(sel);
    for (let i = 0; i < (await loc.count()); i++) {
      if (!(await loc.nth(i).isVisible())) continue;
      const b = await loc.nth(i).boundingBox();
      if (b) top = Math.min(top, b.y);
    }
  }
  if (!Number.isFinite(top)) throw new Error('no composer on screen');
  const y = Math.max(0, top - 16);
  return { x: dock.x, y, width: dock.width, height: dock.y + dock.height - y };
}

/** Capture a state in each theme; `check` must be visible at the moment of capture. */
async function shot(state, check, { themes = BOTH, kind = 'dialog', end = true, keep = false } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    if (!keep) await win.mouse.move(4, 4);
    await pause(200);
    const write = async (name) => {
      if (!(await settled(check))) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
      const path = join(OUT, `${name}--${theme}.png`);
      await win.screenshot({ path, clip: kind === 'dialog' ? await dialogClip() : await footClip() });
      written.push(path);
      console.log('wrote', path);
    };
    await write(state);
    if (kind === 'dialog' && end) {
      const panel = win.locator('.modal').last().locator('.settings-panel:not([hidden])');
      const scrolls =
        (await panel.count()) &&
        (await panel.first().evaluate((el) => {
          if (el.scrollHeight <= el.clientHeight + 1) return false;
          el.scrollTop = el.scrollHeight;
          return true;
        }));
      if (scrolls) {
        await pause(150);
        await write(`${state}-end`);
        await panel.first().evaluate((el) => void (el.scrollTop = 0));
      }
    }
  }
  await setTheme('light');
}

/** Settings as the app holds them, after a reload so the window reads them fresh. */
async function arrange({ openai = false, anthropic = false, local = false, provider, models } = {}) {
  await win.evaluate(
    async ({ openai, anthropic, key }) => {
      await window.builder.ai.setKey('openai', openai ? key : null);
      await window.builder.ai.setKey('anthropic', anthropic ? key : null);
    },
    { openai, anthropic, key: KEY }
  );
  await win.evaluate((patch) => window.builder.app.setSettings(patch), {
    ai: {
      enabled: true,
      provider: provider ?? 'openai',
      ...(models ? { models } : {}),
      local: { baseURL: local ? FIXTURE_URL : 'http://127.0.0.1:9/v1' }
    }
  });
  await win.reload();
  await win.waitForSelector('.welcome, .editor');
  await pause(500);
}

async function openSettings() {
  if (await win.locator('.welcome').count()) await win.locator('.welcome button', { hasText: 'Settings' }).click();
  else await win.evaluate(() => window.dispatchEvent(new CustomEvent('builder-command', { detail: 'settings' })));
  await win.locator('.modal').waitFor();
  await pause(250);
  await win.getByRole('tab', { name: 'AI assistant' }).click();
  await win.locator('.modal [role="tab"][aria-selected="true"]', { hasText: 'AI assistant' }).waitFor();
  await pause(500);
}
async function closeSettings() {
  await win.keyboard.press('Escape');
  await win.locator('.modal').waitFor({ state: 'detached' });
  await pause(200);
}
/** Show one provider's setup: its row in the providers list, or (the layout before #3393) its tab. */
async function viewProvider(id, name) {
  const toggle = win.locator(`.modal [data-provider="${id}"] .settings-provider-toggle`);
  if (await toggle.count()) {
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  } else
    await win
      .locator('.modal [role="tab"], .modal [role="radio"]')
      .filter({ hasText: new RegExp(`^\\s*${name}\\s*$`) })
      .first()
      .click();
  await pause(600);
}
const SETUP = (id) => `.modal [data-provider="${id}"] .settings-provider-body, .modal #settings-provider-${id}:not([hidden])`;

// ---- Settings: nothing set up yet ----
await arrange({ provider: 'openai' });
await openSettings();
// The default's provider opens by itself to add its key (#3772).
await shot('settings-first-run', '.modal .settings-providers [data-provider="openai"] .settings-provider-toggle[aria-expanded="true"]');
await shot('settings-first-run-openai', '.modal #settings-api-key', { themes: LIGHT });
await closeSettings();

// ---- OpenAI set up and the default ----
await arrange({ openai: true, provider: 'openai', models: { openai: 'gpt-6.2-sol' } });
await openSettings();
await shot('settings-openai-ready', '.modal .settings-panel:not([hidden])');
// Anthropic's setup opened while OpenAI stays the default.
await viewProvider('anthropic', 'Anthropic');
await shot('settings-anthropic-setup', SETUP('anthropic'), { themes: LIGHT });
await closeSettings();

// ---- Two providers set up, the default on one and the other's setup open ----
await arrange({ openai: true, anthropic: true, provider: 'anthropic', models: { openai: 'gpt-6.2-sol', anthropic: 'claude-sonnet-5-5' } });
await openSettings();
await viewProvider('openai', 'OpenAI');
await shot('settings-two-viewing-other', SETUP('openai'), { themes: LIGHT });
await closeSettings();

// ---- The default's provider lost its key while another still works ----
await arrange({ anthropic: true, provider: 'openai', models: { openai: 'gpt-6.2-sol', anthropic: 'claude-sonnet-5-5' } });
await openSettings();
await shot('settings-default-broken', '.modal #settings-default-model-select[aria-invalid="true"]', { themes: LIGHT, end: false });
await closeSettings();

// ---- A local model server is the default, but nothing answers at its address ----
await arrange({ openai: true, provider: 'local', models: { openai: 'gpt-6.2-sol' } });
await openSettings();
await shot('settings-local-down', '.modal #settings-default-model-select[aria-invalid="true"]', { themes: LIGHT, end: false });
await closeSettings();

// ---- A local model server, its setup open ----
await arrange({ openai: true, local: true, provider: 'local', models: { openai: 'gpt-6.2-sol' } });
await openSettings();
await viewProvider('local', 'Local model');
await win.locator('.modal .settings-status:not(:has-text("Checking"))').first().waitFor({ timeout: 20000 });
await pause(600);
await shot('settings-local-open', SETUP('local'), { themes: LIGHT });
await closeSettings();

// ---- A project, two providers set up, OpenAI the default ----
await arrange({ openai: true, anthropic: true, provider: 'openai', models: { openai: 'gpt-6.2-sol', anthropic: 'claude-sonnet-5-5' } });
const frame = win.frameLocator('.frame-box iframe');
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: false }),
  join(WORK, 'sites')
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 90000 });
await pause(1200);
if ((await win.locator('.rail-right [data-rail="ai"]').getAttribute('aria-pressed')) !== 'true')
  await win.locator('.rail-right [data-rail="ai"]').click();
await win.locator('.chat .composer').waitFor();
await pause(600);
const modelButton = win.locator('.composer .composer-model');
await modelButton.waitFor();

// The model menu, opened from the message box.
await modelButton.click();
await win.locator('.menu [role="menuitemradio"]').first().waitFor();
await pause(400);
await shot('composer-menu', '.menu [role="menuitemradio"][aria-checked="true"]', { kind: 'foot', keep: true });

// Another model picked in this chat, and the menu opened again.
await win.locator('.menu [role="menuitemradio"]', { hasText: 'Claude Sonnet 5.5' }).click();
await pause(600);
await win.mouse.move(4, 4);
await shot('composer-picked', '.composer .composer-model', { kind: 'foot', themes: LIGHT });
await modelButton.click();
await win.locator('.menu [role="menuitemradio"]').first().waitFor();
await pause(400);
await shot('composer-menu-picked', '.menu [role="menuitemradio"][aria-checked="true"]', { kind: 'foot', keep: true, themes: LIGHT });
await win.keyboard.press('Escape');
await pause(300);

// Settings opened from the project after that pick: what the default is now.
await win
  .locator('.menu')
  .waitFor({ state: 'detached' })
  .catch(() => {});
await openSettings();
await shot('settings-after-chat-pick', '.modal .settings-panel:not([hidden])', { themes: LIGHT, end: false });
await closeSettings();

await app.close();
server.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`AI default model capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');

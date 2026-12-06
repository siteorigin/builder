// Design capture for adding a hosted AI provider's key in App settings → AI assistant (#3387): an empty field, a pasted
// key, the check while it runs, each way it can fail, the connected card, replacing a key, a key saved before the app
// last started (and what checking it can find), a key pasted on the wrong provider's tab, and closing with a key still
// typed. Opt-in only, never part of
// `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/ai-key.mjs
//
// Drives the real (built) app and writes `{state}--{theme}.png`, cropped to the dialog unless a state needs the whole
// window. Every capture checks its state on screen after it settles and throws rather than writing a wrong image.
//
// No real key is ever used or shown, and nothing reaches a provider: provider keys are cleared from the environment,
// the only keys are the placeholders below, the user data folder is a scratch one, and the main process's fetch
// answers the providers' addresses itself, the way each provider answers a working key, a refused key, an account with
// no credit, or no network. So Connect runs its real check, classification and save.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('ai-key capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'ai-key');
mkdirSync(OUT, { recursive: true });
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-ai-key-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
// Shaped like each provider's keys, so nothing questions their shape; they never leave this computer.
const KEY = 'sk-ant-api03-fixture-placeholder-not-a-real-key-000000-7Qa2';
const NEW_KEY = 'sk-ant-api03-fixture-placeholder-not-a-real-key-111111-Wm4e';
const OPENAI_KEY = 'sk-proj-fixture-placeholder-not-a-real-key-0000000-k9Zt';

const written = [];
const errors = [];
let app;
let win;

/** Starts the app on the scratch user data, with the providers answered from here. */
async function launch() {
  app = await electron.launch({
    args: ['.'],
    env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
  });
  win = await app.firstWindow();
  win.on('pageerror', (e) => errors.push(String(e)));
  await win.setViewportSize({ width: 1280, height: 900 });
  await win.waitForSelector('.welcome');
  await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
  await app.evaluate(() => {
    const real = globalThis.fetch;
    globalThis.__provider = 'pass';
    globalThis.__providerHold = null;
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    globalThis.fetch = async (input, init) => {
      const url = String(input?.url ?? input);
      if (!/^https:\/\/api\.(anthropic|openai)\.com\//.test(url)) return real(input, init);
      if (globalThis.__providerHold) await globalThis.__providerHold;
      const answer = globalThis.__provider;
      const openai = url.includes('openai');
      if (answer === 'offline') throw new TypeError('fetch failed');
      if (answer === 'rejected')
        return openai
          ? json(401, { error: { message: 'Incorrect API key provided.', type: 'invalid_request_error', code: 'invalid_api_key' } })
          : json(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
      if (answer === 'no-credit')
        return openai
          ? json(429, { error: { message: 'You exceeded your current quota.', type: 'insufficient_quota', code: 'insufficient_quota' } })
          : json(400, {
              type: 'error',
              error: {
                type: 'invalid_request_error',
                message:
                  'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.'
              }
            });
      if (openai)
        return json(200, {
          id: 'resp_fixture',
          object: 'response',
          status: 'incomplete',
          incomplete_details: { reason: 'max_output_tokens' },
          output: [],
          model: 'fixture'
        });
      return json(200, {
        id: 'msg_fixture',
        type: 'message',
        role: 'assistant',
        model: 'fixture',
        content: [{ type: 'text', text: 'OK' }],
        stop_reason: 'max_tokens',
        stop_sequence: null,
        usage: { input_tokens: 9, output_tokens: 1 }
      });
    };
  });
}
const answers = (answer) => app.evaluate((_electron, a) => void (globalThis.__provider = a), answer);
const hold = () => app.evaluate(() => void (globalThis.__providerHold = new Promise((r) => (globalThis.__providerRelease = r))));
const release = () =>
  app.evaluate(() => {
    globalThis.__providerHold = null;
    globalThis.__providerRelease?.();
  });

const pause = (ms) => win.waitForTimeout(ms);
const keyInput = () => win.locator('#settings-api-key');
const modal = () => win.locator('.modal').last();
const says = (pattern) => modal().getByText(pattern).first().waitFor({ timeout: 20000 });
const button = (pattern) => modal().locator('button').filter({ hasText: pattern }).first();

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
}

/** The top dialog with a margin, so its edge and shadow read. */
async function dialogClip() {
  const box = await modal().boundingBox();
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

/** Capture a state; `check` (a selector, or a function that resolves when the state is on screen) must hold. */
async function shot(state, check, themes = BOTH, { full = false } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    await win.mouse.move(4, 4);
    await pause(150);
    const ok =
      typeof check === 'function'
        ? await check().then(
            () => true,
            () => false
          )
        : await win
            .locator(check)
            .first()
            .isVisible()
            .catch(() => false);
    if (!ok) throw new Error(`state "${state}" (${theme}) did not render its check; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, ...(full ? {} : { clip: await dialogClip() }) });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

async function openSettings(provider) {
  await win.locator('.welcome button', { hasText: 'Settings' }).click();
  await win.locator('.modal').waitFor();
  await pause(250);
  await win.getByRole('tab', { name: 'AI assistant' }).click();
  await win.locator('.modal [role="tab"][aria-selected="true"]', { hasText: 'AI assistant' }).waitFor();
  await modal().getByRole('tab', { name: provider, exact: true }).click();
  await pause(400);
}
/** Press the field's one action: Connect, or Try again after a failure. */
async function connect() {
  await win.locator('#settings-key-connect').click();
}
async function paste(key) {
  await keyInput().fill('');
  await keyInput().fill(key);
  await pause(200);
}

// ---- Anthropic, no key yet ----
await launch();
await openSettings('Anthropic');
await keyInput().waitFor();
await shot('anthropic-empty', '#settings-api-key');

await paste(KEY);
await shot('anthropic-pasted', '#settings-api-key', LIGHT);

// The check, held open while it is captured: the field locked, the button saying so.
await hold();
await connect();
await says(/Checking/);
await pause(200);
await shot('anthropic-checking', () => says(/Checking/), LIGHT);
await answers('rejected');
await release();

// Each way a check can fail, said under the field.
await says(/didn’t accept this key/);
await pause(250);
await shot('anthropic-rejected', () => says(/didn’t accept this key/));

// Enter checks the key as Connect does.
await answers('no-credit');
await keyInput().press('Enter');
await says(/needs credit/);
await pause(250);
await shot('anthropic-no-credit', () => says(/needs credit/), LIGHT);

await answers('offline');
await connect();
await says(/Couldn’t reach/);
await pause(250);
await shot('anthropic-offline', () => says(/Couldn’t reach/), LIGHT);

// Passes, and is saved.
await answers('pass');
await connect();
await win.locator('#settings-key-replace').waitFor({ timeout: 20000 });
await says(/Connected to Anthropic/);
await pause(300);
await shot('anthropic-connected', () => says(/Connected to Anthropic/));

// Replacing: an empty field under the key in use, with a way back.
await win.locator('#settings-key-replace').click();
await keyInput().waitFor();
await pause(250);
await shot('anthropic-replacing', '#settings-api-key', LIGHT);
// A new key that can't be checked yet: the key in use stays, and nothing offers to save over it.
await paste(NEW_KEY);
await answers('offline');
await connect();
await says(/Couldn’t reach/);
await pause(250);
await shot('anthropic-replacing-offline', () => says(/stays in place/), LIGHT);
await answers('pass');
await button(/^\s*Cancel\s*$/).click();
await win.locator('#settings-key-replace').waitFor();
await app.close();

// ---- The next time the app starts: the key is saved, and nothing has checked it since ----
await launch();
await openSettings('Anthropic');
await win.locator('#settings-key-replace').waitFor();
await pause(300);
await shot('anthropic-saved', '#settings-key-replace', LIGHT);
// Checked again after the account ran out of credit.
await answers('no-credit');
await win.locator('#settings-status-action').click();
await says(/needs credit/);
await pause(300);
await shot('anthropic-saved-no-credit', () => says(/needs credit/), LIGHT);
// Replacing it: the saved key's status stays as context, and the new key's Connect is the one next step.
await win.locator('#settings-key-replace').click();
await paste(NEW_KEY);
await pause(250);
await shot('anthropic-saved-replacing', () => says(/stays in place/), LIGHT);
await button(/^\s*Cancel\s*$/).click();
await win.locator('#settings-key-replace').waitFor();

// The other hosted provider, with a key typed and Settings closed: what happens to the key is asked.
await modal().getByRole('tab', { name: 'OpenAI', exact: true }).click();
await keyInput().waitFor();
await pause(300);
await shot('openai-empty', '#settings-api-key', LIGHT);
// An Anthropic key pasted here is caught before anything is sent, with a way to move it to its own tab.
await paste(KEY);
await connect();
await says(/looks like an Anthropic key/);
await pause(250);
await shot('openai-anthropic-key', () => says(/nothing was sent/), LIGHT);
await paste(OPENAI_KEY);
await win.keyboard.press('Escape');
await win.getByRole('button', { name: 'Keep editing' }).waitFor();
await pause(300);
await shot('close-typed', '.modal >> text=Keep editing', LIGHT, { full: true });
await win.getByRole('button', { name: 'Keep editing' }).click();
await pause(200);

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`ai-key capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');

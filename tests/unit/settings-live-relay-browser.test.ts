/**
 * App settings › General › Live session relay (#4211): shows the relay sessions this app hosts go through (the default
 * until another is saved), saves another address and resets to the default, says why an address is refused without
 * saving it, and says when `SITEORIGIN_LIVE_RELAY_URL` overrides the setting. The real Settings dialog and store run in
 * a real browser over a fake preload bridge.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://settings-live-relay.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SettingsModal } from ${src('renderer/src/panels/SettingsModal')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  'window.mount = (liveRelayUrl) => {',
  "  const settings = { appearance: 'system', developerMode: false, externalEditor: { kind: 'system' }, gitSnapshots: false, liveRelayUrl, shortcuts: { askAi: 'Mod+J' }, ai: { provider: 'openai', models: { openai: 'm', anthropic: 'm', local: '' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} }, sendOnEnter: true, setupAcknowledged: false } };",
  '  window.bridge.settings = settings;',
  "  flushSync(() => useStore.setState({ settings, providers: [], modal: { kind: 'settings', tab: 'general' } }));",
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(SettingsModal)));",
  '};'
].join('\n');

const bridge = (env: string | null) => `
  window.bridge = { calls: [], settings: null };
  const b = window.bridge;
  const answers = {
    'app.liveRelayEnv': () => ${JSON.stringify(env)},
    'app.setSettings': (patch) => { b.settings = { ...b.settings, ...patch }; return b.settings; },
    'ai.localModels': () => ({ ok: false, models: [], message: 'Offline.' }),
    'ai.localContext': () => ({ server: '', reportedWindow: null }),
    'ai.providers': () => []
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on') return () => {};
      b.calls.push([path, ...args]);
      return Promise.resolve(answers[path] ? answers[path](...args) : undefined);
    }
  });
  window.builder = any('');
`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'settings-live-relay',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The settings dialog did not bundle');
  return chunk.code;
}

type Bridge = { calls: Array<[string, ...unknown[]]> };

describe.skipIf(!browserInstalled)('choosing the live session relay, from Settings (#4211)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  const mount = async (saved: string | null, env: string | null = null) => {
    context = await browser.newContext({ viewport: { width: 1000, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${bridge(env)}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate((s) => (globalThis as unknown as { mount(s: unknown): void }).mount(s), saved);
  };
  const saves = () =>
    page.evaluate(() =>
      (globalThis as unknown as { bridge: Bridge }).bridge.calls.filter((c) => c[0] === 'app.setSettings').map((c) => c[1])
    );
  const field = () => page.locator('#settings-live-relay-input');
  const note = () => page.locator('#settings-live-relay-note');

  beforeEach(() => {
    errors = [];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('shows the default relay when none is saved, and saves another address in its normal form', async () => {
    await mount(null);
    await expect.poll(() => note().textContent()).toContain('https://siteorigin.link');
    expect(await field().inputValue()).toBe('');
    expect(await field().getAttribute('placeholder')).toBe('https://siteorigin.link');
    await field().fill('  http://Relay.LOCALHOST:8787/ ');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(saves).toEqual([{ liveRelayUrl: 'http://relay.localhost:8787' }]);
    await expect.poll(() => field().inputValue()).toBe('http://relay.localhost:8787');
    expect(await note().textContent()).toContain('http://relay.localhost:8787');
  });

  it('says why an address is refused, beside the field, and does not save it', async () => {
    await mount('https://relay.example.com');
    await field().fill('siteorigin.link/path');
    await field().press('Enter');
    await expect.poll(() => note().textContent()).toContain('Enter only the relay’s address');
    expect(await page.locator('#settings-live-relay-note.field-error').count()).toBe(1);
    expect(await saves()).toEqual([]);
    await field().fill('ftp://relay.example.com');
    await field().press('Enter');
    await expect.poll(() => note().textContent()).toContain('http:// or https://');
    expect(await saves()).toEqual([]);
  });

  it('goes back to the default', async () => {
    await mount('https://relay.example.com');
    expect(await field().inputValue()).toBe('https://relay.example.com');
    await page.getByRole('button', { name: 'Use default' }).click();
    await expect.poll(saves).toEqual([{ liveRelayUrl: null }]);
    await expect.poll(() => field().inputValue()).toBe('');
    expect(await note().textContent()).toContain('https://siteorigin.link');
  });

  it('says when SITEORIGIN_LIVE_RELAY_URL overrides what is saved', async () => {
    await mount('https://relay.example.com', 'http://relay.localhost:8787');
    await expect.poll(() => note().textContent()).toContain('SITEORIGIN_LIVE_RELAY_URL is set');
    expect(await note().textContent()).toContain('http://relay.localhost:8787');
    expect(await note().textContent()).not.toContain('Sessions you host go through');
  });

  it('does not call an unusable saved address the one in use', async () => {
    await mount('https://relay.example.com/path');
    await expect.poll(() => note().textContent()).toContain('The saved address can’t be used');
    expect(await note().textContent()).not.toContain('Sessions you host go through');
  });
});

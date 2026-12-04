/**
 * Setting a provider up in Settings makes it the one Chat uses while the one in use can't take a message, and
 * Settings names the provider in use and offers to switch to the one on screen (#1855). Before this, a key saved for
 * Anthropic left Chat (and the Share menu's Allow AI editing) on an OpenAI with no key. The real Settings dialog and
 * store run in a real browser over a fake preload bridge that records what it is asked.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProviderStatus } from '@shared/api';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://settings-provider-activation.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const hosted = (id: 'openai' | 'anthropic', configured: boolean): ProviderStatus => ({
  id,
  label: id === 'openai' ? 'OpenAI' : 'Anthropic',
  configured,
  source: configured ? 'stored' : null,
  storage: 'local-file',
  models: id === 'openai' ? [{ id: 'gpt-a', label: 'GPT A' }] : [{ id: 'claude-a', label: 'Claude A' }]
});
const local = (check?: ProviderStatus['check']): ProviderStatus => ({ id: 'local', label: 'Local model', configured: true, source: null, storage: 'local-file', models: [], ...(check ? { check } : {}) });

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SettingsModal } from ${src('renderer/src/panels/SettingsModal')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { hostAiProblem } from ${src('renderer/src/lib/live-session')};`,
  `import { ConfirmHost } from ${src('renderer/src/components/ConfirmDialog')};`,
  'window.mount = (providers, provider, viewed) => {',
  "  const settings = { appearance: 'system', developerMode: false, externalEditor: { kind: 'system' }, gitSnapshots: false, liveRelayUrl: null, shortcuts: { askAi: 'Mod+J' }, ai: { provider, models: { openai: 'gpt-a', anthropic: 'claude-a', local: '' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} }, sendOnEnter: true, setupAcknowledged: false } };",
  '  window.bridge.settings = settings;',
  '  window.bridge.providers = providers;',
  "  flushSync(() => useStore.setState({ settings, providers, modal: { kind: 'settings', tab: 'ai', provider: viewed } }));",
  "  flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h(SettingsModal), h(ConfirmHost))));",
  '};',
  // What the Share menu says beside Allow AI editing, from the same store.
  'window.so = { provider: () => useStore.getState().settings.ai.provider, shareProblem: () => { const s = useStore.getState(); return hostAiProblem(s.providers, s.settings); }, setProviders: (providers) => useStore.setState({ providers }) };'
].join('\n');

/** The preload bridge: settings writes and key saves are applied as main applies them, and every call is recorded. */
const BRIDGE = `
  window.bridge = { calls: [], test: { ok: true, message: 'Connected. first-model answered a test chat request.' } };
  const b = window.bridge;
  const answers = (b.answers = {
    'app.setSettings': (patch) => {
      const ai = b.settings.ai;
      b.settings = { ...b.settings, ai: { ...ai, ...(patch.ai ?? {}), models: { ...ai.models, ...(patch.ai?.models ?? {}) }, local: ai.local } };
      return b.settings;
    },
    'app.getSettings': () => b.settings,
    'ai.providers': () => b.providers,
    'ai.setKey': (id, key) => (b.providers = b.providers.map((p) => (p.id === id ? { ...p, configured: !!key, source: key ? 'stored' : null } : p))),
    'ai.testProvider': () => b.test,
    'ai.localModels': () => ({ ok: true, models: ['first-model'], server: 'http://127.0.0.1:9/v1' })
  });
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
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'settings-provider-activation',
        enforce: 'pre',
        resolveId: (id, importer) => (id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null),
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The settings dialog did not bundle');
  return chunk.code;
}

type Call = [string, ...unknown[]];
const KEY = `sk-ant-api03-${'NotARealKey_0123456789-'.repeat(4)}`;

describe.skipIf(!browserInstalled)('the provider in use, from Settings (#1855)', { timeout: 30_000 }, () => {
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

  const mount = async (providers: ProviderStatus[], provider: 'openai' | 'anthropic' | 'local' | null, viewed: 'openai' | 'anthropic' | 'local') => {
    context = await browser.newContext({ viewport: { width: 1000, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>` })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate(([list, p, v]) => (globalThis as unknown as { mount(...a: unknown[]): void }).mount(list, p, v), [providers, provider, viewed] as unknown[]);
  };
  const providerWrites = () =>
    page.evaluate(() =>
      (globalThis as unknown as { bridge: { calls: Call[] } }).bridge.calls
        .filter((c) => c[0] === 'app.setSettings' && (c[1] as { ai?: { provider?: string } }).ai?.provider !== undefined)
        .map((c) => (c[1] as { ai: { provider: string } }).ai.provider)
    );
  const active = () => page.locator('#settings-provider-active');
  const provider = () => page.evaluate('so.provider()');
  const shareProblem = () => page.evaluate('so.shareProblem()');
  const configured = (id: string) => page.evaluate((p) => (globalThis as unknown as { bridge: { providers: ProviderStatus[] } }).bridge.providers.find((x) => x.id === p)?.configured, id);

  beforeEach(() => {
    errors = [];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('switches Chat to Anthropic once its key is saved while OpenAI has none, so Share can allow AI editing', async () => {
    await mount([hosted('openai', false), hosted('anthropic', false), local()], 'openai', 'openai');
    expect(await shareProblem()).toBe('Connect an AI provider in App settings to let collaborators use AI.');
    await active().filter({ hasText: 'Chat uses OpenAI, which isn’t set up yet.' }).waitFor();

    // Looking at Anthropic's setup switches nothing.
    await page.getByRole('tab', { name: 'Anthropic', exact: true }).click();
    await active().filter({ hasText: 'Chat uses OpenAI, which isn’t set up. Set up Anthropic below to use it instead.' }).waitFor();
    expect(await providerWrites()).toEqual([]);

    await page.locator('#settings-api-key').fill(KEY);
    await page.getByRole('button', { name: 'Save key', exact: true }).click();
    await expect.poll(provider).toBe('anthropic');
    expect(await providerWrites()).toEqual(['anthropic']);
    await active().filter({ hasText: 'Chat uses Anthropic.' }).waitFor();
    expect(await shareProblem()).toBeNull();
  });

  it('leaves a provider in use that is set up alone, and switches only when Use is pressed', async () => {
    await mount([hosted('openai', true), hosted('anthropic', false), local()], 'openai', 'anthropic');
    await page.locator('#settings-api-key').fill(KEY);
    await page.getByRole('button', { name: 'Save key', exact: true }).click();
    const use = page.getByRole('button', { name: 'Use Anthropic', exact: true });
    await use.waitFor();
    expect(await providerWrites()).toEqual([]);
    expect(await provider()).toBe('openai');
    await active().filter({ hasText: 'Chat uses OpenAI.' }).waitFor();

    await use.click();
    await expect.poll(provider).toBe('anthropic');
    await active().filter({ hasText: 'Chat uses Anthropic.' }).waitFor();
    expect(await use.count()).toBe(0);
  });

  it('switches to a local server only once its saved setup passes a connection test', async () => {
    await mount([hosted('openai', false), hosted('anthropic', false), local()], 'openai', 'local');
    // The address alone is not proof: the server answers, but nothing is switched until the test passes.
    await page.getByRole('button', { name: 'Use Local model', exact: true }).waitFor();
    await page.evaluate("bridge.test = { ok: false, stage: 'chat', message: 'The model did not answer.' }");
    await page.locator('.settings-status').getByRole('button', { name: 'Test connection' }).click();
    await page.locator('#settings-connection').filter({ hasText: 'The model did not answer' }).waitFor();
    expect(await providerWrites()).toEqual([]);
    // A server whose model just failed to answer is not offered either.
    expect(await page.getByRole('button', { name: 'Use Local model', exact: true }).count()).toBe(0);
    await active().filter({ hasText: 'Once Local model answers, you can use it instead.' }).waitFor();

    await page.evaluate("bridge.test = { ok: true, message: 'Connected. first-model answered a test chat request.' }");
    await page.locator('.settings-status').getByRole('button', { name: /Test connection|Try again/ }).click();
    await expect.poll(provider).toBe('local');
    expect(await providerWrites()).toEqual(['local']);
    await active().filter({ hasText: 'Chat uses Local model.' }).waitFor();
  });

  it('claims only what a lookup showed, and sends an account with no credit to billing (#3388)', async () => {
    await mount([hosted('openai', false), hosted('anthropic', true), local()], 'anthropic', 'anthropic');
    const status = page.locator('.settings-status');
    await page.evaluate("bridge.test = { ok: true, message: 'Connected. claude-a is available.', checked: 'model' }");
    await status.getByRole('button', { name: 'Test connection' }).click();
    await status.filter({ hasText: 'The key is valid. Builder can’t see your credit until the first message.' }).waitFor();
    expect(await status.textContent()).not.toContain('responded');

    await page.evaluate("bridge.test = { ok: false, message: 'The provider account has no remaining credit or quota.', billing: true }");
    await status.getByRole('button', { name: 'Test connection' }).click();
    await status.filter({ hasText: 'Check this account’s billing' }).waitFor();
    await status.getByRole('button', { name: 'Open billing' }).click();
    const opened = await page.evaluate(() => (globalThis as unknown as { bridge: { calls: Call[] } }).bridge.calls.filter((c) => c[0] === 'app.openExternal').map((c) => c[1]));
    expect(opened).toEqual(['https://platform.claude.com/settings/billing']);
    await page.evaluate("bridge.test = { ok: true, message: 'Connected. claude-a answered.', checked: 'chat' }");
    await status.getByRole('button', { name: 'Test again' }).click();
    await status.filter({ hasText: 'responded.' }).waitFor();
  });

  it('saves a key that failed its test without switching Chat to it, and still offers Use', async () => {
    await mount([hosted('openai', false), hosted('anthropic', false), local()], 'openai', 'anthropic');
    await page.locator('#settings-api-key').fill(KEY);
    await page.evaluate("bridge.test = { ok: false, message: 'Incorrect API key provided.' }");
    await page.locator('.settings-status').getByRole('button', { name: 'Test this key' }).click();
    await page.locator('#settings-connection').filter({ hasText: 'didn’t accept this key' }).waitFor();
    await page.getByRole('button', { name: 'Save key', exact: true }).click();
    await page.getByRole('button', { name: 'Use Anthropic', exact: true }).waitFor();
    expect(await configured('anthropic')).toBe(true);
    expect(await providerWrites()).toEqual([]);
    expect(await provider()).toBe('openai');
  });

  it('never switches to a local server for its key alone', async () => {
    await mount([hosted('openai', false), hosted('anthropic', false), local()], 'openai', 'local');
    await page.getByRole('button', { name: 'Use Local model', exact: true }).waitFor();
    // Opened however it starts: clicking its summary would close it if it were open already.
    await page.evaluate("document.querySelector('details.settings-advanced').open = true");
    await page.locator('#settings-api-key').fill('local-server-key-0123456789');
    await page.getByRole('button', { name: 'Save key', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as { bridge: { calls: Call[] } }).bridge.calls.filter((c) => c[0] === 'ai.setKey').length)).toBe(1);
    await page.locator('#settings-api-key').waitFor({ state: 'detached' });
    expect(await providerWrites()).toEqual([]);
  });

  it('does not offer a local server whose last check failed', async () => {
    await mount([hosted('openai', false), hosted('anthropic', false), local({ ok: false, stage: 'chat', message: 'The model did not answer.' })], 'openai', 'local');
    await page.locator('#settings-connection').filter({ hasText: 'Server reachable' }).waitFor();
    expect(await page.getByRole('button', { name: 'Use Local model', exact: true }).count()).toBe(0);
  });

  it('says when no provider is chosen, and offers the one on screen that is set up', async () => {
    await mount([hosted('openai', true), hosted('anthropic', false), local()], null, 'openai');
    await active().filter({ hasText: 'Chat has no provider chosen yet.' }).waitFor();
    await page.getByRole('button', { name: 'Use OpenAI', exact: true }).click();
    await expect.poll(provider).toBe('openai');
    await active().filter({ hasText: 'Chat uses OpenAI.' }).waitFor();
  });

  it('turns the local model off, leaving Chat with no provider, and lets it be used again (#2906)', async () => {
    await mount([hosted('openai', false), hosted('anthropic', false), local()], 'local', 'local');
    await active().filter({ hasText: 'Chat uses Local model.' }).waitFor();
    await page.getByRole('button', { name: 'Turn off AI', exact: true }).click();
    await expect.poll(provider).toBeNull();
    expect(await providerWrites()).toEqual([null]);
    await active().filter({ hasText: 'Chat has no provider chosen yet.' }).waitFor();
    expect(await page.getByRole('button', { name: 'Turn off AI', exact: true }).count()).toBe(0);
    expect(await shareProblem()).toBe('Connect an AI provider in App settings to let collaborators use AI.');

    await page.getByRole('button', { name: 'Use Local model', exact: true }).click();
    await expect.poll(provider).toBe('local');
    await active().filter({ hasText: 'Chat uses Local model.' }).waitFor();
  });

  it('keeps AI off when a connection test started before turning it off passes afterwards (#2906)', async () => {
    await mount([hosted('openai', false), hosted('anthropic', false), local()], 'local', 'local');
    await page.evaluate("bridge.test = new Promise((r) => (bridge.release = r)); 0");
    await page.locator('.settings-status').getByRole('button', { name: /Test connection|Try again/ }).click();
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as { bridge: { calls: Call[] } }).bridge.calls.some((c) => c[0] === 'ai.testProvider'))).toBe(true);
    await page.getByRole('button', { name: 'Turn off AI', exact: true }).click();
    await expect.poll(provider).toBeNull();
    await page.evaluate("bridge.release({ ok: true, message: 'Connected. first-model answered a test chat request.' })");
    await active().filter({ hasText: 'Chat has no provider chosen yet.' }).waitFor();
    await page.waitForTimeout(200);
    expect(await provider()).toBeNull();
    expect(await providerWrites()).toEqual([null]);
  });

  it('does not turn AI off while a key is still being saved, so the save cannot switch Chat back on (#2906)', async () => {
    await mount([hosted('openai', false), hosted('anthropic', false), local()], 'local', 'anthropic');
    await page.evaluate("const set = bridge.answers['ai.setKey']; bridge.answers['ai.setKey'] = (...a) => new Promise((r) => (bridge.release = () => r(set(...a)))); 0");
    await page.locator('#settings-api-key').fill(KEY);
    await page.getByRole('button', { name: 'Save key', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as { bridge: { calls: Call[] } }).bridge.calls.some((c) => c[0] === 'ai.setKey'))).toBe(true);
    const turnOff = page.getByRole('button', { name: 'Turn off AI', exact: true });
    await expect.poll(() => turnOff.getAttribute('aria-disabled')).toBe('true');
    expect(await turnOff.getAttribute('aria-description')).toBe('Available once the key has finished saving.');
    // Pressed anyway (aria-disabled leaves it focusable and clickable), it does nothing.
    await turnOff.click({ force: true });
    await page.waitForTimeout(100);
    expect(await providerWrites()).toEqual([]);
    await page.evaluate('bridge.release()');
    await page.locator('#settings-key-replace').waitFor();
    expect(await provider()).toBe('local');

    await page.getByRole('button', { name: 'Turn off AI', exact: true }).click();
    await expect.poll(provider).toBeNull();
    expect(await providerWrites()).toEqual([null]);
  });

  it('turns off a provider in use from another provider’s tab, with no key for it (#2906)', async () => {
    await mount([hosted('openai', false), hosted('anthropic', false), local()], 'local', 'openai');
    await active().filter({ hasText: 'Chat uses Local model.' }).waitFor();
    await page.getByRole('button', { name: 'Turn off AI', exact: true }).click();
    await expect.poll(provider).toBeNull();
    await active().filter({ hasText: 'Chat has no provider chosen yet.' }).waitFor();
  });

  it('switches to the one key Save and close saves, and leaves the choice open when it saves two', async () => {
    await mount([hosted('openai', false), hosted('anthropic', false), local()], 'openai', 'anthropic');
    await page.locator('#settings-api-key').fill(KEY);
    await page.locator('button.btn', { hasText: /^Close$/ }).click();
    await page.getByRole('button', { name: 'Save and close', exact: true }).click();
    await expect.poll(provider).toBe('anthropic');
    expect(await providerWrites()).toEqual(['anthropic']);
    await context.close();

    await mount([hosted('openai', false), hosted('anthropic', false), local()], 'local', 'anthropic');
    // Local is in use and set up here, so this pass checks only that two saves choose nothing.
    await page.evaluate("bridge.providers = bridge.providers.map((p) => p.id === 'local' ? { ...p, configured: false } : p)");
    await page.evaluate("so.setProviders(bridge.providers)");
    await page.locator('#settings-api-key').fill(KEY);
    await page.getByRole('tab', { name: 'OpenAI', exact: true }).click();
    await page.locator('#settings-api-key').fill(`sk-proj-${'NotARealKey0123456789'.repeat(2)}`);
    await page.locator('button.btn', { hasText: /^Close$/ }).click();
    await page.getByRole('button', { name: 'Save and close', exact: true }).click();
    await expect.poll(() => configured('openai')).toBe(true);
    await expect.poll(() => configured('anthropic')).toBe(true);
    expect(await providerWrites()).toEqual([]);
  });
});

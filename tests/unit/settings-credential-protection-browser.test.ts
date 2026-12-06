/**
 * App settings › General › Saved keys and passwords (#3200): the switch that encrypts saved credentials with a key the
 * operating system keeps. Off until it is turned on, it moves once main has rewritten the files, names this system's own
 * key store, says why a change or a read did not work, and cannot be changed in an automated launch. The AI assistant tab
 * says when saved keys are locked, rather than that there are none. The real Settings dialog and store run in a real
 * browser over a fake preload bridge.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CredentialProtection, ProviderStatus } from '@shared/api';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://settings-credential-protection.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const provider = (id: 'openai' | 'anthropic', more: Partial<ProviderStatus> = {}): ProviderStatus => ({
  id,
  label: id === 'openai' ? 'OpenAI' : 'Anthropic',
  configured: false,
  source: null,
  storage: 'local-file',
  models: [{ id: 'm', label: 'M' }],
  ...more
});

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SettingsModal } from ${src('renderer/src/panels/SettingsModal')};`,
  `import { getConfirm, useStore } from ${src('renderer/src/store')};`,
  'window.confirming = () => getConfirm()?.confirmLabel;',
  'window.mount = (tab, providers, ai) => {',
  "  const settings = { appearance: 'system', developerMode: false, externalEditor: { kind: 'system' }, gitSnapshots: false, liveRelayUrl: null, shortcuts: { askAi: 'Mod+J' }, ai: { provider: 'openai', models: { openai: 'm', anthropic: 'm', local: '' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} }, sendOnEnter: true, setupAcknowledged: false, ...ai } };",
  '  window.bridge.providers = providers;',
  "  flushSync(() => useStore.setState({ settings, providers, modal: { kind: 'settings', tab } }));",
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(SettingsModal)));",
  '};'
].join('\n');

/** The preload bridge: a change waits for `release`, then answers as main would. */
const bridge = (platform: string, start: CredentialProtection) => `
  window.bridge = { calls: [], providers: [], now: ${JSON.stringify(start)}, failWith: null, release: null };
  const b = window.bridge;
  const answers = {
    'app.credentialProtection': () => b.now,
    'app.setCredentialProtection': (on) => new Promise((done) => {
      b.release = () => { if (!b.failWith) b.now = { ...b.now, on }; done({ ...b.now, ...(b.failWith ? { failed: b.failWith } : {}) }); };
    }),
    'ai.localModels': () => ({ ok: false, models: [], message: 'Offline.' }),
    'ai.localContext': () => ({ server: '', reportedWindow: null }),
    'ai.providers': () => b.providers
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? ${JSON.stringify(platform)} : any(path ? path + '.' + key : key)),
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
        name: 'settings-credential-protection',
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

type Bridge = { calls: Array<[string, ...unknown[]]>; failWith: string | null; release: (() => void) | null };
const OFF: CredentialProtection = { on: false, available: true, problem: null };

describe.skipIf(!browserInstalled)('encrypting saved credentials, from Settings (#3200)', { timeout: 30_000 }, () => {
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

  const mount = async ({
    platform = 'darwin',
    start = OFF,
    tab = 'general',
    providers = [provider('openai'), provider('anthropic')],
    ai = {}
  }: { platform?: string; start?: CredentialProtection; tab?: 'general' | 'ai'; providers?: ProviderStatus[]; ai?: object } = {}) => {
    context = await browser.newContext({ viewport: { width: 1000, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${bridge(platform, start)}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate(([t, p, a]) => (globalThis as unknown as { mount(...a: unknown[]): void }).mount(t, p, a), [
      tab,
      providers,
      ai
    ] as unknown[]);
  };
  const changes = () =>
    page.evaluate(() =>
      (globalThis as unknown as { bridge: Bridge }).bridge.calls.filter((c) => c[0] === 'app.setCredentialProtection').map((c) => c[1])
    );
  const release = (failWith: string | null = null) =>
    page.evaluate((f) => {
      const b = (globalThis as unknown as { bridge: Bridge }).bridge;
      b.failWith = f;
      b.release!();
    }, failWith);
  const row = () => page.locator('#settings-credential-protection');

  beforeEach(() => {
    errors = [];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('starts off and asks for nothing, then turns on and off again once the files are rewritten', async () => {
    await mount();
    const toggle = page.getByRole('switch', { name: 'Encrypt with the macOS Keychain' });
    await expect.poll(() => toggle.isEnabled()).toBe(true);
    expect(await toggle.getAttribute('aria-checked')).toBe('false');
    expect(await changes()).toEqual([]);

    await toggle.click();
    await page.getByRole('status').filter({ hasText: 'Encrypting saved keys and passwords…' }).waitFor();
    // Not on before it is done, and a second press asks for nothing more.
    expect(await toggle.getAttribute('aria-checked')).toBe('false');
    await toggle.click();
    expect(await changes()).toEqual([true]);
    const asked = () =>
      page.evaluate(() => (globalThis as unknown as { bridge: Bridge }).bridge.calls.filter((c) => c[0] === 'ai.providers').length);
    const before = await asked();
    await release();
    await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('true');
    // Keys that were locked may be readable now.
    await expect.poll(asked).toBe(before + 1);

    await toggle.click();
    await page.getByRole('status').filter({ hasText: 'Turning encryption off…' }).waitFor();
    expect(await toggle.getAttribute('aria-checked')).toBe('true');
    await release();
    await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('false');
    expect(await changes()).toEqual([true, false]);
  });

  it('stays as it was and says why when the system gave no key', async () => {
    await mount({ platform: 'linux' });
    await page.getByRole('switch', { name: 'Encrypt with your desktop’s keyring' }).click();
    await release('Nothing was changed: no keyring answered on this desktop.');
    await page.getByRole('alert').filter({ hasText: 'Nothing was changed: no keyring answered on this desktop.' }).waitFor();
    expect(await row().getAttribute('aria-checked')).toBe('false');
    expect(await row().isEnabled()).toBe(true);
  });

  it('stays on, saying so, while saved credentials are locked', async () => {
    await mount({ platform: 'win32', start: { on: true, available: true, problem: 'Your API keys are locked. Open it again.' } });
    await page.getByRole('alert').filter({ hasText: 'Your API keys are locked.' }).waitFor();
    expect(await page.getByRole('switch', { name: 'Encrypt with Windows data protection' }).getAttribute('aria-checked')).toBe('true');
    expect(await row().isEnabled()).toBe(true);
  });

  it('cannot be changed in an automated launch', async () => {
    await mount({ start: { on: true, available: false, problem: null } });
    await page.getByText('Encryption can’t be changed in an automated launch.').waitFor();
    expect(await row().isDisabled()).toBe(true);
    expect(await row().getAttribute('aria-checked')).toBe('true');
  });

  it('says in the AI assistant tab that saved keys are locked, and takes no new key meanwhile', async () => {
    const locked = { keysProblem: 'Your API keys are locked. Quit SiteOrigin Builder, open it again.' };
    await mount({ tab: 'ai', providers: [provider('openai', locked), provider('anthropic', locked)] });
    // The closed row says so, and its setup says why (#3393).
    await page.locator('#settings-provider-openai-toggle').filter({ hasText: 'Key can’t be read' }).click();
    await page.getByText('Your saved keys can’t be read').waitFor();
    await page.getByText(locked.keysProblem).waitFor();
    expect(await page.getByRole('button', { name: /^Get an OpenAI key/ }).count()).toBe(0);
    // The default model hint points to the locked keys, not at a key to add (#3998).
    await page
      .locator('#settings-default-model-note')
      .filter({ hasText: /saved key can’t be read, so new chats can’t start/ })
      .waitFor();
    expect(await page.getByText(/Add one (above|below)/).count()).toBe(0);
    await page.locator('#settings-api-key').fill('sk-proj-notARealKey');
    await page.getByText('A new key can’t be saved until your saved keys can be read.').waitFor();
    // Connect stays in place, unavailable, and pressing it or Enter sends and saves nothing (#3387).
    expect(await page.getByRole('button', { name: 'Connect', exact: true }).getAttribute('aria-disabled')).toBe('true');
    await page.getByRole('button', { name: 'Connect', exact: true }).click({ force: true });
    expect(await page.getByRole('button', { name: /^Get an OpenAI key/ }).count()).toBe(0);
    const saves = () =>
      page.evaluate(
        () => (globalThis as unknown as { bridge: Bridge }).bridge.calls.filter((c) => c[0] === 'ai.setKey' || c[0] === 'ai.connect').length
      );
    await page.locator('#settings-api-key').press('Enter');
    // Closing asks only whether to drop it.
    await page.keyboard.press('Escape');
    await expect
      .poll(() => page.evaluate(() => (globalThis as unknown as { confirming(): string | undefined }).confirming()))
      .toBe('Discard and close');
    expect(await saves()).toBe(0);
  });

  it('warns that a saved server key goes to a new machine before it knows whether there is one', async () => {
    const local = {
      provider: 'local',
      local: { baseURL: 'http://192.168.1.5:1234/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} }
    };
    for (const providers of [
      [],
      [{ ...provider('openai'), id: 'local', label: 'Local model', keysProblem: 'Your API keys are locked.' } as unknown as ProviderStatus]
    ]) {
      await context?.close();
      await mount({ tab: 'ai', providers, ai: local });
      // Its row is there before main has said how it stands, and opens to its setup (#3393).
      await page.locator('#settings-provider-local-toggle').click();
      await page.getByText('So does a server key saved before, once it can be read.').waitFor();
    }
  });
});

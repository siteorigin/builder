/**
 * Setting a provider up in Settings makes it the default while the default can't take a message (#1855), and the
 * Default model row says which model new chats start with whichever provider's setup is open (#3393). Before this, a key saved for
 * Anthropic left Chat (and the Share menu's Allow AI editing) on an OpenAI with no key. The real Settings dialog and
 * store run in a real browser over a fake preload bridge that records what it is asked.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProviderStatus } from '@shared/api';
import type { EditorModelInfo, EditorModelStatus, EditorPrecision } from '@shared/editor-models';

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
// The free SiteOrigin AI tier (#3865): always listed, choosable with nothing set up, and not a provider set up by the author.
const free = (serviceCheck?: ProviderStatus['serviceCheck']): ProviderStatus => ({
  id: 'siteorigin',
  label: 'SiteOrigin AI',
  configured: true,
  source: null,
  storage: 'local-file',
  models: [{ id: 'siteorigin-qwen4-35b-a3b', label: 'Studio Two' }],
  disclosure: 'SiteOrigin receives your messages.',
  ...(serviceCheck ? { serviceCheck } : {})
});
const local = (check?: ProviderStatus['check']): ProviderStatus => ({
  id: 'local',
  label: 'Local model',
  configured: true,
  source: null,
  storage: 'local-file',
  models: [],
  ...(check ? { check } : {})
});

function profile(target: EditorModelInfo['target'], precision: EditorPrecision, phase: EditorModelInfo['phase']): EditorModelInfo {
  const bytes = 1024 ** 3;
  return {
    target,
    precision,
    phase,
    version: 'test',
    bytes,
    memoryBytes: 3 * bytes,
    received: phase === 'available' ? 0 : phase === 'downloading' || phase === 'paused' ? bytes / 2 : bytes,
    inMemory: phase === 'ready',
    ...(phase === 'error' ? { error: 'Check your connection and try again.' } : {})
  };
}

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SettingsModal } from ${src('renderer/src/panels/SettingsModal')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { hostAiProblem } from ${src('renderer/src/lib/live-session')};`,
  `import { ConfirmHost } from ${src('renderer/src/components/ConfirmDialog')};`,
  'window.mount = (providers, provider, viewed, { enabled = true, baseURL = "http://127.0.0.1:9/v1", toolMode = "native", localModels, holdFirst = false, offlinePhase, editorModel, ampleMemory = false, offlineStatus, editorPrecision } = {}) => {',
  '  window.bridge.held = holdFirst;',
  '  if (localModels) window.bridge.answers["ai.localModels"] = () => localModels;',
  "  const settings = { appearance: 'system', developerMode: false, externalEditor: { kind: 'system' }, gitSnapshots: false, liveRelayUrl: null, shortcuts: { askAi: 'Mod+J' }, ai: { provider, models: { siteorigin: 'siteorigin-qwen4-35b-a3b', openai: 'gpt-a', anthropic: 'claude-a', local: '' }, local: { baseURL, allowRemote: false, toolMode, contextWindow: null, modelsByServer: {} }, sendOnEnter: true, setupAcknowledged: false, ...(enabled ? {} : { enabled: false }) } };",
  '  if (offlinePhase) {',
  '    const target = "local-2b";',
  '    const ready = offlinePhase === "ready";',
  '    Object.assign(settings.ai, { enabled: true, editorModel: target, editorPrecision, routing: ready ? "fixed" : "automatic" });',
  '    const installed = (target) => ({ target, precision: "q6", phase: "installed", inMemory: false, bytes: 1000, received: 1000, memoryBytes: 3 * 1024 ** 3, version: "test", canReload: false });',
  '    const models = [{ ...installed(target), inMemory: ready, phase: offlinePhase, canReload: offlinePhase === "error" }, installed("local-0.8b"), installed("local-4b")];',
  '    window.bridge.answers["app.editorModels"] = () => ({ sequence: 1, platform: "darwin-arm64", downloads: false, memory: { total: (ampleMemory ? 32 : 16) * 1024 ** 3, available: (ampleMemory ? 12 : 7) * 1024 ** 3 }, recommended: ampleMemory ? "local-4b" : target, recommendedPrecision: "q6", active: ready ? target : null, activePrecision: ready ? editorPrecision ?? "q6" : null, memoryTarget: 0, performance: "auto", resolvedPerformance: "balanced", models, ...offlineStatus });',
  '    window.setReplyBusy = (busy) => flushSync(() => useStore.setState({ aiRuns: busy ? { active: {} } : {} }));',
  '  }',
  '  window.bridge.settings = settings;',
  '  window.bridge.providers = providers;',
  "  flushSync(() => useStore.setState({ settings, providers, modal: { kind: 'settings', tab: 'ai', ...(viewed ? { provider: viewed } : {}), ...(editorModel ? { editorModel } : {}) } }));",
  "  flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h(SettingsModal), h(ConfirmHost))));",
  '};',
  // What the Share menu says beside Allow AI editing, from the same store.
  'window.so = { open: () => !!useStore.getState().modal, provider: () => useStore.getState().settings.ai.provider, enabled: () => useStore.getState().settings.ai.enabled !== false, shareProblem: () => { const s = useStore.getState(); return hostAiProblem(s.providers, s.settings); }, setProviders: (providers) => useStore.setState({ providers }) };'
].join('\n');

/** The preload bridge: settings writes and key saves are applied as main applies them, and every call is recorded. */
const BRIDGE = `
  window.bridge = { calls: [], test: { ok: true, message: 'Connected. first-model answered a test chat request.' }, connect: { ok: true, message: 'Connected. claude-a replied.' } };
  const b = window.bridge;
  const answers = (b.answers = {
    'app.setSettings': (patch) => {
      const ai = b.settings.ai;
      const models = { ...ai.models, ...patch.ai?.models };
      const local = { ...ai.local, ...patch.ai?.local };
      const saved = local.modelsByServer[local.baseURL];
      if (saved !== undefined) models.local = saved;
      b.settings = { ...b.settings, ai: { ...ai, ...patch.ai, models, local } };
      return b.settings;
    },
    'app.getSettings': () => b.settings,
    'ai.providers': () => b.providers,
    'ai.setKey': (id, key) => (b.providers = b.providers.map((p) => (p.id === id ? { ...p, configured: !!key, source: key ? 'stored' : null } : p))),
    // A check of a saved hosted key is what its card shows until the key changes, as main records it (#3387).
    'ai.testProvider': (id, key) => {
      const r = b.test;
      if (!key && id !== 'local' && r && typeof r.then !== 'function') {
        const check = { ok: r.ok, message: r.message, ...(r.billing ? { billing: true } : {}), ...(r.reason ? { reason: r.reason } : {}) };
        b.providers = b.providers.map((p) => (p.id === id ? { ...p, keyCheck: check } : p));
      }
      return r;
    },
    // Connect checks the typed key and saves it only once that passes (#3387).
    'ai.connect': async (id, key) => {
      const result = await b.connect;
      if (!result.ok) return { result };
      b.providers = b.providers.map((p) => (p.id === id ? { ...p, configured: true, source: 'stored', keyHint: key.slice(-4), keyCheck: { ok: true, message: result.message } } : p));
      return { result, providers: b.providers };
    },
    // Main answers nothing about the server while AI features are off.
    'ai.localModels': () => (b.held ? new Promise((r) => ((b.held = false), (b.release = r))) : b.settings.ai.enabled === false ? { ok: false, models: [], message: 'AI features are off, so nothing was sent.' } : { ok: true, models: ['first-model'], server: 'http://127.0.0.1:9/v1' })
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
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'settings-provider-activation',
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

  const mount = async (
    providers: ProviderStatus[],
    provider: 'openai' | 'anthropic' | 'local' | null,
    viewed?: 'openai' | 'anthropic' | 'local',
    before?: string,
    opts: {
      enabled?: boolean;
      baseURL?: string;
      toolMode?: string;
      holdFirst?: boolean;
      offlinePhase?: 'installed' | 'error' | 'ready';
      editorModel?: 'local-2b';
      ampleMemory?: boolean;
      offlineStatus?: Partial<EditorModelStatus>;
      editorPrecision?: EditorPrecision;
      localModels?: { ok: boolean; models: string[]; message?: string; server?: string };
    } = {}
  ) => {
    context = await browser.newContext({ viewport: { width: 1000, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    if (before) await page.evaluate(before);
    await page.evaluate(([list, p, v, on]) => (globalThis as unknown as { mount(...a: unknown[]): void }).mount(list, p, v, on), [
      providers,
      provider,
      viewed ?? null,
      opts
    ] as unknown[]);
  };
  const providerWrites = () =>
    page.evaluate(() =>
      (globalThis as unknown as { bridge: { calls: Call[] } }).bridge.calls
        .filter((c) => c[0] === 'app.setSettings' && (c[1] as { ai?: { provider?: string } }).ai?.provider !== undefined)
        .map((c) => (c[1] as { ai: { provider: string } }).ai.provider)
    );
  // The Default model row's note, the model it shows, and each provider's row in the Providers list (#3393).
  const defaultRow = () => page.locator('#settings-default-model-note');
  const defaultChoice = () => page.locator('#settings-default-model-select option:checked').textContent();
  const defaultOption = (label: string) => page.locator('#settings-default-model-select option', { hasText: label });
  const toggle = (id: 'openai' | 'anthropic' | 'local') => page.locator(`#settings-provider-${id}-toggle`);
  const reachable = () => page.locator('#settings-connection').filter({ hasText: 'Server reachable' }).waitFor();
  const provider = () => page.evaluate('so.provider()');
  const shareProblem = () => page.evaluate('so.shareProblem()');
  const enabled = () => page.evaluate('so.enabled()');
  const open = () => page.evaluate('so.open()');
  const asked = (method: string) =>
    page.evaluate((m) => (globalThis as unknown as { bridge: { calls: Call[] } }).bridge.calls.filter((c) => c[0] === m).length, method);
  const connect = () => page.getByRole('button', { name: /^(Connect|Try again)$/ }).click();
  const configured = (id: string) =>
    page.evaluate(
      (p) => (globalThis as unknown as { bridge: { providers: ProviderStatus[] } }).bridge.providers.find((x) => x.id === p)?.configured,
      id
    );

  beforeEach(() => {
    errors = [];
  });

  it.each(['installed', 'error'] as const)(
    'restarts a selected offline model after %s without changing Automatic or downloading',
    async (offlinePhase) => {
      await mount([free(), hosted('openai', true)], 'openai', undefined, undefined, { offlinePhase });
      const label = offlinePhase === 'installed' ? 'Start' : 'Reload';
      await page.getByRole('button', { name: label + ' Studio One 2B', exact: true }).click();
      const changes = () =>
        page.evaluate('window.bridge.calls.filter(([key]) => ["app.setSettings", "app.changeEditorModel"].includes(key))');
      await expect.poll(changes).toEqual([['app.changeEditorModel', 'local-2b', 'reload', 'q6']]);
      expect(await defaultChoice()).toBe('Automatic routing');
    }
  );

  it('opens at the offline model a chat asked for, with its action next (#6980)', async () => {
    await mount([free(), hosted('openai', false)], 'openai', undefined, undefined, { offlinePhase: 'installed', editorModel: 'local-2b' });
    const row = page.getByRole('group', { name: 'Studio One 2B', exact: true });
    await expect.poll(() => row.and(page.locator(':focus')).count()).toBe(1);
    await page.keyboard.press('Tab');
    const start = page.getByRole('button', { name: 'Start Studio One 2B', exact: true });
    expect(await start.and(page.locator(':focus')).count()).toBe(1);
    // Nothing starts until it is pressed.
    expect(await asked('app.changeEditorModel')).toBe(0);
    expect(await asked('app.setSettings')).toBe(0);
  });

  it('shows available memory and keeps Free memory disabled during a reply', async () => {
    await mount([free(), hosted('openai', true)], 'openai', undefined, undefined, { offlinePhase: 'ready' });
    const freeMemory = page.getByRole('button', { name: 'Free memory used by Studio One 2B', exact: true });
    await expect.poll(() => page.locator('.editor-model-memory').innerText()).toContain('16 GB of memory, with about 7 GB available');
    await page.evaluate('window.setReplyBusy(true)');
    expect(await freeMemory.isDisabled()).toBe(true);
    await page.evaluate('window.setReplyBusy(false)');
    await freeMemory.click();
    await expect
      .poll(() => page.evaluate('window.bridge.calls.filter(([key]) => ["app.setSettings", "app.changeEditorModel"].includes(key))'))
      .toEqual([['app.changeEditorModel', 'local-2b', 'unload', 'q6']]);
    expect(await defaultChoice()).toBe('Studio One');
  });

  it('offers all three sizes and switches new chats to the recommended 4B model without downloading it again', async () => {
    await mount([free(), hosted('openai', true)], 'openai', undefined, undefined, { offlinePhase: 'ready', ampleMemory: true });
    const rows = page.locator('[data-editor-model]');
    await expect.poll(() => rows.count()).toBe(3);
    expect((await rows.locator('.editor-model-title strong').allTextContents()).sort()).toEqual([
      'Studio One 0.8B',
      'Studio One 2B',
      'Studio One 4B'
    ]);
    const large = page.locator('[data-editor-model="local-4b"]');
    expect(await large.locator('.editor-model-tag').innerText()).toBe('Recommended');
    await large.getByRole('button', { name: 'Use Studio One 4B for new chats', exact: true }).click();
    await expect.poll(() => page.evaluate('window.bridge.settings.ai.editorModel')).toBe('local-4b');
    expect(await page.evaluate('window.bridge.settings.ai.editorPrecision')).toBe('q6');
    expect(await page.evaluate('window.bridge.settings.ai.routing')).toBe('fixed');
    expect(await asked('app.changeEditorModel')).toBe(0);
    expect(await defaultChoice()).toBe('Studio One');
  });

  it('offers one download per size by default and previews only the available precisions without saving', async () => {
    await mount([free()], 'openai', undefined, undefined, {
      offlinePhase: 'ready',
      offlineStatus: {
        downloads: true,
        recommended: 'local-4b',
        recommendedPrecision: 'q4',
        models: [
          profile('local-4b', 'q8', 'available'),
          profile('local-4b', 'q4', 'available'),
          profile('local-2b', 'q6', 'ready'),
          profile('local-0.8b', 'q4', 'available'),
          profile('local-0.8b', 'q6', 'available')
        ]
      }
    });
    const rows = page.locator('[data-editor-model]');
    await expect.poll(() => rows.count()).toBe(3);
    expect(await Promise.all((await rows.all()).map((item) => item.getAttribute('data-precision')))).toEqual(['q6', 'q6', 'q4']);
    const large = page.locator('[data-editor-model="local-4b"]');
    expect(await large.locator('.editor-model-tag').innerText()).toBe('Recommended');
    expect(await large.innerText()).toContain('About 3 GB of memory');
    const precision = page.getByLabel('Precision for Studio One 4B', { exact: true });
    expect(await precision.isVisible()).toBe(false);
    await page.locator('.editor-models summary').click();
    expect(await precision.inputValue()).toBe('q4');
    const small = page.getByLabel('Precision for Studio One 0.8B', { exact: true });
    expect(await small.inputValue()).toBe('q6');
    await small.selectOption('q4');
    expect(await page.locator('[data-editor-model="local-0.8b"]').getAttribute('data-precision')).toBe('q4');
    expect(await precision.inputValue()).toBe('q4');
    expect(await Promise.all((await precision.locator('option').all()).map((option) => option.getAttribute('value')))).toEqual([
      'q4',
      'q8'
    ]);
    await precision.selectOption('q8');
    expect(await large.getAttribute('data-precision')).toBe('q8');
    expect(await large.locator('.editor-model-tag').count()).toBe(0);
    expect(await asked('app.setSettings')).toBe(0);
    expect(await asked('app.changeEditorModel')).toBe(0);
    await large.getByRole('button', { name: /^Download Studio One 4B/ }).click();
    await expect
      .poll(() => page.evaluate('bridge.calls.filter(([k]) => k === "app.changeEditorModel")'))
      .toEqual([['app.changeEditorModel', 'local-4b', 'download', 'q8']]);
  });

  it('offers the recommended smaller download even with another precision active and advanced options closed', async () => {
    await mount([free()], 'openai', undefined, undefined, {
      offlinePhase: 'ready',
      editorPrecision: 'q8',
      offlineStatus: {
        downloads: true,
        recommendedPrecision: 'q4',
        memoryTarget: 3,
        models: [profile('local-2b', 'q4', 'available'), profile('local-2b', 'q6', 'available'), profile('local-2b', 'q8', 'ready')]
      }
    });
    const row = page.locator('[data-editor-model="local-2b"]');
    await expect.poll(() => row.getAttribute('data-precision')).toBe('q8');
    const suggestion = page.getByRole('button', { name: 'Preview the recommended 4-bit version of Studio One 2B' });
    expect(await suggestion.isVisible()).toBe(true);
    await suggestion.click();
    expect(await row.getAttribute('data-precision')).toBe('q4');
    expect(await suggestion.isVisible()).toBe(false);
    expect(await row.locator('[data-editor-precision="q4"] .editor-model-size').innerText()).toContain('download');
    expect(await row.locator('[data-editor-precision="q8"] .editor-model-size').innerText()).toContain('on disk');
    expect(await row.getByRole('button', { name: /^Free memory/ }).isVisible()).toBe(true);
    expect(await asked('app.changeEditorModel')).toBe(0);
    expect(await asked('app.setSettings')).toBe(0);
  });

  it('keeps the active and paused copies reachable while choosing another installed precision of the same size', async () => {
    await mount([free()], 'openai', undefined, undefined, {
      offlinePhase: 'ready',
      editorPrecision: 'q8',
      offlineStatus: {
        downloads: true,
        models: [profile('local-2b', 'q4', 'installed'), profile('local-2b', 'q6', 'paused'), profile('local-2b', 'q8', 'ready')]
      }
    });
    const row = page.locator('[data-editor-model="local-2b"]');
    await page.locator('.editor-models summary').click();
    const precision = page.getByLabel('Precision for Studio One 2B', { exact: true });
    expect(await precision.inputValue()).toBe('q8');
    await precision.selectOption('q4');
    await page.locator('.editor-models summary').click();
    expect(
      await row
        .locator('[data-editor-precision="q8"]')
        .getByRole('button', { name: /^Free memory/ })
        .isVisible()
    ).toBe(true);
    await row
      .locator('[data-editor-precision="q6"]')
      .getByRole('button', { name: /^Resume/ })
      .click();
    await expect
      .poll(() => page.evaluate('bridge.calls.filter(([k]) => k === "app.changeEditorModel")'))
      .toEqual([['app.changeEditorModel', 'local-2b', 'download', 'q6']]);
    await row
      .locator('[data-editor-precision="q4"]')
      .getByRole('button', { name: /^Use Studio One 2B/ })
      .click();
    await expect
      .poll(() => page.evaluate('bridge.calls.filter(([k]) => k === "app.setSettings")'))
      .toEqual([
        ['app.setSettings', { ai: { editorModel: 'local-2b', editorPrecision: 'q4', routing: 'fixed', setupAcknowledged: true } }]
      ]);
  });

  it('does not hide a download or another error when viewing a different precision', async () => {
    await mount([free()], 'openai', undefined, undefined, {
      offlinePhase: 'ready',
      offlineStatus: {
        downloads: true,
        models: [
          profile('local-2b', 'q6', 'ready'),
          profile('local-4b', 'q4', 'error'),
          profile('local-4b', 'q6', 'downloading'),
          profile('local-4b', 'q8', 'available')
        ]
      }
    });
    await page.locator('.editor-models summary').click();
    expect(await page.getByLabel('Working memory', { exact: true }).isDisabled()).toBe(true);
    await page.getByLabel('Precision for Studio One 4B', { exact: true }).selectOption('q8');
    const row = page.locator('[data-editor-model="local-4b"]');
    expect(await row.getByRole('alert').innerText()).toContain('Check your connection');
    expect(await row.getByRole('button', { name: /^Repair/ }).isDisabled()).toBe(true);
    expect(await row.getByRole('progressbar').isVisible()).toBe(true);
    await row.getByRole('button', { name: /^Pause/ }).click();
    await expect
      .poll(() => page.evaluate('bridge.calls.filter(([k]) => k === "app.changeEditorModel")'))
      .toEqual([['app.changeEditorModel', 'local-4b', 'pause', 'q6']]);
  });

  it.each(['darwin-arm64', 'linux-x64', 'win32-x64'] as const)(
    'changes working memory separately on %s only when idle',
    async (platform) => {
      await mount([free()], 'openai', undefined, undefined, { offlinePhase: 'ready', offlineStatus: { platform } });
      await page.locator('.editor-models summary').click();
      const target = page.getByLabel('Memory target', { exact: true });
      expect(await target.inputValue()).toBe('0');
      const memory = page.getByLabel('Working memory', { exact: true });
      expect(await memory.inputValue()).toBe('auto');
      expect(await memory.locator('option:checked').innerText()).toContain('Balanced');
      expect(await page.locator('.editor-models details').innerText()).toContain(platform === 'darwin-arm64' ? 'chunks' : 'batches');
      await page.evaluate('window.setReplyBusy(true)');
      expect(await memory.isDisabled()).toBe(true);
      expect(await target.isDisabled()).toBe(true);
      await page.evaluate('window.setReplyBusy(false)');
      await memory.selectOption('compact');
      await expect
        .poll(() => page.evaluate('bridge.calls.filter(([k]) => k === "app.setSettings")'))
        .toEqual([['app.setSettings', { ai: { editorPerformance: 'compact' } }]]);
      await target.selectOption('2');
      await expect.poll(() => page.evaluate('window.bridge.settings.ai.editorMemoryTarget')).toBe(2);
      expect(await page.locator('.editor-models').innerText()).toContain('Above your memory target.');
      expect(await asked('app.changeEditorModel')).toBe(0);
      expect(await defaultChoice()).toBe('Studio One');
    }
  );

  it('protects a Studio One reply from a change of default and opens the choice again when idle', async () => {
    await mount([free(), hosted('openai', true)], 'openai', undefined, undefined, { offlinePhase: 'ready' });
    const picker = page.locator('#settings-default-model-select');
    await expect.poll(defaultChoice).toBe('Studio One');
    await page.evaluate('window.setReplyBusy(true)');
    expect(await picker.isDisabled()).toBe(true);
    expect(await defaultChoice()).toBe('Studio One');
    await page.evaluate('window.setReplyBusy(false)');
    expect(await picker.isEnabled()).toBe(true);
    await picker.selectOption({ label: (await defaultOption('Studio Two').innerText()).trim() });
    await expect.poll(providerWrites).toEqual(['siteorigin']);
    expect(await page.evaluate('window.bridge.settings.ai.editorModel')).toBeNull();
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('makes Anthropic the default once its key connects while OpenAI has none, so Share can allow AI editing', async () => {
    await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'openai', 'openai');
    expect(await shareProblem()).toBe('Connect an AI provider in App settings to let collaborators use AI.');
    await defaultRow().filter({ hasText: 'OpenAI isn’t set up, so new chats can’t start.' }).waitFor();

    // Opening Anthropic's setup switches nothing, and the row above says the same.
    await toggle('anthropic').click();
    expect(await toggle('anthropic').getAttribute('aria-expanded')).toBe('true');
    expect(await toggle('openai').getAttribute('aria-expanded')).toBe('false');
    await defaultRow().filter({ hasText: 'OpenAI isn’t set up, so new chats can’t start.' }).waitFor();
    expect(await providerWrites()).toEqual([]);

    await page.locator('#settings-api-key').fill(KEY);
    await connect();
    await expect.poll(provider).toBe('anthropic');
    expect(await providerWrites()).toEqual(['anthropic']);
    await expect.poll(defaultChoice).toBe('Claude A');
    await page.locator('.settings-status').filter({ hasText: 'Connected to Anthropic' }).waitFor();
    await toggle('anthropic').filter({ hasText: 'Connected' }).waitFor();
    // Connect saves the key itself: nothing else writes it.
    expect(await asked('ai.setKey')).toBe(0);
    expect(await shareProblem()).toBeNull();
  });

  it('scrolls an expanded provider into view and offers no futile Try again for another provider\u2019s key (#3771)', async () => {
    await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'openai', 'local');
    // The harness has no stylesheet, so what is asked of the browser is what counts: the opened provider's whole row, its
    // heading with the setup under it, nearest edge.
    await page.evaluate(
      "window.scrolled = []; Element.prototype.scrollIntoView = function (o) { window.scrolled.push(this.id + ':' + (typeof o === 'object' ? o.block : o)); };"
    );
    const scrolled = () => page.evaluate(() => (globalThis as unknown as { scrolled: string[] }).scrolled);
    await toggle('openai').click();
    await expect.poll(scrolled).toContain('settings-provider-openai-row:nearest');

    await page.locator('#settings-api-key').fill(KEY);
    await page.evaluate(() => ((globalThis as unknown as { scrolled: string[] }).scrolled = []));
    await connect();
    await page.getByRole('button', { name: 'Use it for Anthropic' }).waitFor();
    await expect.poll(scrolled).toContain('settings-provider-openai-row:nearest');
    expect(await page.getByRole('button', { name: 'Try again' }).count()).toBe(0);
    expect(await asked('ai.connect')).toBe(0);
  });

  // Opened with nothing set up (Connect a provider in an empty AI panel), the page starts on the default's setup, with the
  // Default model row after the providers: a first visit has nothing to choose there yet (#3772).
  const expanded = () =>
    page.evaluate<string[]>(
      `[...document.querySelectorAll('.settings-provider-toggle[aria-expanded="true"]')].map((b) => b.closest('[data-provider]')?.getAttribute('data-provider'))`
    );
  // Whether the providers come before the Default model row; null while either is missing.
  const providersFirst = () =>
    page.evaluate<boolean | null>(`(() => {
      const list = document.querySelector('.settings-providers');
      const row = document.querySelector('#settings-default-model-select');
      return list && row ? !!(list.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) : null;
    })()`);
  const setProviders = (list: ProviderStatus[]) =>
    page.evaluate((l) => (globalThis as unknown as { so: { setProviders(p: unknown): void } }).so.setProviders(l), list);
  const unset = (p: ProviderStatus): ProviderStatus => ({ ...p, configured: false });
  const nothingSetUp = () => [free(), hosted('openai', false), hosted('anthropic', false), unset(local())];

  it('opens the default provider’s setup, ahead of the Default model row, when nothing is set up (#3772)', async () => {
    await mount(nothingSetUp(), 'openai');
    await page.locator('#settings-api-key').waitFor();
    expect(await expanded()).toEqual(['openai']);
    expect(await providersFirst()).toBe(true);
    await defaultRow().filter({ hasText: 'Add one above' }).waitFor();

    // Closed by hand, it stays closed when the providers' state is read again.
    await toggle('openai').click();
    await page.evaluate('so.setProviders(window.bridge.providers.map((p) => ({ ...p })))');
    await page.locator('#settings-api-key').waitFor({ state: 'detached' });
    expect(await expanded()).toEqual([]);
  });

  it('opens the provider the default model is on when nothing is set up (#3772)', async () => {
    await mount(nothingSetUp(), 'anthropic');
    await page.locator('#settings-api-key').waitFor();
    expect(await expanded()).toEqual(['anthropic']);
    expect(await providersFirst()).toBe(true);
  });

  it('waits for every provider to be read before opening one (#3772)', async () => {
    await mount([], 'openai');
    await toggle('openai').filter({ hasText: 'Checking…' }).waitFor();
    expect(await expanded()).toEqual([]);
    // Two of three known is not yet how every provider stands.
    await setProviders(nothingSetUp().slice(0, 2));
    await toggle('openai').filter({ hasText: 'No key' }).waitFor();
    expect(await expanded()).toEqual([]);
    await setProviders(nothingSetUp());
    await page.locator('#settings-api-key').waitFor();
    expect(await expanded()).toEqual(['openai']);
  });

  it('leaves saved keys that can’t be read to their own repair, opening nothing by itself (#3772)', async () => {
    await mount(
      [free(), { ...hosted('openai', false), keysProblem: 'Your saved keys are locked.' }, hosted('anthropic', false), unset(local())],
      'openai'
    );
    await toggle('openai').filter({ hasText: 'Key can’t be read' }).waitFor();
    expect(await expanded()).toEqual([]);
  });

  it('keeps the setup that is open as Connect sets the first provider up, and moves the Default model row above it (#3772)', async () => {
    await mount(nothingSetUp(), 'anthropic');
    await page.locator('#settings-api-key').fill(KEY);
    await connect();
    await expect.poll(defaultChoice).toBe('Claude A');
    expect(await providersFirst()).toBe(false);
    expect(await expanded()).toEqual(['anthropic']);
    await page.locator('.settings-status').filter({ hasText: 'Connected to Anthropic' }).waitFor();
  });

  // A local server set up at a valid address may be all there is to choose: its models are waited for (#3772).
  const HELD_LISTING = "window.bridge.answers['ai.localModels'] = () => new Promise((r) => (window.bridge.list = r))";
  const held = () =>
    page.waitForFunction(() => typeof (globalThis as unknown as { bridge: { list?: unknown } }).bridge.list === 'function');
  const answerListing = (models: string[]) =>
    page.evaluate(
      (m) =>
        (globalThis as unknown as { bridge: { list(a: unknown): void } }).bridge.list({
          ok: true,
          models: m,
          server: 'http://127.0.0.1:9/v1'
        }),
      models
    );

  it('opens nothing while a set-up local server is still listing, and nothing once it lists models (#3772)', async () => {
    await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'openai', undefined, HELD_LISTING);
    await held();
    expect(await expanded()).toEqual([]);
    await answerListing(['first-model']);
    await defaultOption('first-model').waitFor({ state: 'attached' });
    expect(await expanded()).toEqual([]);
    expect(await providersFirst()).toBe(false);
  });

  it('opens the default provider’s setup once a set-up local server lists no models (#3772)', async () => {
    await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'openai', undefined, HELD_LISTING);
    await held();
    expect(await expanded()).toEqual([]);
    await answerListing([]);
    await page.locator('#settings-api-key').waitFor();
    expect(await expanded()).toEqual(['openai']);
    expect(await providersFirst()).toBe(true);
  });

  it('never overrides a row opened by hand, or one asked for, while the local server was still listing (#3772)', async () => {
    await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'openai', undefined, HELD_LISTING);
    await held();
    await toggle('anthropic').click();
    await answerListing([]);
    await defaultRow().filter({ hasText: 'Add one above' }).waitFor();
    expect(await expanded()).toEqual(['anthropic']);
    await context.close();

    await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'openai', 'anthropic', HELD_LISTING);
    await held();
    await answerListing([]);
    await defaultRow().filter({ hasText: 'Add one above' }).waitFor();
    expect(await expanded()).toEqual(['anthropic']);
  });

  it('opens nothing by itself once any provider is set up, with the Default model row first (#3393, #3772)', async () => {
    // Anthropic is set up while the default stays on OpenAI, which has no key.
    await mount([free(), hosted('openai', false), hosted('anthropic', true), unset(local())], 'openai');
    await defaultOption('Claude A').waitFor({ state: 'attached' });
    expect(await expanded()).toEqual([]);
    expect(await providersFirst()).toBe(false);
  });

  it('asks a set-up local server for its models again when AI features come back on, and not while they are off (#3772)', async () => {
    await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'local');
    await expect.poll(defaultChoice).toBe('Automatic');
    const before = await asked('ai.localModels');
    const master = page.getByRole('switch', { name: 'AI features' });
    await master.click();
    await expect.poll(enabled).toBe(false);
    expect(await asked('ai.localModels')).toBe(before);
    await master.click();
    await expect.poll(enabled).toBe(true);
    await expect.poll(() => asked('ai.localModels')).toBeGreaterThan(before);
    await expect.poll(defaultChoice).toBe('Automatic');
  });

  it('leaves a default that is set up alone, and changes it only from the Default model menu', async () => {
    await mount([free(), hosted('openai', true), hosted('anthropic', false), local()], 'openai', 'anthropic');
    await page.locator('#settings-api-key').fill(KEY);
    await connect();
    await defaultOption('Claude A').waitFor({ state: 'attached' });
    expect(await providerWrites()).toEqual([]);
    expect(await provider()).toBe('openai');
    expect(await defaultChoice()).toBe('GPT A');

    await page.locator('#settings-default-model-select').selectOption(JSON.stringify(['anthropic', 'claude-a']));
    await expect.poll(provider).toBe('anthropic');
    await expect.poll(defaultChoice).toBe('Claude A');
  });

  it('waits for a changed default model before testing the local connection', async () => {
    await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'local', 'local');
    await reachable();
    // Main has saved the choice but Settings has not yet heard back. Testing the previous setup now would
    // lose the answer as soon as the selected model appears.
    await page.evaluate(`
      const write = bridge.answers['app.setSettings'];
      bridge.answers['app.setSettings'] = (patch) => {
        const saved = write(patch);
        return new Promise((resolve) => { bridge.saved = () => resolve(saved); });
      };`);
    const test = page.locator('.settings-status').getByRole('button', { name: 'Test connection' });
    await page.locator('#settings-default-model-select').selectOption({ label: 'first-model' });
    await page.waitForFunction('!!bridge.saved');
    await test.dispatchEvent('click');
    expect(await asked('ai.testProvider')).toBe(0);
    expect(await test.isDisabled()).toBe(true);
    await page.evaluate('bridge.saved()');
    await expect.poll(defaultChoice).toBe('first-model');
    await test.click();
    await page.locator('#settings-connection').filter({ hasText: 'first-model answered a test chat request.' }).waitFor();
    expect(await asked('ai.testProvider')).toBe(1);
  });

  it('makes a local server the default only once its saved setup passes a connection test', async () => {
    await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'openai', 'local');
    // The address alone is not proof: the server answers, but nothing is switched until the test passes.
    await reachable();
    await page.evaluate("bridge.test = { ok: false, stage: 'chat', message: 'The model did not answer.' }");
    await page.locator('.settings-status').getByRole('button', { name: 'Test connection' }).click();
    await page.locator('#settings-connection').filter({ hasText: 'The model did not answer' }).waitFor();
    expect(await providerWrites()).toEqual([]);

    await page.evaluate("bridge.test = { ok: true, message: 'Connected. first-model answered a test chat request.' }");
    await page
      .locator('.settings-status')
      .getByRole('button', { name: /Test connection|Try again/ })
      .click();
    await expect.poll(provider).toBe('local');
    expect(await providerWrites()).toEqual(['local']);
    await expect.poll(defaultChoice).toBe('Automatic');
  });

  it('says a saved key works only once the model has answered, and sends an account with no credit to billing (#3388, #3387)', async () => {
    await mount([free(), hosted('openai', false), { ...hosted('anthropic', true), keyHint: 'Ab3d' }, local()], 'anthropic', 'anthropic');
    const status = page.locator('.settings-status');
    // Nothing is checked on open: a saved key is just saved until asked.
    await status.filter({ hasText: 'Not checked since SiteOrigin Studio started.' }).waitFor();
    await page.locator('.settings-key-saved').filter({ hasText: 'Anthropic key, ending in Ab3d' }).waitFor();
    expect(await asked('ai.testProvider')).toBe(0);

    await page.evaluate("bridge.test = { ok: false, message: 'The provider account has no remaining credit or quota.', billing: true }");
    await status.getByRole('button', { name: 'Test connection' }).click();
    await status.filter({ hasText: 'Your Anthropic account needs credit' }).waitFor();
    // An account with no credit can't take a message: the Default model row and the provider's own row say so.
    await defaultRow().filter({ hasText: 'Anthropic’s account needs credit, so new chats can’t start.' }).waitFor();
    await toggle('anthropic').filter({ hasText: 'Needs credit' }).waitFor();
    await status.getByRole('button', { name: /^Open billing/ }).click();
    const opened = await page.evaluate(() =>
      (globalThis as unknown as { bridge: { calls: Call[] } }).bridge.calls.filter((c) => c[0] === 'app.openExternal').map((c) => c[1])
    );
    expect(opened).toEqual(['https://platform.claude.com/settings/billing']);

    await page.evaluate("bridge.test = { ok: true, message: 'Connected. claude-a replied.' }");
    await status.getByRole('button', { name: 'Check again' }).click();
    await status.filter({ hasText: 'Connected to Anthropic' }).waitFor();
    await defaultRow().filter({ hasText: 'New chats start with this model, or choose Automatic routing' }).waitFor();
    await toggle('anthropic').filter({ hasText: 'Connected' }).waitFor();
  });

  it('saves nothing the provider refused, and saves a key it couldn’t reach only by Save anyway, without switching Chat (#3387)', async () => {
    await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'openai', 'anthropic');
    await page.locator('#settings-api-key').fill(KEY);
    await page.evaluate("bridge.connect = { ok: false, reason: 'key', message: 'Incorrect API key provided.' }");
    await connect();
    await page.locator('.settings-key-problem').filter({ hasText: 'Anthropic didn’t accept this key.' }).waitFor();
    expect(await page.locator('#settings-api-key').getAttribute('aria-invalid')).toBe('true');
    // A refused key is never offered for saving.
    expect(await page.getByRole('button', { name: 'Save anyway', exact: true }).count()).toBe(0);
    expect(await configured('anthropic')).toBe(false);
    expect(await asked('ai.setKey')).toBe(0);

    await page.evaluate(
      "bridge.connect = { ok: false, reason: 'offline', message: 'Could not reach the provider. Check your network connection.' }"
    );
    await connect();
    await page.getByRole('button', { name: 'Save anyway', exact: true }).click();
    await defaultOption('Claude A').waitFor({ state: 'attached' });
    expect(await configured('anthropic')).toBe(true);
    await page.locator('.settings-status').filter({ hasText: 'Saved without a check.' }).waitFor();
    expect(await providerWrites()).toEqual([]);
    expect(await provider()).toBe('openai');
  });

  it('never switches to a local server for its key alone', async () => {
    await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'openai', 'local');
    await reachable();
    // Opened however it starts: clicking its summary would close it if it were open already.
    await page.evaluate("document.querySelector('details.settings-advanced').open = true");
    await page.locator('#settings-api-key').fill('local-server-key-0123456789');
    await page.getByRole('button', { name: 'Save key', exact: true }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () => (globalThis as unknown as { bridge: { calls: Call[] } }).bridge.calls.filter((c) => c[0] === 'ai.setKey').length
        )
      )
      .toBe(1);
    await page.locator('#settings-api-key').waitFor({ state: 'detached' });
    expect(await providerWrites()).toEqual([]);
  });

  it('turns AI features off from the first row, folding the provider away and keeping it for when they come back (#3385)', async () => {
    await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'local', 'local');
    await expect.poll(defaultChoice).toBe('Automatic');
    // The inline Turn off AI button of #2906 is gone: the switch is the one way to turn AI off.
    expect(await page.getByRole('button', { name: 'Turn off AI', exact: true }).count()).toBe(0);
    const master = page.getByRole('switch', { name: 'AI features' });
    expect(await master.getAttribute('aria-checked')).toBe('true');
    await master.click();
    await expect.poll(enabled).toBe(false);
    await defaultRow().waitFor({ state: 'detached' });
    expect(await page.locator('.settings-providers').count()).toBe(0);
    expect(await master.getAttribute('aria-checked')).toBe('false');
    // The control that was pressed stays, and keeps focus, to turn AI back on.
    expect(await page.evaluate('document.activeElement?.id')).toBe('settings-ai-features');
    expect(await providerWrites()).toEqual([]);
    expect(await provider()).toBe('local');
    expect(await shareProblem()).toBe('AI features are off in App settings, so collaborators can’t use AI.');

    await master.click();
    await expect.poll(enabled).toBe(true);
    await expect.poll(defaultChoice).toBe('Automatic');
    expect(await providerWrites()).toEqual([]);
  });

  describe('a local server that does not answer (#3769)', () => {
    const DEFAULT_URL = 'http://127.0.0.1:8080/v1';
    const offline = (server: string) => ({
      ok: false,
      models: [],
      server,
      message: `Could not connect to the local model server at ${server}.`
    });
    const said = () => page.locator('.settings-providers [role="status"]').textContent();

    it('is not set up yet at the untouched default on a first run, not one that stopped answering', async () => {
      await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'openai', 'openai', undefined, {
        baseURL: DEFAULT_URL,
        toolMode: 'auto',
        localModels: offline(DEFAULT_URL)
      });
      await expect.poll(said).toBe('Local model: Not set up.');
      expect(await toggle('local').textContent()).toContain('Not set up');
      expect(await toggle('local').textContent()).not.toContain('Not answering');
    });

    it('is not answering once it is the provider in use', async () => {
      await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'local', 'openai', undefined, {
        baseURL: DEFAULT_URL,
        toolMode: 'auto',
        localModels: offline(DEFAULT_URL)
      });
      await expect.poll(said).toBe('Local model: Not answering.');
    });

    it('is not answering at an address the user saved', async () => {
      await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'openai', 'openai', undefined, {
        toolMode: 'auto',
        localModels: offline('http://127.0.0.1:9/v1')
      });
      await expect.poll(said).toBe('Local model: Not answering.');
    });

    it('lists the models of a server already running at the default', async () => {
      await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'openai', 'openai', undefined, {
        baseURL: DEFAULT_URL,
        toolMode: 'auto',
        localModels: { ok: true, models: ['first-model'], server: DEFAULT_URL }
      });
      await expect.poll(said).toBe('Local model: 1 model.');
    });

    // The server started after Settings opened, at the address already saved (#5304): Enter asks it again, as Try again does.
    it('asks the saved server again when Enter is pressed in its unchanged address (#5304)', async () => {
      const server = 'http://127.0.0.1:9/v1';
      await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'local', 'local', undefined, {
        toolMode: 'auto',
        localModels: offline(server)
      });
      await page.locator('#settings-connection').filter({ hasText: 'Can’t reach the server' }).waitFor();
      const before = await asked('ai.localModels');
      await page.evaluate(
        (s) =>
          ((globalThis as unknown as { bridge: { answers: Record<string, () => unknown> } }).bridge.answers['ai.localModels'] = () => ({
            ok: true,
            models: ['first-model'],
            server: s
          })),
        server
      );
      await page.locator('#settings-local-url').press('Enter');
      await expect.poll(() => asked('ai.localModels')).toBeGreaterThan(before);
      await reachable();
      // Nothing changed, so nothing is written.
      const writes = await page.evaluate(() =>
        (globalThis as unknown as { bridge: { calls: Call[] } }).bridge.calls.filter(
          (c) => c[0] === 'app.setSettings' && (c[1] as { ai?: { local?: unknown } }).ai?.local !== undefined
        )
      );
      expect(writes).toEqual([]);
    });
  });

  it('asks nothing of the local server while AI features are off, and asks afresh when they come back (#3769)', async () => {
    await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'openai', 'openai', undefined, { enabled: false });
    const master = page.getByRole('switch', { name: 'AI features' });
    expect(await master.getAttribute('aria-checked')).toBe('false');
    await page.waitForTimeout(200);
    expect(await asked('ai.localModels')).toBe(0);
    await master.click();
    await expect.poll(enabled).toBe(true);
    await expect.poll(() => toggle('local').textContent()).toContain('1 model');
    expect(await toggle('local').textContent()).not.toContain('Can’t list models');
    expect(await asked('ai.localModels')).toBe(1);
  });

  it('drops a listing asked before AI features went off, and asks afresh when they come back (#3769)', async () => {
    // The first question about the server is held until after AI features are off and on again.
    await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'openai', 'openai', undefined, { holdFirst: true });
    await expect.poll(() => toggle('local').textContent()).toContain('Checking server');
    const master = page.getByRole('switch', { name: 'AI features' });
    await master.click();
    await expect.poll(enabled).toBe(false);
    await master.click();
    await expect.poll(enabled).toBe(true);
    await expect.poll(() => toggle('local').textContent()).toContain('1 model');
    await page.evaluate("bridge.release({ ok: false, models: [], message: 'AI features are off, so nothing was sent.' })");
    await page.waitForTimeout(200);
    expect(await toggle('local').textContent()).toContain('1 model');
    expect(await asked('ai.localModels')).toBe(2);
  });

  it('forgets what the server said when AI features go off, and checks it again when they come back (#3769)', async () => {
    await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'openai', 'openai');
    await expect.poll(() => toggle('local').textContent()).toContain('1 model');
    const master = page.getByRole('switch', { name: 'AI features' });
    await master.click();
    await expect.poll(enabled).toBe(false);
    await page.evaluate('bridge.held = true');
    await master.click();
    await expect.poll(enabled).toBe(true);
    await expect.poll(() => toggle('local').textContent()).toContain('Checking server');
    await page.evaluate("bridge.release({ ok: true, models: ['first-model', 'second-model'], server: 'http://127.0.0.1:9/v1' })");
    await expect.poll(() => toggle('local').textContent()).toContain('2 models');
  });

  it('drops a connection test that started before AI features were turned off (#3385)', async () => {
    await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'local', 'local');
    await page.evaluate('bridge.test = new Promise((r) => (bridge.release = r)); 0');
    await page
      .locator('.settings-status')
      .getByRole('button', { name: /Test connection|Try again/ })
      .click();
    await expect
      .poll(() =>
        page.evaluate(() => (globalThis as unknown as { bridge: { calls: Call[] } }).bridge.calls.some((c) => c[0] === 'ai.testProvider'))
      )
      .toBe(true);
    await page.getByRole('switch', { name: 'AI features' }).click();
    await expect.poll(enabled).toBe(false);
    await page.evaluate("bridge.release({ ok: true, message: 'Connected. first-model answered a test chat request.' })");
    await page.waitForTimeout(200);
    expect(await enabled()).toBe(false);
    expect(await providerWrites()).toEqual([]);
    // Back on, the dropped test's answer is not shown as this setup's.
    await page.getByRole('switch', { name: 'AI features' }).click();
    await expect.poll(enabled).toBe(true);
    await defaultRow().waitFor();
    expect(await page.getByText('first-model answered a test chat request').count()).toBe(0);
  });

  it('drops a Connect that AI features stopped, and keeps the key typed for when they are back (#3385, #3387)', async () => {
    await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'openai', 'anthropic');
    await page.evaluate('bridge.connect = new Promise((r) => (bridge.release = r)); 0');
    await page.locator('#settings-api-key').fill(KEY);
    await connect();
    await expect.poll(() => asked('ai.connect')).toBe(1);
    await page.getByRole('switch', { name: 'AI features' }).click();
    await expect.poll(enabled).toBe(false);
    await page.evaluate("bridge.release({ ok: false, message: 'AI features are off, so nothing was sent.' })");
    await page.waitForTimeout(200);
    await page.getByRole('switch', { name: 'AI features' }).click();
    await expect.poll(enabled).toBe(true);
    await defaultRow().waitFor();
    expect(await page.locator('#settings-api-key').inputValue()).toBe(KEY);
    expect(await page.locator('.settings-key-problem').count()).toBe(0);
    expect(await providerWrites()).toEqual([]);
  });

  it('closes with a typed key only to discard it, never saving a key nothing checked (#3387)', async () => {
    await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'openai', 'anthropic');
    await page.locator('#settings-api-key').fill(KEY);
    await page.locator('button.btn', { hasText: /^Close$/ }).click();
    await page.getByRole('button', { name: 'Keep editing', exact: true }).click();
    await expect.poll(() => page.evaluate('document.activeElement?.id')).toBe('settings-api-key');
    expect(await open()).toBe(true);

    await page.locator('button.btn', { hasText: /^Close$/ }).click();
    await page.getByRole('button', { name: 'Discard and close', exact: true }).click();
    await expect.poll(open).toBe(false);
    expect(await asked('ai.setKey')).toBe(0);
    expect(await asked('ai.connect')).toBe(0);
    expect(await providerWrites()).toEqual([]);
  });

  it('discards a typed key at once when a relay address is still to be asked about, so it never comes back to be asked again', async () => {
    await mount([free(), hosted('openai', false), hosted('anthropic', false), local()], 'openai', 'anthropic');
    await page.locator('#settings-api-key').fill(KEY);
    await page.getByRole('tab', { name: 'General' }).click();
    await page.locator('#settings-live-relay-input').fill('https://relay.example.com');
    await page.locator('button.btn', { hasText: /^Close$/ }).click();
    // The key's question doesn't close Settings while another is to come, and says so.
    const discardKey = page.getByRole('button', { name: 'Discard key and continue', exact: true });
    await discardKey.waitFor();
    expect(await page.getByRole('button', { name: 'Discard and close', exact: true }).count()).toBe(0);
    await discardKey.click();
    // Kept editing at the relay question: the key it discarded is gone, not waiting to be asked about again.
    await page.getByRole('button', { name: 'Keep editing', exact: true }).click();
    expect(await open()).toBe(true);
    await page.getByRole('tab', { name: 'AI assistant' }).click();
    await expect.poll(() => page.locator('#settings-api-key').inputValue()).toBe('');
    // Closed again, only the relay address is asked about.
    await page.locator('button.btn', { hasText: /^Close$/ }).click();
    await page.getByRole('button', { name: 'Save and close', exact: true }).waitFor();
    expect(await discardKey.count()).toBe(0);
    await page.getByRole('button', { name: 'Discard and close', exact: true }).click();
    await expect.poll(open).toBe(false);
    expect(await asked('ai.setKey')).toBe(0);
  });
});

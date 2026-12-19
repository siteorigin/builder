/**
 * The model button on the chat composer opens a menu in place (#954): choosing a model there switches this chat's
 * provider and model at once, without Settings and without changing the default model (#3393), and a provider that is
 * not set up opens Settings at its setup.
 * The real Chat panel and store run in a real browser over a fake preload bridge that records what it is asked.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import type { ProviderStatus } from '@shared/api';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://chat-model-menu.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const hosted = (id: 'openai' | 'anthropic', configured: boolean): ProviderStatus => ({
  id,
  label: id === 'openai' ? 'OpenAI' : 'Anthropic',
  configured,
  source: configured ? 'stored' : null,
  storage: 'local-file',
  models:
    id === 'openai'
      ? [
          { id: 'gpt-a', label: 'GPT A' },
          { id: 'gpt-b', label: 'GPT B' }
        ]
      : [{ id: 'claude-a', label: 'Claude A' }]
});
const local = (configured: boolean): ProviderStatus => ({
  id: 'local',
  label: 'Local model',
  configured,
  source: null,
  storage: 'local-file',
  models: []
});

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Chat } from ${src('renderer/src/panels/Chat')};`,
  `import { useStore, variationsKey } from ${src('renderer/src/store')};`,
  `import { writePageWithAi } from ${src('renderer/src/lib/actions')};`,
  "const time = '2026-11-27T00:00:00.000Z';",
  'window.mount = (state, providers, provider) => {',
  "  const settings = { ai: { provider, models: { openai: 'gpt-a', anthropic: 'claude-a', local: '' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} }, sendOnEnter: true, setupAcknowledged: true }, developerMode: false };",
  '  window.bridge.settings = settings;',
  '  window.bridge.providers = providers;',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, revision: 1, history: { canUndo: false, canRedo: false, entries: [] } }, pageId: state.site.homePageId,",
  "    settings, providers, conversation: { id: 'c_m', title: 'Models', createdAt: time, messages: [] }, chatDrafts: { c_m: 'Which pages need images?' },",
  "    runStatus: null, activeRunId: null, chatMode: 'ask', aiOpen: true",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(Chat)));",
  '};',
  'window.so = { patch: (p) => useStore.setState(p), write: () => { useStore.setState({ chatDrafts: {} }); writePageWithAi(useStore.getState().pageId); }, show: (id, messages) => useStore.setState({ conversation: { id, title: "Models", createdAt: time, messages } }), drafted: () => useStore.getState().chatDrafts.c_m, shots: (list) => useStore.setState({ chatScreenshots: { c_m: list } }), arm: () => useStore.setState((s) => ({ chatVariations: variationsKey(s) })), armed: () => useStore.getState().chatVariations !== null, draft: (text) => useStore.setState((s) => ({ chatDrafts: { ...s.chatDrafts, c_m: text } })), mode: (chatMode) => useStore.setState({ chatMode }), running: (conversationId) => useStore.setState({ runStatus: "running", activeRunId: "run_1", runConversationId: conversationId }), sendOnEnter: (on) => useStore.setState((s) => ({ settings: { ...s.settings, ai: { ...s.settings.ai, sendOnEnter: on } } })), picks: () => useStore.getState().chatModels, modal: () => useStore.getState().modal, provider: () => useStore.getState().settings.ai.provider, variationsStage: () => useStore.getState().designVariations, toasts: () => useStore.getState().toasts.map((t) => t.text), providers: (list) => { window.bridge.providers = list; useStore.setState({ providers: list }); } };'
].join('\n');

/**
 * The preload bridge: Settings writes wait until the test lets them through (`release`), and are applied as main
 * applies them; sends and model lists are recorded. Anything else answers a promise of nothing.
 */
const BRIDGE = `
  window.bridge = { calls: [], waiting: [], heard: {}, localModels: { ok: true, models: ['first-model'], server: 'http://127.0.0.1:9/v1' } };
  const b = window.bridge;
  b.release = () => b.waiting.splice(0).forEach((go) => go());
  const answers = {
    // Main takes the change in memory before writing it, so one whose write fails (b.fail) is still held there.
    'app.setSettings': (patch) => new Promise((done, refuse) => b.waiting.push(() => {
      const ai = b.settings.ai;
      b.settings = { ...b.settings, ai: { ...ai, ...patch.ai, models: { ...ai.models, ...(patch.ai.models ?? {}) }, local: ai.local } };
      if (b.fail) refuse(new Error('The settings file could not be written'));
      else done(b.settings);
    })),
    'app.getSettings': () => b.settings,
    'app.editorModels': () => b.editorModels,
    'ai.providers': () => b.providers,
    'ai.localModels': () => b.localModels,
    'ai.send': () => ({ ok: true, runId: 'run_1' }),
    'ai.tryVariations': () => b.tried ?? ({ ok: true }),
    'ai.conversations': () => b.listed ?? { list: [] }
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on') {
        (b.heard[args[0]] ??= []).push(args[1]);
        return () => {};
      }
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
        name: 'chat-model-menu',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The chat panel did not bundle');
  return chunk.code;
}

type Call = [string, ...unknown[]];

describe.skipIf(!browserInstalled)('the composer’s model menu (#954)', { timeout: 30_000 }, () => {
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

  const mount = async (providers: ProviderStatus[], provider: 'openai' | 'anthropic' | 'local') => {
    context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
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
    await page.evaluate(([state, list, p]) => (globalThis as unknown as { mount(...a: unknown[]): void }).mount(state, list, p), [
      createStarterState('blank', 'Models', false),
      providers,
      provider
    ] as unknown[]);
  };
  const calls = (path: string) =>
    page.evaluate(
      (p) => (globalThis as unknown as { bridge: { calls: Call[] } }).bridge.calls.filter((c) => c[0] === p).map((c) => c.slice(1)),
      path
    );
  const modal = () => page.evaluate('so.modal()');
  const menu = () => page.getByRole('menu', { name: 'Model for this chat' });
  const modelButton = (name: string) => page.getByRole('button', { name: `This chat: ${name}. Change this chat’s model`, exact: true });
  /** The texts a control's aria-describedby names, in order. */
  const described = async (el: Locator) => {
    const ids = ((await el.getAttribute('aria-describedby')) ?? '').split(' ').filter(Boolean);
    return Promise.all(ids.map(async (id) => ((await page.locator(`[id="${id}"]`).textContent()) ?? '').trim()));
  };

  beforeEach(() => {
    errors = [];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('opens the composer’s Try variations menu, and a choice there tries that many variations (#5295)', async () => {
    await mount([hosted('openai', true)], 'openai');
    await page.evaluate("so.mode('edit')");
    const trigger = page.getByRole('button', { name: 'Try variations of this request', exact: true });
    expect(await trigger.getAttribute('aria-haspopup')).toBe('menu');
    await trigger.click();
    const variations = page.getByRole('menu', { name: 'Try variations' });
    await variations.waitFor();
    // The open menu hides the rest of the panel from assistive tech, so the trigger is read by its label.
    expect(await page.locator('[aria-label="Try variations of this request"]').getAttribute('aria-expanded')).toBe('true');
    await variations.getByRole('menuitem', { name: 'Try 2 variations', exact: true }).waitFor();
    expect(await variations.innerText()).toContain('Each variation sends a separate AI request in its own branch.');
    await variations.getByRole('menuitem', { name: 'Try 3 variations', exact: true }).click();
    expect(await variations.count()).toBe(0);
    // The message goes as three variations, never as one request.
    await expect.poll(async () => (await calls('ai.tryVariations')).length).toBe(1);
    const [text, , count, conversationId] = (await calls('ai.tryVariations'))[0];
    expect([text, count, conversationId]).toEqual(['Which pages need images?', 3, 'c_m']);
    expect(await calls('ai.send')).toEqual([]);
  });

  it('does not offer Try variations while screenshots are attached, and drops its refusal once they are removed (#5746)', async () => {
    await mount([hosted('openai', true)], 'openai');
    await page.evaluate("so.mode('edit')");
    const shot = {
      id: 's_abcdefgh',
      mediaType: 'image/png',
      width: 40,
      height: 30,
      viewport: { width: 1280, height: 800, breakpoint: 'desktop' },
      region: { x: 0, y: 0, width: 40, height: 30 },
      capturedAt: '2026-11-24T00:00:00.000Z'
    };
    await page.evaluate((x) => (globalThis as unknown as { so: { shots(l: object[]): void } }).so.shots([x]), shot);
    const trigger = page.getByRole('button', { name: 'Try variations of this request', exact: true });
    await trigger.click();
    const variations = page.getByRole('menu', { name: 'Try variations' });
    await variations.waitFor();
    expect(await variations.innerText()).toContain('can’t be tried with screenshots attached');
    expect(await variations.getByRole('menuitem', { name: 'Try 2 variations', exact: true }).isDisabled()).toBe(true);
    expect(await variations.getByRole('menuitem', { name: 'Try 3 variations', exact: true }).isDisabled()).toBe(true);
    await page.keyboard.press('Escape');
    expect(await calls('ai.tryVariations')).toEqual([]);
    // A menu opened before the screenshot is attached closes when it is, rather than keep offering the choices.
    await page.evaluate('so.shots([])');
    await trigger.click();
    await variations.waitFor();
    await page.evaluate(([x]) => (globalThis as unknown as { so: { shots(l: object[]): void } }).so.shots([x]), [shot]);
    await expect.poll(() => variations.count()).toBe(0);
    // Without them the choices are offered again.
    await page.evaluate('so.shots([])');
    await trigger.click();
    await variations.waitFor();
    expect(await variations.getByRole('menuitem', { name: 'Try 2 variations', exact: true }).isDisabled()).toBe(false);
  });

  it('shows the two requests before Enter, with a way back to one without sending or losing the draft', async () => {
    await mount([hosted('openai', true)], 'openai');
    await page.evaluate("so.mode('edit'); so.arm()");
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    const cancel = page.getByRole('button', { name: 'Cancel variations', exact: true });
    await cancel.waitFor({ timeout: 3000 });
    const note = page.locator('.composer .composer-variation-note span');
    expect(await note.innerText()).toContain('2 AI requests for 2 variations');
    expect((await box.getAttribute('aria-describedby'))?.split(' ')).toContain(await note.getAttribute('id'));
    await cancel.click();
    await page.getByRole('button', { name: 'Send', exact: true }).waitFor();
    expect(await box.inputValue()).toBe('Which pages need images?');
    await expect.poll(() => box.and(page.locator(':focus')).count()).toBe(1);
    expect(await calls('ai.send')).toEqual([]);
    expect(await calls('ai.tryVariations')).toEqual([]);
  });

  it('cancels armed variations from the composer with nothing typed, and never fans a slash command out (#5400)', async () => {
    await mount([hosted('openai', true)], 'openai');
    await page.evaluate("so.mode('edit')");
    const trigger = page.getByRole('button', { name: 'Try variations of this request', exact: true });
    await page.evaluate("so.arm(); so.draft('')");
    await expect.poll(() => trigger.isEnabled()).toBe(true);
    await trigger.click();
    const variations = page.getByRole('menu', { name: 'Try variations' });
    await variations.waitFor();
    // An empty message has nothing to try: only the way out is offered.
    expect(await variations.getByRole('menuitem', { name: 'Try 2 variations', exact: true }).count()).toBe(0);
    await variations.getByRole('menuitem', { name: 'Send as one request instead', exact: true }).click();
    expect(await page.evaluate('so.armed()')).toBe(false);
    await expect.poll(() => trigger.isDisabled()).toBe(true);

    // A slash command is run, never tried as variations, armed or not.
    await page.evaluate("so.arm(); so.draft('/fork')");
    await expect.poll(() => trigger.isEnabled()).toBe(true);
    await trigger.click();
    await variations.waitFor();
    expect(await variations.getByRole('menuitem', { name: /Try \d variations/ }).count()).toBe(0);
    await variations.getByRole('menuitem', { name: 'Send as one request instead', exact: true }).click();
    // Unarmed, the button is off for a command.
    await expect.poll(() => trigger.isDisabled()).toBe(true);
    expect(await calls('ai.tryVariations')).toEqual([]);
  });

  it('opens Design Variations on the starting branch and all three variations, not the stage’s first three (#5399)', async () => {
    await mount([hosted('openai', true)], 'openai');
    await page.evaluate("so.mode('edit')");
    const time = '2026-11-27T00:00:00.000Z';
    const made = ['v1', 'v2', 'v3'];
    await page.evaluate(
      ([ids, t]) => {
        const b = (globalThis as unknown as { bridge: Record<string, unknown> }).bridge;
        const forks = (ids as string[]).map((id, i) => ({
          id,
          title: id,
          createdAt: t,
          updatedAt: `2026-11-27T00:00:0${i}.000Z`,
          messages: [],
          lineage: { rootId: 'c_m' }
        }));
        b.listed = { list: [{ id: 'c_m', title: 'Models', createdAt: t, messages: [] }, ...forks] };
        b.tried = {
          ok: true,
          conversation: { id: 'c_m', title: 'Models', createdAt: t, messages: [] },
          variations: (ids as string[]).map((conversationId) => ({ conversationId }))
        };
      },
      [made, time] as unknown[]
    );
    await page.getByRole('button', { name: 'Try variations of this request', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Try 3 variations', exact: true }).click();
    await expect.poll(() => page.evaluate('so.variationsStage()')).toMatchObject({ family: 'c_m', select: ['c_m', ...made] });
  });

  it('switches this chat’s model from the menu in two clicks, leaving the default model alone (#3393)', async () => {
    await mount([hosted('openai', true), hosted('anthropic', true), local(true)], 'openai');
    const button = modelButton('GPT A, OpenAI');
    expect(await button.getAttribute('aria-haspopup')).toBe('menu');
    await button.click();
    await menu().waitFor();
    // The menu says a pick is this chat's alone, and names the default.
    await menu().getByText('Your pick changes this chat only.', { exact: true }).waitFor();
    expect(
      await page.getByRole('menuitemradio', { name: 'GPT A, OpenAI, the default for new chats', exact: true }).getAttribute('aria-checked')
    ).toBe('true');
    // The local server's models are asked as the menu opens, and listed when they come.
    await page.getByRole('menuitemradio', { name: 'first-model, Local model', exact: true }).waitFor();
    await page.getByRole('menuitemradio', { name: 'Claude A, Anthropic', exact: true }).click();
    expect(await modal()).toBeNull();
    expect(await menu().count()).toBe(0);

    // The chat sends to its pick at once; Settings are not written and the default stays OpenAI.
    await modelButton('Claude A, Anthropic').waitFor();
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    await box.press('Enter');
    await expect.poll(async () => (await calls('ai.send')).length).toBe(1);
    expect((await calls('ai.send'))[0][3]).toEqual({ provider: 'anthropic', model: 'claude-a' });
    expect(await calls('app.setSettings')).toEqual([]);
    expect(await page.evaluate('so.provider()')).toBe('openai');
  });

  it('routes this chat automatically from the menu, sending no one model, and makes that the default (#3866)', async () => {
    const free: ProviderStatus = {
      id: 'siteorigin',
      label: 'SiteOrigin AI',
      configured: true,
      source: null,
      storage: 'local-file',
      models: [{ id: 'siteorigin-qwen4-35b-a3b', label: 'Studio Two' }]
    };
    await mount([free, hosted('openai', true), hosted('anthropic', true)], 'openai');
    await modelButton('GPT A, OpenAI').click();
    // No frontier model is chosen in Settings, so Automatic says every request stays on the free tier.
    const automatic = page.getByRole('menuitemradio', {
      name: 'Automatic: Free models for every request. Choose a frontier model in Settings for bigger work',
      exact: true
    });
    expect(await automatic.getAttribute('aria-checked')).toBe('false');
    await automatic.click();
    await modelButton('Automatic').waitFor();
    // While the chat routes, no one model is ticked in its menu.
    await modelButton('Automatic').click();
    expect(await automatic.getAttribute('aria-checked')).toBe('true');
    expect(await page.getByRole('menuitemradio', { name: 'Studio Two, SiteOrigin AI', exact: true }).getAttribute('aria-checked')).toBe(
      'false'
    );
    await page.keyboard.press('Escape');
    // The chat routes on its own pick, with Settings still routing nothing: none are written.
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    await box.press('Enter');
    await expect.poll(async () => (await calls('ai.send')).length).toBe(1);
    expect((await calls('ai.send'))[0][3]).toEqual({ provider: 'siteorigin', model: 'siteorigin-qwen4-35b-a3b', routed: true });
    expect(await calls('app.setSettings')).toEqual([]);
    await modelButton('Automatic').click();
    await page.getByRole('menuitem', { name: /^Make Automatic the default/ }).click();
    expect(await calls('app.setSettings')).toEqual([[{ ai: { routing: 'automatic' } }]]);
    await page.evaluate('bridge.release()');
  });

  it('makes this chat’s model the default, and goes by what main holds when that could not be saved', async () => {
    await mount([hosted('openai', true), hosted('anthropic', true), local(true)], 'openai');
    await modelButton('GPT A, OpenAI').click();
    await page.getByRole('menuitemradio', { name: 'Claude A, Anthropic', exact: true }).click();
    await page.evaluate('bridge.fail = true');
    await modelButton('Claude A, Anthropic').click();
    await page.getByRole('menuitem', { name: /^Make Claude A the default/ }).click();
    expect(await calls('app.setSettings')).toEqual([[{ ai: { provider: 'anthropic', models: { anthropic: 'claude-a' } } }]]);
    await page.evaluate('bridge.release()');
    await expect
      .poll(() => page.evaluate('so.toasts()'))
      .toEqual(['The default model could not be changed: The settings file could not be written.']);
    // Main took the change before its write failed, so the default is what it holds.
    expect(await page.evaluate('so.provider()')).toBe('anthropic');
    await modelButton('Claude A, Anthropic').waitFor();
  });

  it('lists the local models once Local model becomes set up while the menu is open', async () => {
    await mount([hosted('openai', true), local(false)], 'openai');
    await modelButton('GPT A, OpenAI').click();
    await page.getByRole('menuitem', { name: 'Local model, Not set up: Set up', exact: true }).waitFor();
    await page.evaluate(
      (list) => (globalThis as unknown as { so: { providers(l: unknown): void } }).so.providers(list),
      [hosted('openai', true), local(true)]
    );
    await page.getByRole('menuitemradio', { name: 'first-model, Local model', exact: true }).waitFor();
  });

  it('opens from the keyboard like the composer’s other menus', async () => {
    await mount([hosted('openai', true), hosted('anthropic', true), local(true)], 'openai');
    await modelButton('GPT A, OpenAI').focus();
    await page.keyboard.press('ArrowDown');
    await menu().waitFor();
    expect(await page.evaluate<string | null>("document.activeElement?.getAttribute('role')")).toMatch(/^menuitem/);
    await page.keyboard.press('Escape');
    expect(await menu().count()).toBe(0);
  });

  it('keeps a provider with no key in the menu, opening Settings at that provider', async () => {
    await mount([hosted('openai', true), hosted('anthropic', false), local(true)], 'openai');
    await page.evaluate("bridge.localModels = { ok: false, models: [], message: 'No server' }");
    await modelButton('GPT A, OpenAI').click();
    // One row each under Needs setup, with the reason and the step Settings' Providers list uses.
    await page.getByRole('menuitem', { name: 'Local model, Can’t list models: Set up', exact: true }).waitFor();
    await page.getByRole('menuitem', { name: 'Anthropic, No key: Add key', exact: true }).click();
    expect(await modal()).toEqual({ kind: 'settings', tab: 'ai', provider: 'anthropic' });
    expect(await calls('app.setSettings')).toEqual([]);
  });

  it('ends with Default model and providers, which opens the AI assistant settings', async () => {
    await mount([hosted('openai', true), hosted('anthropic', false), local(true)], 'openai');
    await modelButton('GPT A, OpenAI').click();
    const items = menu().locator('[role^="menuitem"]');
    await expect.poll(async () => (await items.last().innerText()).trim()).toBe('Default model and providers…');
    await items.last().click();
    expect(await modal()).toEqual({ kind: 'settings', tab: 'ai' });
  });

  it('offers setup when the only other provider has an unchecked local address', async () => {
    const alternatives = [hosted('openai', false), hosted('anthropic', false), local(true)];
    await mount(alternatives, 'openai');
    await page.getByRole('heading', { name: 'Set up the AI assistant', exact: true }).waitFor();
    expect(await page.getByRole('button', { name: 'Choose another model', exact: true }).count()).toBe(0);
    const connected: ProviderStatus[] = [...alternatives.slice(0, 2), { ...local(true), check: { ok: true } }];
    await page.evaluate(`so.providers(${JSON.stringify(connected)})`);
    await page.getByRole('heading', { name: 'Choose another model', exact: true }).waitFor();
  });

  it('offers the free SiteOrigin AI tier from the empty chat, confirmed after what it receives, for this chat only (#3865, #6137)', async () => {
    const free: ProviderStatus = {
      id: 'siteorigin',
      label: 'SiteOrigin AI',
      configured: true,
      source: null,
      storage: 'local-file',
      models: [{ id: 'siteorigin-qwen4-35b-a3b', label: 'Studio Two' }],
      disclosure: 'SiteOrigin receives your messages.'
    };
    await mount([free, hosted('openai', false), hosted('anthropic', false), local(false)], 'openai');
    // Offered to everyone, it is not a provider set up: the chat leads with setting one up, the free tier first.
    await page.getByRole('heading', { name: 'Set up the AI assistant', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Use your own key or local model', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Set up free SiteOrigin AI', exact: true }).click();
    // Confirmed in place, after what it receives: the button is described by that, then by what choosing does.
    await page.getByRole('heading', { name: 'Use free SiteOrigin AI?', exact: true }).waitFor();
    const use = page.getByRole('button', { name: 'Use free SiteOrigin AI', exact: true });
    expect(await described(use)).toEqual([
      'SiteOrigin receives your messages.',
      'Your choice applies to this chat only. Nothing is sent until you send a message.'
    ]);
    // Back steps out, and the confirm step comes again from the same button.
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page.getByRole('button', { name: 'Set up free SiteOrigin AI', exact: true }).click();
    // Showing the offer and its confirm step asks the service for nothing and changes no setting.
    expect(await calls('ai.testProvider')).toEqual([]);
    expect(await calls('app.setSettings')).toEqual([]);
    await use.click();
    // This chat's pick, kept for when it is reopened; the default other chats and the code editor use is left alone.
    await modelButton('Studio Two, SiteOrigin AI').waitFor();
    expect((await modelButton('Studio Two, SiteOrigin AI').innerText()).trim()).toBe('Studio Two');
    expect(await calls('app.setSettings')).toEqual([]);
    expect(await page.evaluate('so.provider()')).toBe('openai');
    expect(await page.evaluate(() => Object.values(localStorage).map((v) => JSON.parse(v)))).toContainEqual({
      provider: 'siteorigin',
      id: 'siteorigin-qwen4-35b-a3b'
    });
    await page.getByRole('textbox', { name: 'Message', exact: true }).press('Enter');
    await expect.poll(async () => (await calls('ai.send')).length).toBe(1);
    expect((await calls('ai.send'))[0][3]).toEqual({ provider: 'siteorigin', model: 'siteorigin-qwen4-35b-a3b' });
  });

  describe('Connect to send… on a draft written before AI is set up (#6837)', () => {
    const free: ProviderStatus = {
      id: 'siteorigin',
      label: 'SiteOrigin AI',
      configured: true,
      source: null,
      storage: 'local-file',
      models: [{ id: 'siteorigin-qwen4-35b-a3b', label: 'Qwen 4 35B-A3B' }],
      disclosure: 'SiteOrigin receives your messages.'
    };
    const REQUEST = 'Write a page for my bike repair shop';
    const time = '2026-11-27T00:00:00.000Z';
    const earlier = [
      { id: 'm_u', role: 'user', text: 'Which pages are there?', time, runId: 'r_1' },
      { id: 'm_a', role: 'assistant', text: 'Only Home.', time, runId: 'r_1', activities: [] }
    ];
    const box = () => page.getByRole('textbox', { name: 'Message', exact: true });
    const connect = () => page.getByRole('button', { name: 'Connect to send…', exact: true });
    const choices = () => page.getByRole('menu', { name: 'Set up AI to send', exact: true });
    const confirmStep = () => page.getByRole('heading', { name: 'Use free SiteOrigin AI?', exact: true });
    const hasFocus = (el: Locator) => expect.poll(() => el.and(page.locator(':focus')).count()).toBe(1);
    const show = (id: string, messages: object[]) =>
      page.evaluate(([i, m]) => (globalThis as unknown as { so: { show(...a: unknown[]): void } }).so.show(i, m), [id, messages] as const);
    const unset = [free, hosted('openai', false), hosted('anthropic', false), local(false)];
    const patch = (p: object) => page.evaluate((x) => (globalThis as unknown as { so: { patch(p: object): void } }).so.patch(x), p);
    const setProviders = (list: ProviderStatus[]) => page.evaluate(`so.providers(${JSON.stringify(list)})`);
    /** Write with AI with no provider: the message box it forces open, with a request typed in it. */
    const write = async (providers: ProviderStatus[], messages: object[] = []) => {
      await mount(providers, 'openai');
      await show('c_m', messages);
      await page.evaluate('so.write()');
      await hasFocus(box());
      await box().fill(REQUEST);
    };
    const pick = async (name: string) => {
      await connect().click();
      await choices().getByRole('menuitem', { name, exact: true }).click();
      await expect.poll(() => choices().count()).toBe(0);
    };
    const FREE = 'Set up free SiteOrigin AI';
    const OWN = 'Use your own key or local model';

    for (const [where, messages, place] of [
      ['an empty chat', [], '.chat-empty'],
      ['a conversation with messages', earlier, '.chat-connect']
    ] as const)
      it(`offers the setup’s two choices, and keeps the draft through them, in ${where}`, async () => {
        await write(unset, [...messages]);
        const setup = page.locator(place);
        await setup.getByRole('button', { name: FREE, exact: true }).waitFor();
        expect(await connect().getAttribute('aria-haspopup')).toBe('menu');
        await connect().click();
        await expect.poll(() => choices().getByRole('menuitem').allInnerTexts()).toEqual([FREE, OWN]);
        // Escape leaves everything as it was.
        await page.keyboard.press('Escape');
        await hasFocus(connect());
        // The free choice is confirmed in the chat, after what it receives; Back returns to the button it came from.
        await pick(FREE);
        await hasFocus(setup.getByRole('heading', { name: 'Use free SiteOrigin AI?', exact: true }));
        await setup.getByText('SiteOrigin receives your messages.', { exact: true }).waitFor();
        expect(await box().inputValue()).toBe(REQUEST);
        await setup.getByRole('button', { name: 'Back', exact: true }).click();
        await hasFocus(connect());
        expect(await confirmStep().count()).toBe(0);
        // From the keyboard, confirmed: the request waits in the box, and only Send sends it.
        await page.keyboard.press('ArrowUp');
        await hasFocus(choices().getByRole('menuitem', { name: OWN, exact: true }));
        await page.keyboard.press('Escape');
        await hasFocus(connect());
        await page.keyboard.press('ArrowDown');
        await hasFocus(choices().getByRole('menuitem', { name: FREE, exact: true }));
        await page.keyboard.press('Enter');
        await hasFocus(confirmStep());
        await setup.getByRole('button', { name: 'Use free SiteOrigin AI', exact: true }).click();
        await hasFocus(box());
        expect(await confirmStep().count()).toBe(0);
        await modelButton('Qwen 4 35B-A3B, SiteOrigin AI').waitFor();
        expect(await box().inputValue()).toBe(REQUEST);
        expect(await modal()).toBeNull();
        for (const path of ['ai.send', 'ai.testProvider', 'app.setSettings']) expect(await calls(path)).toEqual([]);
        await page.getByRole('button', { name: 'Send', exact: true }).click();
        await expect.poll(async () => (await calls('ai.send')).length).toBe(1);
        const [sent] = await calls('ai.send');
        expect(sent[0]).toBe(REQUEST);
        // About this page, as an edit: only a question names its mode.
        expect(sent[1]).toMatchObject({ scope: 'page' });
        expect(sent[1]).not.toHaveProperty('mode', 'ask');
        expect(sent[3]).toEqual({ provider: 'siteorigin', model: 'siteorigin-qwen4-35b-a3b' });
      });

    it('goes to Settings in one step for your own provider', async () => {
      await write(unset);
      await pick(OWN);
      expect(await modal()).toEqual({ kind: 'settings', tab: 'ai' });
      expect(await confirmStep().count()).toBe(0);
      expect(await box().inputValue()).toBe(REQUEST);
    });

    it('offers the same setup under a conversation with no message box open', async () => {
      await mount(unset, 'openai');
      await show('c_m', earlier);
      const strip = page.locator('.chat-connect');
      await strip.getByRole('button', { name: FREE, exact: true }).click();
      await hasFocus(confirmStep());
      await strip.getByRole('button', { name: 'Back', exact: true }).click();
      await hasFocus(strip.getByRole('button', { name: FREE, exact: true }));
      await strip.getByRole('button', { name: OWN, exact: true }).click();
      expect(await modal()).toEqual({ kind: 'settings', tab: 'ai' });
    });

    it('returns to the confirm step already open, and puts it away with the conversation', async () => {
      for (const messages of [[], earlier]) {
        await write(unset, messages);
        await page.getByRole('button', { name: FREE, exact: true }).click();
        await hasFocus(confirmStep());
        await box().focus();
        await pick(FREE);
        await hasFocus(confirmStep());
        // Back goes to the last control that asked for it.
        await page.keyboard.press('Escape');
        await hasFocus(connect());
        await pick(FREE);
        await hasFocus(confirmStep());
        await show('c_other', messages);
        await expect.poll(() => confirmStep().count()).toBe(0);
        expect(await page.evaluate('so.drafted()')).toBe(REQUEST);
        await context.close();
      }
    });

    it('closes its menu once another provider is set up, and never confirms in a conversation opened since', async () => {
      await write(unset);
      await connect().click();
      await choices().waitFor();
      await setProviders([free, hosted('openai', false), hosted('anthropic', true), local(false)]);
      await expect.poll(() => choices().count()).toBe(0);
      await setProviders(unset);
      // The conversation changes in the frame between the choice and its confirm step.
      await connect().click();
      await choices().waitFor();
      await page.evaluate(
        "[...document.querySelectorAll('[role=menuitem]')].find((r) => r.textContent === 'Set up free SiteOrigin AI').click(); so.show('c_other', [])"
      );
      await expect.poll(() => choices().count()).toBe(0);
      await page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
      expect(await confirmStep().count()).toBe(0);
    });

    it('opens Settings at once where the free tier isn’t offered, or there is another model to choose', async () => {
      for (const [providers, heading, unloaded] of [
        [[hosted('openai', false), hosted('anthropic', false)], 'Set up the AI assistant', false],
        [[free, hosted('openai', false), hosted('anthropic', true)], 'Choose another model', false],
        // This chat's model runs on this computer and isn't loaded.
        [unset, 'Local model unavailable', true]
      ] as const) {
        await write([...providers]);
        if (unloaded) await patch({ chatModels: { c_m: { provider: 'local', id: 'local-2b', onDevice: 'local-2b' } } });
        await page.getByRole('heading', { name: heading, exact: true }).waitFor();
        expect(await connect().getAttribute('aria-haspopup')).toBeNull();
        await connect().click();
        expect(await choices().count()).toBe(0);
        expect(await modal()).toEqual({ kind: 'settings', tab: 'ai' });
        expect(await box().inputValue()).toBe(REQUEST);
        await context.close();
      }
    });

    it('keeps the conversation, the box and the confirm step in a short panel', async () => {
      await write(
        [{ ...free, serviceCheck: { ok: false, cause: 'quota', message: 'Used up for now.' } }, hosted('openai', false)],
        earlier
      );
      for (const file of ['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'panels/Chat.css'])
        await page.addStyleTag({ content: readFileSync(resolve('src/renderer/src', file), 'utf8') });
      await page.addStyleTag({ content: 'body { margin: 0 } #root { width: 320px; height: 600px }' });
      await box().fill(`${REQUEST}\n`.repeat(8));
      await pick(FREE);
      await hasFocus(confirmStep());
      const size = async (css: string) => (await page.locator(css).boundingBox())!;
      const [log, composer, strip] = [await size('.chat-log'), await size('.composer'), await size('.chat-connect')];
      expect(log.height).toBeGreaterThan(71);
      expect(composer.y).toBeGreaterThanOrEqual(log.y + log.height);
      expect(strip.y).toBeGreaterThanOrEqual(composer.y + composer.height);
      expect(strip.y + strip.height).toBeLessThanOrEqual(600);
      // What doesn't fit is scrolled to.
      const use = page.getByRole('button', { name: 'Use free SiteOrigin AI', exact: true });
      await page.locator('.chat-connect').hover();
      await page.mouse.wheel(0, 1000);
      await expect
        .poll(async () => (await use.boundingBox())!.y + (await use.boundingBox())!.height)
        .toBeLessThanOrEqual(strip.y + strip.height);
      // Shorter still, the conversation gives way before the setup leaves the panel.
      const shorter = 600 - Math.round(log.height + strip.height - 96 - 30);
      await page.addStyleTag({ content: `#root { height: ${shorter}px }` });
      const last = await size('.chat-connect');
      expect((await size('.chat-log')).height).toBeLessThan(71);
      expect(last.height).toBeGreaterThanOrEqual(90);
      expect(last.y + last.height).toBeLessThanOrEqual(shorter);
    });
  });

  describe('a chat whose offline model is missing (#6980)', () => {
    const DRAFT = 'Which pages need images?';
    const PINNED = { provider: 'local', id: 'siteorigin-qwen3.5-2b', onDevice: 'local-2b' };
    const row = (target: string, phase: string) => ({
      target,
      phase,
      precision: 'q6',
      memoryBytes: 3 * 1024 ** 3,
      version: 'test',
      bytes: 1000,
      received: 0
    });
    let sequence = 0;
    const status = (phase: string, active: string | null = null, small = 'available') => ({
      sequence: ++sequence,
      platform: 'darwin-arm64',
      downloads: true,
      memory: { total: 1, available: 1 },
      recommended: null,
      active,
      performance: 'auto',
      resolvedPerformance: 'balanced',
      memoryTarget: 0,
      recommendedPrecision: 'q6',
      activePrecision: active ? 'q6' : null,
      models: [row('local-2b', phase), row('local-0.8b', small)]
    });
    const tell = (s: object) =>
      page.evaluate((next) => {
        const { bridge } = globalThis as unknown as { bridge: { editorModels: unknown; heard: Record<string, ((s: unknown) => void)[]> } };
        bridge.editorModels = next;
        for (const hear of bridge.heard['app:editorModels'] ?? []) hear(next);
      }, s);
    const returning = async (messages: object[], first: object, pick: object = PINNED) => {
      await mount([hosted('openai', true)], 'openai');
      await tell(first);
      await page.evaluate(
        ([list, pick]) => {
          const { so, bridge } = globalThis as unknown as {
            so: { show(id: string, m: unknown): void; patch(p: object): void };
            bridge: { settings: { ai: object } };
          };
          so.show('c_m', list);
          so.patch({ chatModels: { c_m: pick }, settings: { ...bridge.settings, ai: { ...bridge.settings.ai, editorModel: 'local-2b' } } });
        },
        [messages, pick] as const
      );
    };
    const earlier = [
      { id: 'm1', role: 'user', text: 'Hello', time: '2026-11-27T00:00:00.000Z' },
      { id: 'm2', role: 'assistant', text: 'Hi.', time: '2026-11-27T00:00:00.000Z' }
    ];
    const box = () => page.locator('.composer textarea');
    const says = (text: string) => page.getByText(text, { exact: true }).waitFor();

    it.each([
      ['with messages', earlier],
      ['with none', []]
    ])('leads to the named size and comes back with its draft unsent, %s', async (_, messages) => {
      await returning(messages, status('available'));
      await says('Studio One 2B isn’t on this computer. Download it to continue this chat.');
      expect(await page.getByText(/Wait for it/).count()).toBe(0);
      await page.getByRole('button', { name: 'Choose another model' }).waitFor();
      await page.getByRole('button', { name: 'Download Studio One 2B', exact: true }).click();
      expect(await modal()).toEqual({ kind: 'settings', tab: 'ai', editorModel: 'local-2b' });
      await page.evaluate('so.patch({ modal: null })');

      await tell(status('downloading'));
      await says('Downloading Studio One 2B…');
      await page.getByRole('button', { name: 'View progress', exact: true }).waitFor();
      await tell(status('loading'));
      await says('Starting Studio One 2B… You can continue this chat when it’s ready.');
      // Another size being ready is not this chat's.
      await tell(status('installed', 'local-0.8b', 'ready'));
      await page.getByRole('button', { name: 'Start Studio One 2B', exact: true }).focus();
      expect(await box().count()).toBe(0);

      await tell(status('ready', 'local-2b'));
      await expect.poll(() => box().inputValue()).toBe(DRAFT);
      // The keyboard was on a button that went: it goes on in the message box.
      await expect.poll(() => box().and(page.locator(':focus')).count()).toBe(1);
      await modelButton('Studio One 2B on this computer').waitFor();
      expect(await page.evaluate('so.drafted()')).toBe(DRAFT);
      for (const path of ['ai.send', 'app.setSettings', 'app.changeEditorModel']) expect(await calls(path)).toEqual([]);
    });

    it('keeps its own size beside another default, and goes on in the message box once Settings close', async () => {
      const small = { provider: 'local', id: 'siteorigin-qwen3.5-0.8b', onDevice: 'local-0.8b' };
      const pins = () => page.evaluate('JSON.stringify(so.picks())');
      await returning(earlier, status('ready', 'local-2b'), small);
      const pinned = await pins();
      expect(JSON.parse(pinned as string)).toEqual({ c_m: small });
      await page.getByRole('button', { name: 'Download Studio One 0.8B', exact: true }).click();
      expect(await modal()).toEqual({ kind: 'settings', tab: 'ai', editorModel: 'local-0.8b' });
      // Downloaded in Settings, it still isn't the size they start, and then it is.
      await tell(status('ready', 'local-2b', 'installed'));
      await says('Studio One 0.8B is downloaded but not in use. Choose Use for new chats in Settings to start it.');
      expect(await box().count()).toBe(0);
      await tell(status('installed', 'local-0.8b', 'ready'));
      await modelButton('Studio One 0.8B on this computer').waitFor();
      await page.evaluate('document.activeElement?.blur(); so.patch({ modal: null })');
      await expect.poll(() => box().and(page.locator(':focus')).count()).toBe(1);
      expect(await pins()).toBe(pinned);
      expect(await box().inputValue()).toBe(DRAFT);
      expect(await calls('ai.send')).toEqual([]);
      // Only the author's Send sends it, to the size this chat was kept on.
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await expect.poll(async () => (await calls('ai.send')).length).toBe(1);
      const [sent] = await calls('ai.send');
      expect(sent[0]).toBe(DRAFT);
      expect(JSON.stringify(sent)).toContain('local-0.8b');
    });

    it('offers no download it can’t make, and keeps the choice of another model', async () => {
      await returning(earlier, { ...status('available'), downloads: false });
      await says('Studio One 2B needs a download, which requires preview access. Choose another model to continue this chat.');
      expect(await page.getByRole('button', { name: /Studio One 2B|offline models/ }).count()).toBe(0);
      await page.getByRole('button', { name: 'Choose another model' }).click();
      await page.getByRole('menuitemradio', { name: /^GPT B/ }).click();
      await expect.poll(() => box().inputValue()).toBe(DRAFT);
      expect(await calls('ai.send')).toEqual([]);
    });
  });

  it('answers what happens to files and images from Attach files, in the Chat guide’s Context topic (#6137)', async () => {
    await mount([hosted('openai', true), hosted('anthropic', false), local(false)], 'openai');
    await page.getByRole('button', { name: 'Attach files', exact: true }).click();
    await page.getByText('What happens to files and images…', { exact: true }).click();
    const context = page.getByRole('tab', { name: 'Context', exact: true });
    await context.waitFor();
    expect(await context.getAttribute('aria-selected')).toBe('true');
    await page.getByRole('list', { name: 'What happens to files and images' }).waitFor({ state: 'visible' });
  });

  it('says what the free tier showed last, such as a used-up allowance, before it is chosen again (#3865)', async () => {
    const free: ProviderStatus = {
      id: 'siteorigin',
      label: 'SiteOrigin AI',
      configured: true,
      source: null,
      storage: 'local-file',
      models: [{ id: 'siteorigin-qwen4-35b-a3b', label: 'Studio Two' }],
      serviceCheck: { ok: false, cause: 'quota', message: 'Your free SiteOrigin AI allowance is used up for now.' }
    };
    await mount([free, hosted('openai', false), hosted('anthropic', false), local(false)], 'openai');
    await page.getByRole('button', { name: 'Set up free SiteOrigin AI', exact: true }).click();
    const use = page.getByRole('button', { name: 'Use free SiteOrigin AI', exact: true });
    // The problem first, then what it receives, then that the chat can be written in now but sent only later (#6137).
    const [problem, disclosure, scope] = await described(use);
    expect(problem).toBe('Your free SiteOrigin AI allowance is used up for now.');
    expect(disclosure).toContain('SiteOrigin receives your messages');
    expect(scope).toBe('Your choice applies to this chat only. You can write a message now and send it once your allowance is back.');
    // No longer the easy way on, and the way to another provider is beside the problem.
    expect(await use.getAttribute('class')).not.toContain('btn-primary');
    await page.getByRole('button', { name: 'Open AI settings', exact: true }).click();
    expect(await modal()).toEqual({ kind: 'settings', tab: 'ai' });
  });

  it('switches this chat to a provider that is set up, while the default has no key', async () => {
    await mount([hosted('openai', false), hosted('anthropic', true), local(false)], 'openai');
    // Another provider is set up, so the empty chat leads with switching to it (#3077), and it opens the model menu.
    await page.getByRole('heading', { name: 'Choose another model' }).waitFor();
    await page.getByRole('button', { name: 'Choose another model', exact: true }).click();
    await page.getByRole('menuitemradio', { name: 'Claude A, Anthropic', exact: true }).click();
    // The chat can send now; changing the default model is left to Settings.
    await modelButton('Claude A, Anthropic').waitFor();
    expect(await calls('app.setSettings')).toEqual([]);
    expect(await page.evaluate('so.provider()')).toBe('openai');
  });

  it('hints by Send at the key the Enter choice leaves to be learned, as the setting changes', async () => {
    await mount([hosted('openai', true)], 'openai');
    const hint = page.locator('.composer-keys');
    await expect.poll(() => hint.innerText()).toBe('⇧↩ for a new line');
    await page.evaluate('so.sendOnEnter(false)');
    await expect.poll(() => hint.innerText()).toBe('⌘↩ to send');
    // Enter writes a line and ⌘↩ sends, as the hint says.
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    await box.fill('One');
    await box.press('Enter');
    expect(await calls('ai.send')).toEqual([]);
    expect(await box.inputValue()).toBe('One\n');
    await box.press('Meta+Enter');
    await expect.poll(async () => (await calls('ai.send')).length).toBe(1);
    // While a request runs here, the same keys queue, and a screen reader hears the hint with the box.
    await page.evaluate("so.running('c_m')");
    await expect.poll(() => hint.innerText()).toBe('⌘↩ to queue');
    expect((await box.getAttribute('aria-describedby'))?.split(' ')).toContain(await hint.getAttribute('id'));
    // A request in another conversation no longer holds this one back (#5169): the message sends, and waits its turn.
    await page.evaluate("so.running('c_other')");
    await expect.poll(() => hint.innerText()).toBe('⌘↩ to send');
  });
});

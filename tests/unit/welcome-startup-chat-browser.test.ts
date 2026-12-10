/**
 * The Welcome screen's design finder (#5339): the real Welcome in a real browser over a stand-in for the preload whose
 * startup chat (#5337) the test drives, sending main's events itself. It covers the four ways Welcome offers it (a model
 * ready, on a first run and for a returning author; nothing set up; a local server that failed; AI features off) and the
 * conversation's controls: Enter to send, streamed words and steps, Stop, Start over, the finder's own model, and the
 * question before messages answered on this computer go elsewhere.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppSettings, ProviderStatus, RecentProject } from '@shared/api';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import type { StartupChatEvent, StartupChatModel, RecommendedDesign } from '@shared/startup-chat';
// Imported so a change to the finder reaches this test through the import graph (test:changed runs the tests a branch's
// changes reach). Vitest imports a stylesheet as nothing, so the page reads them from disk below.
import '../../src/renderer/src/Welcome.tsx?raw';
import '../../src/renderer/src/Welcome.css?raw';
import '../../src/renderer/src/components/StartupFinder.tsx?raw';
import '../../src/renderer/src/components/StartupFinder.css?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://welcome-startup-chat.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

/** Welcome on its own, with the settings and providers each test gives, and the store in reach to change them. */
const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { Welcome } from ${renderer('Welcome')};`,
  `import { useStore } from ${renderer('store')};`,
  "useStore.setState({ packs: { ready: true, refused: [], userDir: '', devDirs: [] }, settings: window.__settings, providers: window.__providers });",
  'window.__store = useStore;',
  "createRoot(document.getElementById('root')).render(h('div', { className: 'app-root' }, h(Welcome)));"
].join('\n');

/**
 * The preload. Every call is kept in `window.__calls`; the startup chat answers as main would (each send starts run-1,
 * run-2 and so on), and `window.__emit(channel, payload)` sends an event. The theme catalogue never answers.
 */
const BRIDGE = `
  window.__listeners = {};
  window.__calls = [];
  let runs = 0;
  window.__emit = (channel, payload) => (window.__listeners[channel] || []).slice().forEach((cb) => cb(payload));
  const never = new Promise(() => {});
  const reply = (path, args) => {
    switch (path) {
      case 'projects.recents': return window.__recents;
      case 'app.info': return { dev: false };
      case 'app.themeCatalogue':
      case 'app.checkThemeCatalogue': return never;
      case 'app.setSettings': return window.__settings;
      case 'ai.providers': return window.__providers;
      case 'ai.bundledModel': return window.__bundled;
      case 'ai.localModels': return window.__local ?? { ok: false, models: [], message: 'Could not connect to the server.' };
      case 'ai.startupChatState': return { sequence: 0, messages: [], active: null };
      case 'ai.startupChatSend': return { ok: true, runId: 'run-' + ++runs };
      case 'ai.startupChatStop': return true;
      case 'ai.startupChatReset': return { sequence: 1000, messages: [], active: null };
      default: return null;
    }
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' && !path ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on') {
        const [channel, cb] = args;
        (window.__listeners[channel] ||= []).push(cb);
        return () => { window.__listeners[channel] = window.__listeners[channel].filter((x) => x !== cb); };
      }
      window.__calls.push({ path, args: JSON.parse(JSON.stringify(args)) });
      const r = reply(path, args);
      return r instanceof Promise ? r : Promise.resolve(r);
    }
  });
  window.builder = any('');
`;

const css = [
  ...['tokens', 'reset', 'primitives', 'layout'].map((n) => `src/renderer/src/styles/${n}.css`),
  'src/renderer/src/Welcome.css',
  'src/renderer/src/panels/Chat.css',
  'src/renderer/src/components/StartupFinder.css'
]
  .map((p) => readFileSync(resolve(p), 'utf8'))
  .join('\n');

const LOCAL_URL = 'http://127.0.0.1:1234/v1';
const settings = (ai: Partial<AppSettings['ai']> = {}) => ({
  appearance: 'system',
  language: 'en',
  developerMode: false,
  externalEditor: { kind: 'system' },
  gitSnapshots: false,
  liveRelayUrl: null,
  shortcuts: { askAi: 'Mod+J' },
  ai: {
    enabled: true,
    provider: 'openai',
    models: { siteorigin: SITEORIGIN_AI_MODEL.id, openai: 'gpt-a', anthropic: 'claude-a', local: '' },
    local: { baseURL: LOCAL_URL, allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} },
    routing: 'fixed',
    frontier: null,
    sendOnEnter: true,
    setupAcknowledged: true,
    ...ai
  }
});
const provider = (id: ProviderStatus['id'], configured: boolean, extra: Partial<ProviderStatus> = {}): ProviderStatus => ({
  id,
  label: { siteorigin: 'SiteOrigin AI', openai: 'OpenAI', anthropic: 'Anthropic', local: 'Local model' }[id],
  configured,
  source: configured && id !== 'siteorigin' ? 'stored' : null,
  storage: 'local-file',
  models:
    id === 'openai'
      ? [
          { id: 'gpt-a', label: 'GPT A' },
          { id: 'gpt-b', label: 'GPT B' }
        ]
      : id === 'siteorigin'
        ? [{ id: SITEORIGIN_AI_MODEL.id, label: 'SiteOrigin AI' }]
        : id === 'anthropic'
          ? [{ id: 'claude-a', label: 'Claude A' }]
          : [],
  ...extra
});
/** A fresh install: the free tier offered, OpenAI chosen in Settings with no key, the local server's address unchecked. */
const FRESH = [provider('siteorigin', true), provider('openai', false), provider('anthropic', false), provider('local', true)];
/** OpenAI's key saved. */
const OPENAI = [provider('siteorigin', true), provider('openai', true), provider('anthropic', false), provider('local', true)];
const READY = { state: 'ready', model: 'Tiny model' };
const NONE = { state: 'unavailable' };

const project = (n: number): RecentProject => ({
  dir: `/Users/test/Sites/site-${n}`,
  name: `Site ${n}`,
  openedAt: new Date(Date.now() - n * 3600_000).toISOString()
});
const BUNDLED: StartupChatModel = { source: 'bundled', id: 'tiny', label: 'Tiny model', vision: false, leavesComputer: false };
const GPT_A: StartupChatModel = { source: 'openai', id: 'gpt-a', label: 'GPT A', vision: false, leavesComputer: true };
const DESIGN: RecommendedDesign = {
  themeId: 'coast',
  themeName: 'Coast',
  kitId: 'bakery',
  kitName: 'Harbour Bakery',
  availability: 'installed',
  version: '1.0.0',
  rationale: 'Warm colours and a menu page ready for your loaves.'
};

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
        name: 'welcome-startup-chat',
        enforce: 'pre',
        // Stylesheets are left out (the page loads them), and the editor's code never arrives.
        resolveId: (id, importer) =>
          id === '\0entry' || id === '\0editor'
            ? id
            : /\/editor-module$/.test(id)
              ? '\0editor'
              : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id))
                ? '\0empty'
                : null,
        load: (id) =>
          id === '\0entry'
            ? ENTRY
            : id === '\0empty'
              ? ''
              : id === '\0editor'
                ? 'export const loadEditor = () => new Promise(() => {}); export const editorModule = () => null;'
                : null
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('Welcome did not bundle');
  return chunk.code;
}

interface Setup {
  recents: RecentProject[];
  settings?: ReturnType<typeof settings>;
  providers?: ProviderStatus[];
  bundled?: { state: string; model?: string };
}
type Call = { path: string; args: unknown[] };

describe.skipIf(!browserInstalled)('Welcome’s design finder (#5339)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  const json = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  async function open(setup: Setup): Promise<{ page: Page; errors: string[]; close: () => Promise<void> }> {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const globals = [
      `window.__recents = ${json(setup.recents)};`,
      `window.__settings = ${json(setup.settings ?? settings())};`,
      `window.__providers = ${json(setup.providers ?? FRESH)};`,
      `window.__bundled = ${json(setup.bundled ?? NONE)};`
    ].join('');
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>html,body,#root,.app-root{height:100%;margin:0}</style><style>${css}</style><body><div id="root"></div><script>${globals}${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator(setup.recents.length ? '.recents' : '.welcome-hero').waitFor();
    return { page, errors, close: () => context.close() };
  }
  const calls = (page: Page, path: string) => page.evaluate<Call[]>(`window.__calls.filter((c) => c.path === ${json(path)})`);
  const sent = async (page: Page) => (await calls(page, 'ai.startupChatSend')).map((c) => c.args[0]);
  let sequence = 0;
  const emit = async (page: Page, ...events: Array<Omit<Extract<StartupChatEvent, { runId: string }>, 'sequence'>>) => {
    for (const e of events) await page.evaluate(`window.__emit('ai:startupChat', ${json({ ...e, sequence: ++sequence })})`);
  };
  const finder = (page: Page) => page.locator('.welcome-finder');
  const entry = (page: Page) => page.getByRole('button', { name: 'Find a design with AI', exact: true });
  const box = (page: Page) => finder(page).getByRole('textbox', { name: 'Describe the site you want' });
  const focused = (page: Page) =>
    page.evaluate(`document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent?.trim()`);

  it('takes the site from the first-run hero while the on-device model is ready, and streams the answer with its steps; Stop and Start over', async () => {
    sequence = 0;
    const { page, errors, close } = await open({ recents: [], bundled: READY });
    try {
      // New project keeps the focus a first run starts on, with the prompt under it.
      await expect.poll(() => focused(page)).toBe('New project');
      const hero = page.locator('.hero-finder');
      await hero.waitFor();
      await hero.getByRole('textbox').fill('A bakery with online orders');
      await hero.getByRole('textbox').press('Enter');
      // Named for the on-device model the composer promises, so a model that stops meanwhile sends nothing elsewhere.
      await expect.poll(() => sent(page)).toEqual([{ text: 'A bakery with online orders', model: 'bundled' }]);
      await finder(page).waitFor();
      await expect.poll(() => focused(page)).toBe('Describe the site you want');
      // The conversation goes on in the finder: the hero's prompt steps aside meanwhile.
      expect(await hero.count()).toBe(0);
      await emit(
        page,
        { type: 'started', runId: 'run-1', user: { role: 'user', runId: 'run-1', text: 'A bakery with online orders' } },
        { type: 'model', runId: 'run-1', model: BUNDLED },
        { type: 'tool', runId: 'run-1', step: { callId: 'c1', name: 'search_designs', status: 'running' } },
        { type: 'text', runId: 'run-1', delta: 'Here are **two** designs' }
      );
      await expect.poll(() => finder(page).locator('.msg-user').innerText()).toContain('A bakery with online orders');
      await expect.poll(() => finder(page).locator('.activity-list').innerText()).toContain('Searching the designs');
      expect(await finder(page).locator('.msg-ai .text strong').innerText()).toBe('two');
      expect(await finder(page).getByRole('log').getAttribute('aria-busy')).toBe('true');
      await finder(page).getByRole('button', { name: 'Stop', exact: true }).click();
      await expect.poll(async () => (await calls(page, 'ai.startupChatStop')).map((c) => c.args[0])).toEqual(['run-1']);
      await emit(page, { type: 'stopped', runId: 'run-1', reason: 'user' });
      await expect.poll(() => finder(page).locator('.finder-ended').innerText()).toContain('Stopped.');
      // What it had written stays, with the step it was taking marked as stopped.
      expect(await finder(page).locator('.msg-ai .text').innerText()).toContain('Here are two designs');
      await finder(page).getByRole('button', { name: 'Start over', exact: true }).click();
      await expect.poll(async () => (await calls(page, 'ai.startupChatReset')).length).toBe(1);
      await expect.poll(() => finder(page).locator('.msg-user').count()).toBe(0);
      await expect.poll(() => finder(page).getByRole('heading', { name: 'Describe the site you want' }).count()).toBe(1);
      // Closed, the hero's prompt is back, with the focus.
      await finder(page).getByRole('button', { name: 'Close Find a design', exact: true }).click();
      await expect
        .poll(() => page.evaluate(`document.activeElement?.id === document.querySelector('.hero-finder textarea')?.id`))
        .toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('opens from the rail beside the recent projects, and a model chosen in it goes with the next message, never to Settings', async () => {
    sequence = 0;
    const { page, errors, close } = await open({ recents: [project(1), project(2)], providers: OPENAI });
    try {
      // A returning author's Welcome has no hero: the rail's entry opens the finder, and the projects stay as they were.
      expect(await page.locator('.hero-finder').count()).toBe(0);
      expect(await entry(page).getAttribute('aria-expanded')).toBe('false');
      await entry(page).click();
      await finder(page).waitFor();
      expect(await entry(page).getAttribute('aria-expanded')).toBe('true');
      await expect.poll(() => focused(page)).toBe('Describe the site you want');
      expect(await page.locator('.recent-card').count()).toBe(2);
      expect(await page.locator('.recent-card:disabled').count()).toBe(0);
      for (const name of ['New project…', 'Themes', 'Open project…'])
        expect(await page.getByRole('button', { name, exact: true }).isEnabled(), name).toBe(true);
      // The finder takes its own column: the projects' pane keeps its own room beside it.
      const [pane, panel] = await Promise.all([page.locator('.welcome-main').boundingBox(), finder(page).boundingBox()]);
      expect(pane!.x + pane!.width).toBeLessThanOrEqual(panel!.x + 0.5);

      await box(page).fill('A portfolio for a potter');
      await box(page).press('Enter');
      // Settings' own model, left for main to read as it sends.
      await expect.poll(() => sent(page)).toEqual([{ text: 'A portfolio for a potter' }]);
      expect(await box(page).inputValue()).toBe('');
      await emit(
        page,
        { type: 'started', runId: 'run-1', user: { role: 'user', runId: 'run-1', text: 'A portfolio for a potter' } },
        { type: 'model', runId: 'run-1', model: GPT_A },
        { type: 'tool', runId: 'run-1', step: { callId: 'c1', name: 'search_designs', status: 'running' } },
        { type: 'tool', runId: 'run-1', step: { callId: 'c1', name: 'search_designs', status: 'done' } },
        { type: 'text', runId: 'run-1', delta: 'Harbour Bakery fits.' },
        {
          type: 'answer',
          runId: 'run-1',
          message: { role: 'assistant', runId: 'run-1', text: 'Harbour Bakery fits.', model: GPT_A, recommendations: [DESIGN] }
        }
      );
      await expect.poll(() => finder(page).locator('.turn-handled').innerText()).toContain('Answered by GPT A from OpenAI');
      const designs = finder(page).getByRole('list', { name: 'Recommended designs' });
      expect(await designs.innerText()).toContain('Harbour Bakery');
      expect(await designs.innerText()).toContain('from the Coast theme');
      // The steps it took, folded under the answer.
      expect(await finder(page).locator('.activity-list').count()).toBe(0);
      await finder(page).getByRole('button', { name: 'Show 1 step', exact: true }).click();
      expect(await finder(page).locator('.activity-list').innerText()).toContain('Searched the designs');

      // Another model for this chat alone.
      await finder(page).getByRole('button', { name: 'This chat: GPT A. Change this chat’s model', exact: true }).click();
      const menu = page.getByRole('menu', { name: 'Model for this chat' });
      await menu.waitFor();
      expect(await menu.getByRole('menuitemradio', { name: /^Default:/ }).getAttribute('aria-checked')).toBe('true');
      await menu.getByRole('menuitemradio', { name: 'GPT B, OpenAI', exact: true }).click();
      await finder(page).getByRole('button', { name: 'This chat: GPT B. Change this chat’s model', exact: true }).waitFor();
      await box(page).fill('Something darker');
      await box(page).press('Enter');
      await expect
        .poll(async () => (await sent(page))[1])
        .toEqual({ text: 'Something darker', model: { provider: 'openai', model: 'gpt-b' } });
      expect(await calls(page, 'app.setSettings')).toEqual([]);

      // A project folder dragged in while the finder is open is still Welcome's to open.
      const dataTransfer = await page.evaluateHandle(
        `(() => { const dt = new DataTransfer(); dt.items.add(new File(['x'], 'site.zip')); return dt; })()`
      );
      await page.dispatchEvent('.welcome-main', 'dragenter', { dataTransfer, bubbles: true, cancelable: true });
      await page.locator('.welcome-drop').waitFor();
      await page.dispatchEvent('.welcome-drop', 'dragleave', { dataTransfer, bubbles: true, cancelable: true });

      // Closed, the focus goes back to the rail's entry.
      await finder(page).getByRole('button', { name: 'Close Find a design', exact: true }).click();
      await expect.poll(() => finder(page).count()).toBe(0);
      await expect.poll(() => focused(page)).toBe('Find a design with AI');
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('leaves a first run as it was with no model set up, and opens on the ways to set one up', async () => {
    sequence = 0;
    const { page, errors, close } = await open({ recents: [], providers: FRESH });
    try {
      await expect.poll(() => focused(page)).toBe('New project');
      expect(await page.locator('.hero-finder').count()).toBe(0);
      await entry(page).click();
      await finder(page).waitFor();
      await finder(page).getByRole('heading', { name: 'Connect an AI provider' }).waitFor();
      expect(await box(page).count()).toBe(0);
      for (const name of ['Use free SiteOrigin AI', 'Connect a provider', 'Set up a local server', 'Turn off AI features'])
        expect(await finder(page).getByRole('button', { name, exact: true }).count(), name).toBe(1);
      // The free tier is the finder's own choice: the box comes, and Settings stay as they are.
      await finder(page).getByRole('button', { name: 'Use free SiteOrigin AI', exact: true }).click();
      await box(page).waitFor();
      await finder(page).getByRole('button', { name: 'This chat: SiteOrigin AI. Change this chat’s model', exact: true }).waitFor();
      await box(page).fill('A site for my choir');
      await box(page).press('Enter');
      await expect
        .poll(() => sent(page))
        .toEqual([{ text: 'A site for my choir', model: { provider: 'siteorigin', model: SITEORIGIN_AI_MODEL.id } }]);
      expect(await calls(page, 'app.setSettings')).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('says when the local server failed its check, and checks it again', async () => {
    sequence = 0;
    const failed = provider('local', true, { check: { ok: false, stage: 'server', message: 'Could not connect to the server.' } });
    const { page, errors, close } = await open({
      recents: [project(1)],
      settings: settings({ provider: 'local' }),
      providers: [...OPENAI.slice(0, 3), failed]
    });
    try {
      await entry(page).click();
      const notice = finder(page).locator('.finder-not-ready');
      await notice.waitFor();
      expect(await notice.innerText()).toContain('Can’t use your local model server.');
      expect(await notice.innerText()).toContain('Could not connect to the server.');
      // The server answers now: checked again, the notice goes.
      await page.evaluate(`window.__providers = ${json([...OPENAI.slice(0, 3), provider('local', true, { check: { ok: true } })])}`);
      await notice.getByRole('button', { name: 'Check again', exact: true }).click();
      await expect.poll(async () => (await calls(page, 'ai.localModels')).length).toBeGreaterThan(0);
      await expect.poll(() => notice.count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('offers no way in while AI features are off, and goes when they are turned off', async () => {
    sequence = 0;
    const off = await open({ recents: [], settings: settings({ enabled: false }), bundled: READY });
    try {
      expect(await off.page.locator('.hero-finder').count()).toBe(0);
      expect(await entry(off.page).count()).toBe(0);
      expect(await off.page.locator('.welcome-finder').count()).toBe(0);
      expect(await calls(off.page, 'ai.bundledModel')).toEqual([]);
    } finally {
      await off.close();
    }
    const { page, errors, close } = await open({ recents: [project(1)], providers: OPENAI });
    try {
      await entry(page).click();
      await finder(page).waitFor();
      await page.evaluate(
        `window.__store.setState({ settings: { ...window.__settings, ai: { ...window.__settings.ai, enabled: false } } })`
      );
      await expect.poll(() => finder(page).count()).toBe(0);
      expect(await entry(page).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('asks before messages answered on this computer go to a model elsewhere, and sends there once agreed', async () => {
    sequence = 0;
    const { page, errors, close } = await open({ recents: [project(1)], providers: OPENAI, bundled: READY });
    try {
      await entry(page).click();
      await box(page).fill('A bakery');
      await box(page).press('Enter');
      await expect.poll(() => sent(page)).toEqual([{ text: 'A bakery', model: 'bundled' }]);
      await emit(
        page,
        { type: 'started', runId: 'run-1', user: { role: 'user', runId: 'run-1', text: 'A bakery' } },
        { type: 'model', runId: 'run-1', model: BUNDLED },
        {
          type: 'answer',
          runId: 'run-1',
          message: { role: 'assistant', runId: 'run-1', text: 'Try Coast.', model: BUNDLED, recommendations: [] }
        }
      );
      await expect.poll(() => finder(page).locator('.turn-handled').innerText()).toContain('Answered by the on-device model');
      await finder(page).getByRole('button', { name: 'This chat: On-device model. Change this chat’s model', exact: true }).click();
      await page.getByRole('menuitemradio', { name: 'GPT A, OpenAI', exact: true }).click();
      await box(page).fill('Something warmer');
      await box(page).press('Enter');
      await expect
        .poll(async () => (await sent(page))[1])
        .toEqual({ text: 'Something warmer', model: { provider: 'openai', model: 'gpt-a' } });
      const question =
        'Earlier messages in this chat stayed on this computer. If this one goes to GPT A, they can go there too, with it or with a later message.';
      await emit(
        page,
        { type: 'started', runId: 'run-2', user: { role: 'user', runId: 'run-2', text: 'Something warmer' } },
        { type: 'model', runId: 'run-2', model: GPT_A },
        { type: 'failed', runId: 'run-2', error: { code: 'share', message: question } }
      );
      const asked = finder(page).getByRole('group', { name: question });
      await asked.waitFor();
      await asked.getByRole('button', { name: 'Send to GPT A', exact: true }).click();
      await expect
        .poll(async () => (await sent(page))[2])
        .toEqual({
          text: 'Something warmer',
          model: { provider: 'openai', model: 'gpt-a' },
          shareHistory: 'run-2'
        });
      // Cancel instead puts the message back in the box, to send elsewhere or not at all.
      await emit(
        page,
        { type: 'started', runId: 'run-3', user: { role: 'user', runId: 'run-3', text: 'Something warmer' } },
        { type: 'model', runId: 'run-3', model: GPT_A },
        { type: 'failed', runId: 'run-3', error: { code: 'share', message: question } }
      );
      await asked.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect.poll(() => asked.count()).toBe(0);
      expect(await box(page).inputValue()).toBe('Something warmer');
      expect(await calls(page, 'app.setSettings')).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
});

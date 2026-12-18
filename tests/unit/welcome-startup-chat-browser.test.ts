/**
 * The Welcome screen's design finder (#5339): the real Welcome in a real browser over a stand-in for the preload whose
 * startup chat (#5337) the test drives, sending main's events itself. The finder is part of Welcome: a column beside the
 * pane in a window wide enough for it, hidden to a strip at the window's edge (which is remembered), and over the pane
 * from that strip in a narrower window. It covers the four ways Welcome offers it (a model ready, on a first run and for
 * a returning author; nothing set up; a local server that failed; AI features off) and the conversation's controls:
 * Enter to send, streamed words and steps, Stop, Clear conversation, Hide, the finder's own model, and the question
 * before messages answered on this computer go elsewhere.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppSettings, ProviderStatus, RecentProject } from '@shared/api';
import { REST_MS } from '../../src/renderer/src/lib/recent-preview-intent';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import type { StartupChatEvent, StartupChatModel, RecommendedDesign } from '@shared/startup-chat';
// Imported so a change to the finder reaches this test through the import graph (test:changed runs the tests a branch's
// changes reach). Vitest imports a stylesheet as nothing, so the page reads them from disk below.
import '../../src/renderer/src/Welcome.tsx?raw';
import '../../src/renderer/src/Welcome.css?raw';
import '../../src/renderer/src/components/StartupFinder.tsx?raw';
import '../../src/renderer/src/components/StartupFinder.css?raw';
import '../../src/renderer/src/components/ThemesView.tsx?raw';
import '../../src/renderer/src/components/DesignGallery.tsx?raw';
import { getTheme } from '@catalogue/index';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://welcome-startup-chat.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

/** Welcome on its own, with the settings and providers each test gives, and the store in reach to change them. */
const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { Welcome } from ${renderer('Welcome')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'if (window.__packs) registerPacks(window.__packs);',
  `import { useStore } from ${renderer('store')};`,
  "useStore.setState({ packs: { ready: true, refused: [], userDir: '', devDirs: [] }, settings: window.__settings, providers: window.__providers });",
  'window.__store = useStore;',
  "createRoot(document.getElementById('root')).render(h('div', { className: 'app-root' }, h(Welcome)));"
].join('\n');

/**
 * The preload. Every call is kept in `window.__calls`; the startup chat answers as main would (each send starts run-1,
 * run-2 and so on), and `window.__emit(channel, payload)` sends an event. The theme catalogue never answers unless a test gives it a view.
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
      case 'projects.recentChoices': return window.__choicesHeld ? window.__choicesHeld.then(() => window.__recents) : window.__recents;
      case 'app.info': return { dev: false };
      // No design holds the words searched, which is all these tests search the gallery for.
      case 'app.searchDesigns': return { ranked: [[], [], [], [], []], themes: [] };
      case 'app.themeCatalogue':
      case 'app.checkThemeCatalogue': return window.__view ?? never;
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

/** Where Welcome remembers that the finder was hidden. */
const HIDDEN = 'siteorigin.welcome.finderHidden';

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
  /** The finder hidden to its strip on an earlier visit, as Welcome remembers it on this computer. */
  finderHidden?: boolean;
  /** Themes installed, for a test that opens the gallery. */
  packs?: unknown[];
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
      `window.__bundled = ${json(setup.bundled ?? NONE)};`,
      setup.packs
        ? `window.__packs = ${json(setup.packs)}; window.__view = { state: 'fresh', themes: [], revoked: [], featured: [], canCheck: false };`
        : '',
      setup.finderHidden ? `localStorage.setItem(${json(HIDDEN)}, '1');` : ''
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
  // Each event of a run as main sends it, less the sequence this numbers them with (Omit taken over each kind).
  type RunEvent = Extract<StartupChatEvent, { runId: string }>;
  type Unsequenced = RunEvent extends infer E ? (E extends RunEvent ? Omit<E, 'sequence'> : never) : never;
  const emit = async (page: Page, ...events: Unsequenced[]) => {
    for (const e of events) await page.evaluate(`window.__emit('ai:startupChat', ${json({ ...e, sequence: ++sequence })})`);
  };
  const finder = (page: Page) => page.locator('.welcome-finder');
  /** The strip's button at the window's edge, which shows the finder when it is hidden or the window is narrow. */
  const entry = (page: Page) => page.getByRole('button', { name: 'Ask AI', exact: true });
  const hide = (page: Page) => finder(page).getByRole('button', { name: 'Hide the AI panel', exact: true });
  /** Whether the focus is on the strip's button. */
  const onStrip = (page: Page) => page.evaluate(`document.activeElement?.classList.contains('welcome-finder-show') ?? false`);
  const remembered = (page: Page) => page.evaluate(`localStorage.getItem(${json(HIDDEN)})`);
  const box = (page: Page) => finder(page).getByRole('textbox', { name: 'Message the AI' });
  const focused = (page: Page) =>
    page.evaluate(`document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent?.trim()`);

  it('warms a recent site for a mouse that moves onto the card, never just for revealing the card', async () => {
    const { page, errors, close } = await open({ recents: [project(1), project(2)], providers: OPENAI });
    try {
      const first = page.locator('.recent-card').first();
      const second = page.locator('.recent-card').nth(1);
      const box = (await first.boundingBox())!;
      const x = Math.floor(box.x + box.width / 2),
        y = Math.floor(box.y + box.height / 2);
      // On return to Welcome the list can appear beneath a stationary mouse. Cover it then uncover it,
      // and replay the pointermove Chromium can send as the card's hover style takes effect.
      await page.evaluate(
        `document.body.insertAdjacentHTML('beforeend','<div id="blank" style="position:fixed;inset:0;z-index:100000"></div>')`
      );
      await page.mouse.move(x, y);
      await page.evaluate(`document.getElementById('blank').remove()`);
      await first.dispatchEvent('pointermove', { pointerType: 'mouse', clientX: x, clientY: y, movementX: 0, movementY: 0 });
      await page.waitForTimeout(REST_MS * 3);
      expect(await calls(page, 'projects.warm')).toEqual([]);
      // On macOS a genuine first move can itself report zero movement.
      await first.dispatchEvent('mousemove', { clientX: x, clientY: y, movementX: 0, movementY: 0 });
      const warmed = async () => (await calls(page, 'projects.warm')).map((c) => c.args[0]);
      await expect.poll(warmed).toEqual([project(1).dir]);
      // A site left before the delay, even under a stationary pointer, must not start a preview.
      await second.dispatchEvent('mousemove', { clientX: x, clientY: y + 100 });
      await second.dispatchEvent('pointerout', { pointerType: 'mouse' });
      await page.waitForTimeout(REST_MS * 2);
      expect(await warmed()).toEqual([project(1).dir]);
      await second.hover();
      await expect.poll(warmed).toEqual([project(1).dir, project(2).dir]);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('takes the site from the first-run hero while the on-device model is ready and the finder hidden, and streams the answer with its steps; Stop and Clear conversation', async () => {
    sequence = 0;
    const { page, errors, close } = await open({ recents: [], bundled: READY, finderHidden: true });
    try {
      // The heading keeps the focus a first run starts on, with the prompt under it.
      await expect.poll(() => focused(page)).toBe('Make your first website');
      const hero = page.locator('.hero-finder');
      await hero.waitFor();
      // The finder was hidden: its strip at the window's edge, and the hero offers the prompt in its place.
      expect(await finder(page).count()).toBe(0);
      expect(await entry(page).getAttribute('aria-expanded')).toBe('false');
      expect(await hero.locator('.hero-finder-label').innerText()).toBe('Or describe your site, and AI suggests a design to start from');
      // It says where the description goes, and the box is described by it.
      expect(await hero.locator('.hero-finder-model').innerText()).toBe('Uses the on-device model');
      expect(await hero.getByRole('textbox').getAttribute('aria-describedby')).toBe(
        await hero.locator('.hero-finder-model').getAttribute('id')
      );
      await hero.getByRole('textbox').fill('A bakery with online orders');
      await hero.getByRole('textbox').press('Enter');
      // Named for the on-device model the composer promises, so a model that stops meanwhile sends nothing elsewhere.
      await expect.poll(() => sent(page)).toEqual([{ text: 'A bakery with online orders', model: 'bundled' }]);
      await finder(page).waitFor();
      await expect.poll(() => focused(page)).toBe('Message the AI');
      // The conversation goes on in the finder, shown as its column again (and remembered so): the hero's prompt and the
      // strip step aside meanwhile.
      expect(await hero.count()).toBe(0);
      expect(await entry(page).count()).toBe(0);
      expect(await remembered(page)).toBeNull();
      await emit(
        page,
        { type: 'started', runId: 'run-1', user: { role: 'user', runId: 'run-1', text: 'A bakery with online orders' } },
        { type: 'model', runId: 'run-1', model: BUNDLED },
        { type: 'tool', runId: 'run-1', step: { callId: 'c1', name: 'search_designs', status: 'running' } },
        { type: 'text', runId: 'run-1', delta: 'Here are ' },
        { type: 'text', runId: 'run-1', delta: '**two** designs' }
      );
      await expect.poll(() => finder(page).locator('.msg-user').innerText()).toContain('A bakery with online orders');
      await expect.poll(() => finder(page).locator('.activity-list').innerText()).toContain('Searching the designs');
      expect(await finder(page).locator('.msg-ai .text').innerText()).toBe('Here are two designs');
      expect(await finder(page).locator('.msg-ai .text strong').innerText()).toBe('two');
      expect(await finder(page).getByRole('log').getAttribute('aria-busy')).toBe('true');
      await finder(page).getByRole('button', { name: 'Stop', exact: true }).click();
      await expect.poll(async () => (await calls(page, 'ai.startupChatStop')).map((c) => c.args[0])).toEqual(['run-1']);
      await emit(page, { type: 'stopped', runId: 'run-1', reason: 'user' });
      await expect.poll(() => finder(page).locator('.finder-ended').innerText()).toContain('Stopped.');
      // Sending it again goes where it went, and says so; or it can be written again.
      for (const name of ['Send again to the on-device model', 'Edit message'])
        expect(await finder(page).locator('.finder-ended').getByRole('button', { name, exact: true }).count(), name).toBe(1);
      // What it had written stays, with the step it was taking marked as stopped, and the log is idle again.
      expect(await finder(page).locator('.msg-ai .text').innerText()).toContain('Here are two designs');
      expect(await finder(page).locator('.activity.stopped').count()).toBe(1);
      expect(await finder(page).locator('.activity-list .spinner, .activity.running').count()).toBe(0);
      expect(await finder(page).getByRole('log').getAttribute('aria-busy')).toBeNull();
      // Clear conversation clears the conversation and what was being written, and the box keeps the focus.
      await box(page).fill('Half a thought');
      await finder(page).getByRole('button', { name: 'Clear conversation', exact: true }).click();
      await expect.poll(async () => (await calls(page, 'ai.startupChatReset')).length).toBe(1);
      await expect.poll(() => finder(page).locator('.msg-user').count()).toBe(0);
      await expect.poll(() => finder(page).getByRole('heading', { name: 'What would you like to do?' }).count()).toBe(1);
      expect(await box(page).inputValue()).toBe('');
      await expect.poll(() => focused(page)).toBe('Message the AI');
      // Hidden, the hero's prompt is back, with the focus, the strip with it, and the finder is remembered as hidden.
      expect(await hide(page).getAttribute('aria-expanded')).toBe('true');
      await hide(page).click();
      await expect
        .poll(() => page.evaluate(`document.activeElement?.id === document.querySelector('.hero-finder textarea')?.id`))
        .toBe(true);
      expect(await finder(page).count()).toBe(0);
      expect(await entry(page).getAttribute('aria-expanded')).toBe('false');
      expect(await remembered(page)).toBe('1');
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('describes theme selection before an automatic route, and the full assistant for a fixed general provider', async () => {
    for (const routing of ['automatic', 'fixed'] as const) {
      const { page, errors, close } = await open({ recents: [project(1)], providers: OPENAI, settings: settings({ routing }) });
      try {
        await box(page).waitFor();
        expect(await box(page).getAttribute('placeholder')).toBe(
          routing === 'automatic' ? 'A bakery with online orders and a menu page' : 'Ask for a theme, help, or a project to open'
        );
        expect((await finder(page).innerText()).includes('get help with Studio')).toBe(routing === 'fixed');
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    }
  });

  it('shows beside the recent projects as a column, hidden to a strip that is remembered, and a model chosen in it goes with the next message, never to Settings', async () => {
    sequence = 0;
    const { page, errors, close } = await open({ recents: [project(1), project(2)], providers: OPENAI });
    try {
      // A returning author's Welcome has no hero: the finder is a column beside the projects from the start, nothing to
      // open it with, and the projects stay as they were.
      expect(await page.locator('.hero-finder').count()).toBe(0);
      await box(page).waitFor();
      expect(await entry(page).count()).toBe(0);
      expect(await finder(page).getByRole('heading', { name: 'Ask AI', exact: true }).count()).toBe(1);
      expect(await hide(page).getAttribute('aria-expanded')).toBe('true');
      // Hidden, it is a strip at the window's edge, which takes the focus and is remembered on this computer.
      await hide(page).click();
      await expect.poll(() => finder(page).count()).toBe(0);
      expect(await entry(page).getAttribute('aria-expanded')).toBe('false');
      await expect.poll(() => onStrip(page)).toBe(true);
      expect(await remembered(page)).toBe('1');
      await page.reload();
      await page.locator('.recents').waitFor();
      await entry(page).waitFor();
      expect(await finder(page).count()).toBe(0);
      // The strip shows it again, the box taking the focus, and that is remembered too.
      await entry(page).click();
      await finder(page).waitFor();
      await expect.poll(() => focused(page)).toBe('Message the AI');
      expect(await entry(page).count()).toBe(0);
      expect(await remembered(page)).toBeNull();
      expect(await page.locator('.recent-card').count()).toBe(2);
      expect(await page.locator('.recent-card:disabled').count()).toBe(0);
      // The rail's own (Home has a Browse themes of its own too).
      for (const name of ['New project…', 'Browse themes', 'Open project…'])
        expect(await page.locator('.welcome-side').getByRole('button', { name, exact: true }).isEnabled(), name).toBe(true);
      // The finder takes its own column: the projects' pane keeps its own room beside it.
      const [pane, panel] = await Promise.all([page.locator('.welcome-main').boundingBox(), finder(page).boundingBox()]);
      expect(pane!.x + pane!.width).toBeLessThanOrEqual(panel!.x + 0.5);

      await box(page).fill('A portfolio for a potter');
      await box(page).press('Enter');
      // The model the composer shows, named, so Settings changed meanwhile never send it elsewhere.
      await expect.poll(() => sent(page)).toEqual([{ text: 'A portfolio for a potter', model: { provider: 'openai', model: 'gpt-a' } }]);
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
      // Its recommendation, as a card (#5340): the catalogue never answers here, so the card says what the answer said.
      const designs = finder(page).getByRole('region', { name: 'Recommended designs' });
      expect(await designs.innerText()).toContain('Harbour Bakery');
      expect(await designs.innerText()).toContain('Coast theme');
      // The steps it took, folded under the answer.
      expect(await finder(page).locator('.activity-list').count()).toBe(0);
      await finder(page).getByRole('button', { name: 'Show 1 step', exact: true }).click();
      expect(await finder(page).locator('.activity-list').innerText()).toContain('Searched the designs');
      await finder(page).getByRole('button', { name: 'Hide steps', exact: true }).click();
      expect(await finder(page).locator('.activity-list').count()).toBe(0);

      // Another model for this chat alone.
      await finder(page).getByRole('button', { name: 'This chat: GPT A. Change this chat’s model', exact: true }).click();
      const menu = page.getByRole('menu', { name: 'Model for this chat' });
      await menu.waitFor();
      expect(await menu.getByRole('menuitemradio', { name: /^Default:/ }).getAttribute('aria-checked')).toBe('true');
      await menu.getByRole('menuitemradio', { name: 'GPT B, OpenAI', exact: true }).click();
      const picked = finder(page).getByRole('button', { name: 'This chat: GPT B. Change this chat’s model', exact: true });
      await picked.waitFor();
      await picked.click();
      await menu.waitFor();
      expect(await menu.getByRole('menuitemradio', { name: 'GPT B, OpenAI', exact: true }).getAttribute('aria-checked')).toBe('true');
      expect(await menu.getByRole('menuitemradio', { name: /^Default:/ }).getAttribute('aria-checked')).toBe('false');
      await page.keyboard.press('Escape');
      await expect.poll(() => menu.count()).toBe(0);
      // Escape in the menu closes only the menu.
      expect(await finder(page).count()).toBe(1);
      // A dialog opened over Welcome (App settings, from the app's menu) takes the model menu away.
      await picked.click();
      await menu.waitFor();
      await page.evaluate(`window.__store.setState({ modal: { kind: 'settings', tab: 'ai' } })`);
      await expect.poll(() => menu.count()).toBe(0);
      await page.evaluate(`window.__store.setState({ modal: null })`);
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
      await expect.poll(() => page.locator('.welcome-drop').count()).toBe(0);

      // Beside the pane it is part of the screen: Escape in it leaves it where it is, the box keeping the focus. Its Hide
      // puts it away, the focus going to the strip that shows it again.
      await box(page).focus();
      await page.keyboard.press('Escape');
      await page.waitForTimeout(100);
      expect(await finder(page).count()).toBe(1);
      expect(await focused(page)).toBe('Message the AI');
      await hide(page).click();
      await expect.poll(() => finder(page).count()).toBe(0);
      await expect.poll(() => onStrip(page)).toBe(true);

      // Too narrow for three columns, it is not a column: the window narrowed with it shown, it gives way to the strip, and
      // the pane, where the focus was, stays in reach.
      await entry(page).click();
      await finder(page).waitFor();
      await page.locator('.recent-card').first().focus();
      await page.setViewportSize({ width: 900, height: 700 });
      await expect.poll(() => finder(page).count()).toBe(0);
      expect(await entry(page).getAttribute('aria-expanded')).toBe('false');
      expect(await page.locator('.welcome-main').getAttribute('inert')).toBeNull();
      expect(await page.evaluate(`document.activeElement?.classList.contains('recent-card')`)).toBe(true);
      // The strip shows it over the pane, which is out of reach (the strip too) until a click there puts it away.
      await entry(page).click();
      await finder(page).waitFor();
      await expect.poll(() => page.locator('.welcome-main').getAttribute('inert')).not.toBeNull();
      await expect.poll(() => focused(page)).toBe('Message the AI');
      expect(await page.locator('.welcome-finder-strip').getAttribute('inert')).not.toBeNull();
      const [over, side] = await Promise.all([finder(page).boundingBox(), page.locator('.welcome-side').boundingBox()]);
      expect(over!.x).toBeGreaterThanOrEqual(side!.x + side!.width - 0.5);
      await page.mouse.click(side!.x + side!.width + 40, 400);
      await expect.poll(() => finder(page).count()).toBe(0);
      expect(await page.locator('.welcome-main').getAttribute('inert')).toBeNull();
      expect(await page.locator('.welcome-finder-strip').getAttribute('inert')).toBeNull();
      // Over the pane, Escape puts it away as it would a dialog, the focus back on the strip.
      await entry(page).click();
      await box(page).waitFor();
      await expect.poll(() => focused(page)).toBe('Message the AI');
      await page.keyboard.press('Escape');
      await expect.poll(() => finder(page).count()).toBe(0);
      await expect.poll(() => onStrip(page)).toBe(true);
      expect(await page.locator('.welcome-main').getAttribute('inert')).toBeNull();
      // Wide again, the column is back as it was left (shown), and the strip goes, the focus on it going to the column.
      await page.setViewportSize({ width: 1280, height: 860 });
      await finder(page).waitFor();
      expect(await entry(page).count()).toBe(0);
      expect(await page.locator('.welcome-main').getAttribute('inert')).toBeNull();
      await expect.poll(() => focused(page)).toBe('Message the AI');
      // Narrowed with the focus in the column, which goes with it: the focus goes to the strip that shows it again.
      await box(page).focus();
      await page.setViewportSize({ width: 900, height: 700 });
      await expect.poll(() => finder(page).count()).toBe(0);
      await expect.poll(() => onStrip(page)).toBe(true);
      // Widened with the focus in the pane: the column comes back without taking it, whatever showed the finder before.
      await page.locator('.recent-card').first().focus();
      await page.setViewportSize({ width: 1280, height: 860 });
      await finder(page).waitFor();
      await page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
      expect(await page.evaluate(`document.activeElement?.classList.contains('recent-card')`)).toBe(true);
      await page.setViewportSize({ width: 900, height: 700 });
      await expect.poll(() => finder(page).count()).toBe(0);
      // Hidden as a column, shown over the narrow pane and widened with the focus in it: the finder goes with the overlay,
      // and the focus goes to the strip, which stays.
      await page.setViewportSize({ width: 1280, height: 860 });
      await finder(page).waitFor();
      await hide(page).click();
      await expect.poll(() => finder(page).count()).toBe(0);
      await page.setViewportSize({ width: 900, height: 700 });
      await entry(page).click();
      await box(page).waitFor();
      await expect.poll(() => focused(page)).toBe('Message the AI');
      await page.setViewportSize({ width: 1280, height: 860 });
      await expect.poll(() => finder(page).count()).toBe(0);
      await expect.poll(() => onStrip(page)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('leaves a first run’s focus as it was with no model set up, and the finder beside it shows the ways to set one up', async () => {
    sequence = 0;
    const { page, errors, close } = await open({ recents: [], providers: FRESH });
    try {
      await expect.poll(() => focused(page)).toBe('Make your first website');
      expect(await page.locator('.hero-finder').count()).toBe(0);
      // The finder is beside the hero from the start, on the ways to set a model up, and leaves the focus where it was.
      await finder(page).getByRole('heading', { name: 'Get help from AI' }).waitFor();
      expect(await entry(page).count()).toBe(0);
      expect(await box(page).count()).toBe(0);
      expect(await focused(page)).toBe('Make your first website');
      // Hidden and shown again, with no box, the finder's heading takes the focus; the hero offers no prompt meanwhile.
      await hide(page).click();
      await entry(page).waitFor();
      expect(await page.locator('.hero-finder').count()).toBe(0);
      await entry(page).click();
      await finder(page).getByRole('heading', { name: 'Get help from AI' }).waitFor();
      await expect
        .poll(() => page.evaluate(`document.activeElement?.tagName + ' ' + document.activeElement?.textContent?.trim()`))
        .toBe('H2 Ask AI');
      // Two ways to set one up, and nothing else (#6137).
      for (const name of ['Set up free SiteOrigin AI', 'Use your own key or local model'])
        expect(await finder(page).getByRole('button', { name, exact: true }).count(), name).toBe(1);
      for (const name of ['Connect a provider', 'Set up a local server', 'Turn off AI features'])
        expect(await finder(page).getByRole('button', { name, exact: true }).count(), name).toBe(0);
      // The free tier is confirmed in place, after what it receives: Escape steps back without closing the finder.
      await finder(page).getByRole('button', { name: 'Set up free SiteOrigin AI', exact: true }).click();
      await finder(page).getByRole('heading', { name: 'Use free SiteOrigin AI?' }).waitFor();
      await expect.poll(() => focused(page)).toBe('Use free SiteOrigin AI?');
      await page.keyboard.press('Escape');
      await expect.poll(() => focused(page)).toBe('Set up free SiteOrigin AI');
      await finder(page).getByRole('button', { name: 'Set up free SiteOrigin AI', exact: true }).click();
      // The finder's own choice: the box comes, and Settings stay as they are.
      await finder(page).getByRole('button', { name: 'Use free SiteOrigin AI', exact: true }).click();
      await box(page).waitFor();
      await finder(page).getByRole('button', { name: 'This chat: SiteOrigin AI. Change this chat’s model', exact: true }).waitFor();
      expect(await box(page).getAttribute('placeholder')).toBe('A bakery with online orders and a menu page');
      expect(await finder(page).innerText()).toContain('Describe the site you want');
      expect(await finder(page).innerText()).toContain('open a recent project');
      expect(await finder(page).innerText()).not.toContain('get help with Studio');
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
      // Beside the recent projects from the start.
      expect(await entry(page).count()).toBe(0);
      const notice = finder(page).locator('.finder-not-ready');
      await notice.waitFor();
      expect(await notice.innerText()).toContain('Can’t use your local model server.');
      expect(await notice.innerText()).toContain('Could not connect to the server.');
      // Checked again: the server answers now but its model doesn't, and the notice says so.
      const still = provider('local', true, { check: { ok: false, stage: 'chat', message: 'The model returned an error.' } });
      await page.evaluate(`window.__providers = ${json([...OPENAI.slice(0, 3), still])}`);
      await notice.getByRole('button', { name: 'Check again', exact: true }).click();
      await expect.poll(() => notice.innerText()).toContain('Your local model did not answer. The model returned an error.');
      expect(await calls(page, 'ai.localModels')).toHaveLength(1);
      // The server answers now: checked again, the notice goes, and a message goes to it.
      await page.evaluate(`window.__providers = ${json([...OPENAI.slice(0, 3), provider('local', true, { check: { ok: true } })])}`);
      await notice.getByRole('button', { name: 'Check again', exact: true }).click();
      await expect.poll(() => notice.count()).toBe(0);
      expect(await calls(page, 'ai.localModels')).toHaveLength(2);
      await box(page).fill('A site for a choir');
      await box(page).press('Enter');
      await expect
        .poll(async () => (await sent(page))[0])
        .toMatchObject({ text: 'A site for a choir', model: { provider: 'local', model: null } });
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('offers no way in while AI features are off, goes when they are turned off, and comes back as it was left', async () => {
    sequence = 0;
    // A hosted model is ready, so nothing but AI features being off keeps the hero's prompt away.
    const off = await open({ recents: [], settings: settings({ enabled: false }), providers: OPENAI, bundled: READY });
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
      await box(page).waitFor();
      expect(await entry(page).count()).toBe(0);
      await box(page).fill('A bakery');
      await box(page).press('Enter');
      await emit(page, { type: 'started', runId: 'run-1', user: { role: 'user', runId: 'run-1', text: 'A bakery' } });
      await finder(page).getByRole('button', { name: 'Stop', exact: true }).waitFor();
      const setAi = (enabled: boolean) =>
        page.evaluate(
          `window.__store.setState({ settings: { ...window.__settings, ai: { ...window.__settings.ai, enabled: ${enabled} } } })`
        );
      await setAi(false);
      // Main stops the run as AI features go off.
      await emit(page, { type: 'stopped', runId: 'run-1', reason: 'ai-off' });
      await expect.poll(() => finder(page).count()).toBe(0);
      expect(await entry(page).count()).toBe(0);
      // Turned on again, the finder is back as it was left: shown as Welcome's column, with no strip.
      await setAi(true);
      await box(page).waitFor();
      expect(await entry(page).count()).toBe(0);
      // Hidden, then AI features off and on again: the strip is back, and the finder stays hidden until it is shown.
      await hide(page).click();
      await entry(page).waitFor();
      await setAi(false);
      await expect.poll(() => entry(page).count()).toBe(0);
      expect(await finder(page).count()).toBe(0);
      await setAi(true);
      await entry(page).waitFor();
      await page.waitForTimeout(100);
      expect(await finder(page).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('writes the words a gallery search found nothing for into the finder, to be sent by the author (#6927)', async () => {
    const { page, errors, close } = await open({
      recents: [project(1)],
      providers: OPENAI,
      finderHidden: true,
      packs: [getTheme('foundation')]
    });
    try {
      await page.getByRole('button', { name: /^Browse themes/ }).click();
      const search = page.getByRole('combobox', { name: 'Search theme designs' });
      await search.fill('bicycle');
      const ask = page.getByRole('button', { name: 'Ask AI for designs' });
      await ask.click();
      const request = 'Suggest designs for my business. I searched for “bicycle”.';
      await expect.poll(() => box(page).inputValue()).toBe(request);
      await expect.poll(() => focused(page)).toBe('Message the AI');
      expect(await search.inputValue()).toBe('bicycle');
      // Hidden again, the finder gives the focus back to what asked for it, and asking again writes nothing twice.
      await hide(page).click();
      await expect.poll(() => focused(page)).toBe('Ask AI for designs');
      await ask.click();
      await expect.poll(() => box(page).inputValue()).toBe(request);
      // A message already being written is kept.
      await box(page).fill('We repair bikes.');
      await ask.click();
      await expect.poll(() => box(page).inputValue()).toBe(`We repair bikes.\n\n${request}`);
      expect(await sent(page)).toEqual([]);
      // With AI features off there is no finder, and nothing offers it.
      await page.evaluate(
        `window.__store.setState({ settings: { ...window.__settings, ai: { ...window.__settings.ai, enabled: false } } })`
      );
      await expect.poll(() => ask.count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('asks before messages answered on this computer go to a model elsewhere, and sends there once agreed', async () => {
    sequence = 0;
    const { page, errors, close } = await open({ recents: [project(1)], providers: OPENAI, bundled: READY });
    try {
      expect(await entry(page).count()).toBe(0);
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
      const refuse = (runId: string) =>
        emit(
          page,
          { type: 'started', runId, user: { role: 'user', runId, text: 'Something warmer' } },
          { type: 'model', runId, model: GPT_A },
          { type: 'failed', runId, error: { code: 'share', message: question } }
        );
      await refuse('run-2');
      const asked = finder(page).getByRole('group', { name: question });
      await asked.waitFor();
      // Cancel puts the message back in the box, ahead of anything written since, to send elsewhere or not at all.
      await box(page).fill('And a menu page');
      await asked.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect.poll(() => asked.count()).toBe(0);
      expect(await box(page).inputValue()).toBe('Something warmer\n\nAnd a menu page');
      expect(await sent(page)).toHaveLength(2);

      // Asked again, and agreed to after the menu has moved on: the message goes to the model the question named.
      await box(page).fill('Something warmer');
      await box(page).press('Enter');
      await expect.poll(async () => (await sent(page)).length).toBe(3);
      await refuse('run-3');
      await asked.waitFor();
      await finder(page).getByRole('button', { name: 'This chat: GPT A. Change this chat’s model', exact: true }).click();
      await page.getByRole('menuitemradio', { name: 'GPT B, OpenAI', exact: true }).click();
      await asked.getByRole('button', { name: 'Send to GPT A', exact: true }).click();
      await expect.poll(async () => (await sent(page)).length).toBe(4);
      expect((await sent(page))[3]).toEqual({
        text: 'Something warmer',
        model: { provider: 'openai', model: 'gpt-a' },
        shareHistory: 'run-3'
      });
      expect(await calls(page, 'app.setSettings')).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('sends a failed message again to the model it was meant for, not to whatever the default falls back to now', async () => {
    sequence = 0;
    const { page, errors, close } = await open({ recents: [project(1)], providers: OPENAI, bundled: READY });
    try {
      expect(await entry(page).count()).toBe(0);
      await box(page).fill('A bakery');
      await box(page).press('Enter');
      await expect.poll(() => sent(page)).toEqual([{ text: 'A bakery', model: 'bundled' }]);
      // It failed before the model answered, and the on-device model then went back to getting ready.
      await emit(
        page,
        { type: 'started', runId: 'run-1', user: { role: 'user', runId: 'run-1', text: 'A bakery' } },
        { type: 'failed', runId: 'run-1', error: { code: 'model', message: 'The model stopped answering.' } }
      );
      await page.evaluate(`window.__emit('ai:bundledModel', { state: 'warming' })`);
      await finder(page).getByRole('button', { name: 'This chat: GPT A. Change this chat’s model', exact: true }).waitFor();
      // Named for where it goes, whatever the menu says now.
      await finder(page).getByRole('button', { name: 'Try again with the on-device model', exact: true }).click();
      // Still on this computer: main says the on-device model isn't ready, rather than the brief going to OpenAI.
      await expect.poll(async () => (await sent(page))[1]).toEqual({ text: 'A bakery', model: 'bundled' });
      // Failed again, it can be put back in the box instead, to send to the model the menu shows.
      await emit(
        page,
        { type: 'started', runId: 'run-2', user: { role: 'user', runId: 'run-2', text: 'A bakery' } },
        { type: 'failed', runId: 'run-2', error: { code: 'unavailable', message: 'The on-device model isn’t ready yet.' } }
      );
      await finder(page).getByRole('button', { name: 'Edit message', exact: true }).click();
      await expect.poll(() => box(page).inputValue()).toBe('A bakery');
      expect(await finder(page).locator('.finder-failed').count()).toBe(0);
      await box(page).press('Enter');
      await expect.poll(async () => (await sent(page))[2]).toEqual({ text: 'A bakery', model: { provider: 'openai', model: 'gpt-a' } });
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('keeps a message put back in the box in sight while its model needs setting up, emptied or not', async () => {
    sequence = 0;
    const { page, errors, close } = await open({ recents: [project(1)], providers: FRESH, bundled: READY });
    try {
      expect(await entry(page).count()).toBe(0);
      await box(page).fill('A bakery');
      await box(page).press('Enter');
      await expect.poll(() => sent(page)).toEqual([{ text: 'A bakery', model: 'bundled' }]);
      await emit(
        page,
        { type: 'started', runId: 'run-1', user: { role: 'user', runId: 'run-1', text: 'A bakery' } },
        { type: 'failed', runId: 'run-1', error: { code: 'unavailable', message: 'The on-device model stopped.' } }
      );
      // The on-device model is gone, and Settings' OpenAI has no key: the finder offers the ways to set a model up.
      await page.evaluate(`window.__emit('ai:bundledModel', { state: 'unavailable' })`);
      await expect.poll(() => box(page).count()).toBe(0);
      await finder(page).getByRole('button', { name: 'Edit message', exact: true }).click();
      await expect.poll(() => box(page).inputValue()).toBe('A bakery');
      expect(await finder(page).getByRole('button', { name: 'Set up free SiteOrigin AI', exact: true }).count()).toBe(1);
      // Emptied to write it again, the box stays, and nothing can be sent until a model is ready.
      await box(page).fill('');
      await page.waitForTimeout(100);
      expect(await box(page).count()).toBe(1);
      await box(page).fill('A cafe');
      await box(page).press('Enter');
      await page.waitForTimeout(100);
      expect(await sent(page)).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('opens the project an answer was asked to open once, as its card does, and offers the matches of an unclear name (#6720)', async () => {
    sequence = 0;
    const { page, errors, close } = await open({ recents: [project(1), project(2)], providers: OPENAI, bundled: READY });
    try {
      const opened = async () => (await calls(page, 'projects.open')).map((c) => c.args[0]);
      const ask = async (runId: string, text: string) => {
        await box(page).fill(text);
        await box(page).press('Enter');
        await expect.poll(async () => (await sent(page)).length).toBe(Number(runId.slice(4)));
        await emit(page, { type: 'started', runId, user: { role: 'user', runId, text } }, { type: 'model', runId, model: BUNDLED });
      };
      // An unclear name: both matches offered, each with its own Open, and nothing opened until one is chosen.
      await ask('run-1', 'Open my site');
      const matches = [
        { dir: project(1).dir, name: 'Site 1' },
        { dir: project(2).dir, name: 'Site 2' }
      ];
      await emit(page, {
        type: 'answer',
        runId: 'run-1',
        message: { role: 'assistant', runId: 'run-1', text: 'Which one?', model: BUNDLED, recommendations: [], projects: matches }
      });
      const found = finder(page).getByRole('list', { name: 'Projects found' });
      await found.waitFor();
      expect(await found.getByRole('listitem').allInnerTexts()).toEqual([
        expect.stringContaining('Site 1'),
        expect.stringContaining('Site 2')
      ]);
      expect(await opened()).toEqual([]);
      await found.getByRole('button', { name: 'Open Site 2', exact: true }).click();
      await expect.poll(opened).toEqual([project(2).dir]);

      // The author's own click goes first: an answer asking to open another, arriving while the click waits on main,
      // gives way to it.
      await page.evaluate('window.__choicesHeld = new Promise((r) => (window.__releaseChoices = r)); void 0');
      await ask('run-2', 'Open site 1');
      await found.getByRole('button', { name: 'Open Site 1', exact: true }).click();
      await emit(page, {
        type: 'answer',
        runId: 'run-2',
        message: {
          role: 'assistant',
          runId: 'run-2',
          text: 'Opening Site 2.',
          model: BUNDLED,
          recommendations: [],
          projects: [matches[1]]
        },
        open: matches[1]
      });
      await page.evaluate('window.__choicesHeld = null; window.__releaseChoices()');
      await expect.poll(opened).toEqual([project(2).dir, project(1).dir]);

      // Asked to open one by name: opened as the answer arrives, once, and not again when the same event comes twice.
      await ask('run-3', 'Open site 1');
      const answer = {
        type: 'answer' as const,
        runId: 'run-3',
        message: {
          role: 'assistant' as const,
          runId: 'run-3',
          text: 'Opening Site 1.',
          model: BUNDLED,
          recommendations: [],
          projects: [matches[0]]
        },
        open: matches[0]
      };
      await emit(page, answer);
      await expect.poll(opened).toEqual([project(2).dir, project(1).dir, project(1).dir]);
      await page.evaluate(`window.__emit('ai:startupChat', ${json({ ...answer, sequence })})`);
      // A project whose folder has gone is said to be missing, with nothing to open it by.
      await ask('run-4', 'Open the old one');
      await emit(page, {
        type: 'answer',
        runId: 'run-4',
        message: {
          role: 'assistant',
          runId: 'run-4',
          text: 'Its folder is missing.',
          model: BUNDLED,
          recommendations: [],
          projects: [{ dir: '/Volumes/Old/site', name: 'Old site', missing: true }]
        }
      });
      const gone = finder(page).getByRole('list', { name: 'Projects found' }).last();
      await expect.poll(() => gone.innerText()).toContain('Folder not found');
      expect(await gone.getByRole('button').count()).toBe(0);
      // A project no longer on the list (removed while the answer was written) is said to be so, and never opened.
      await ask('run-5', 'Open the removed one');
      const removed = { dir: '/Users/test/Sites/removed', name: 'Removed' };
      await emit(page, {
        type: 'answer',
        runId: 'run-5',
        message: { role: 'assistant', runId: 'run-5', text: 'Opening Removed.', model: BUNDLED, recommendations: [], projects: [removed] },
        open: removed
      });
      const unavailable = () =>
        page.evaluate<number>(
          `window.__store.getState().toasts.filter((t) => t.kind === 'error' && t.text === 'That project isn’t on your recent projects now, or its folder is missing.').length`
        );
      await expect.poll(unavailable).toBe(1);
      expect(await opened()).toEqual([project(2).dir, project(1).dir, project(1).dir]);
      // Nor one the list holds whose folder has gone since the answer found it: the list is asked again, as it is now.
      await page.evaluate(`window.__recents = window.__recents.map((r, i) => (i === 0 ? { ...r, missing: true } : r))`);
      await page.evaluate('window.__store.setState({ toasts: [] })');
      await ask('run-6', 'Open site 1 again');
      await emit(page, {
        type: 'answer',
        runId: 'run-6',
        message: {
          role: 'assistant',
          runId: 'run-6',
          text: 'Opening Site 1.',
          model: BUNDLED,
          recommendations: [],
          projects: [matches[0]]
        },
        open: matches[0]
      });
      await expect.poll(unavailable).toBe(1);
      expect(await opened()).toEqual([project(2).dir, project(1).dir, project(1).dir]);
      // A click that came to nothing holds back no answer after it: the next one asked to open a project opens it.
      await page.evaluate('window.__store.setState({ toasts: [] })');
      await page.evaluate('window.__choicesHeld = new Promise((r) => (window.__releaseChoices = r)); void 0');
      await finder(page)
        .getByRole('list', { name: 'Projects found' })
        .last()
        .getByRole('button', { name: 'Open Site 1', exact: true })
        .click();
      await page.evaluate('window.__choicesHeld = null; window.__releaseChoices()');
      await expect.poll(unavailable).toBe(1);
      await ask('run-7', 'Open site 2');
      await emit(page, {
        type: 'answer',
        runId: 'run-7',
        message: {
          role: 'assistant',
          runId: 'run-7',
          text: 'Opening Site 2.',
          model: BUNDLED,
          recommendations: [],
          projects: [matches[1]]
        },
        open: matches[1]
      });
      await expect.poll(opened).toEqual([project(2).dir, project(1).dir, project(1).dir, project(2).dir]);
      // Nor does one whose check failed.
      await page.evaluate('window.__store.setState({ toasts: [] })');
      await page.evaluate('window.__choicesHeld = new Promise((_, no) => (window.__failChoices = no)); void 0');
      await finder(page)
        .getByRole('list', { name: 'Projects found' })
        .last()
        .getByRole('button', { name: 'Open Site 2', exact: true })
        .click();
      await page.evaluate(`const no = window.__failChoices; window.__choicesHeld = null; no(new Error('no answer'))`);
      await expect
        .poll(() =>
          page.evaluate<boolean>(
            `window.__store.getState().toasts.some((t) => t.kind === 'error' && t.text === 'Could not open the project: no answer')`
          )
        )
        .toBe(true);
      await ask('run-8', 'Open site 2 again');
      await emit(page, {
        type: 'answer',
        runId: 'run-8',
        message: {
          role: 'assistant',
          runId: 'run-8',
          text: 'Opening Site 2.',
          model: BUNDLED,
          recommendations: [],
          projects: [matches[1]]
        },
        open: matches[1]
      });
      await expect.poll(opened).toEqual([project(2).dir, project(1).dir, project(1).dir, project(2).dir, project(2).dir]);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
});

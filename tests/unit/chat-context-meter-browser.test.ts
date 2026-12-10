/**
 * The composer's context ring (#4543): how full the next request leaves the model's window, in a popover with the count
 * in tokens, Compact conversation (unavailable, and saying why, while a request runs or nothing older is there), and the
 * share at which a message compacts first. A compaction marks the log. The real Chat panel and store run in a real
 * browser over a fake preload bridge.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://chat-context-meter.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Chat } from ${src('renderer/src/panels/Chat')};`,
  `import { applyAiEvent, useStore } from ${src('renderer/src/store')};`,
  "const provider = { id: 'openai', label: 'OpenAI', configured: true, source: 'stored', storage: 'local-file', models: [{ id: 'gpt-a', label: 'GPT A', contextWindow: 200000 }, { id: 'gpt-small', label: 'GPT Small', contextWindow: 64000 }, { id: 'gpt-tiny', label: 'GPT Tiny', contextWindow: 8192 }] };",
  "window.mount = (state, messages, model = 'gpt-a', extra = {}) => {",
  "  const settings = { ai: { enabled: true, provider: 'openai', routing: 'fixed', frontier: null, models: { siteorigin: '', openai: model, anthropic: '', local: '' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'auto', contextWindow: null, modelsByServer: {} }, sendOnEnter: true, setupAcknowledged: true, autoCompact: null }, developerMode: false };",
  '  window.bridge.settings = settings;',
  '  window.bridge.providers = [provider];',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, revision: 1, history: { canUndo: false, canRedo: false, entries: [] } }, pageId: state.site.homePageId, selection: null,",
  "    settings, providers: [provider], conversation: { id: 'c_1', title: 'Home', createdAt: '2026-11-29T00:00:00.000Z', messages, ...extra },",
  "    chatMode: 'edit', aiOpen: true, mode: 'edit', chatContextEnabled: { page: true, scope: 'page' }",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(Chat)));",
  '};',
  "window.busy = (on) => flushSync(() => useStore.setState({ runStatus: on ? 'running' : null, activeRunId: on ? 'run_x' : null, runConversationId: on ? 'c_other' : null }));",
  'window.compactions = () => useStore.getState().conversation.compactions;',
  // As main tells the editor a request compacted the conversation before it went.
  "window.compacted = (compactions) => applyAiEvent({ runId: 'run_x', conversationId: 'c_1', kind: 'compacted', compactions });"
].join('\n');

/** The preload bridge: settings and providers, and a compaction that answers as main does; it records every call. */
const BRIDGE = `
  window.bridge = { calls: [] };
  const b = window.bridge;
  const answers = {
    'app.getSettings': () => b.settings,
    'ai.providers': () => b.providers,
    'ai.compactConversation': (id) => ({ id, compactions: [{ throughId: 'a1', time: '2026-12-08T00:00:00.000Z' }] }),
    'app.setSettings': (patch) => (b.settings = { ...b.settings, ai: { ...b.settings.ai, ...patch.ai } })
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
        name: 'chat-context-meter',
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

const time = '2026-12-01T00:00:00.000Z';
const done = { status: 'no-changes', summary: 'Done.', changes: [], validation: [], canUndo: false };
const pasted = (i: number) => `Rewrite section ${i} with this copy: ${'lorem ipsum dolor sit amet '.repeat(60)}end`;
/** Three exchanges whose requests are long, as pasted copy is: the two older ones can be compacted. */
const messages = [0, 1, 2].flatMap((i) => [
  { id: `u${i}`, role: 'user', text: pasted(i), time },
  { id: `a${i}`, role: 'assistant', text: 'Done.', time, runId: `run_${i}`, result: done }
]);

type Calls = Array<[string, ...unknown[]]>;
type Win = {
  mount(s: unknown, m: unknown, model?: string, extra?: unknown): void;
  busy(on: boolean): void;
  compactions(): unknown;
  compacted(c: unknown): void;
  bridge: { calls: Calls };
};

describe.skipIf(!browserInstalled)('the context ring (#4543)', { timeout: 30_000 }, () => {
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
  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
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
  });
  afterEach(async () => {
    expect(errors).toEqual([]);
    await context.close();
  });

  const mount = (m: unknown, model?: string, extra?: unknown) =>
    page.evaluate(([s, ms, md, ex]) => (globalThis as unknown as Win).mount(s, ms, md as string | undefined, ex), [
      createStarterState('business', 'Studio', false) as unknown,
      m,
      model,
      extra
    ] as const);
  const ring = () => page.getByRole('button', { name: /^Context window, \d+% used$/ });
  /** The accessible name of what has the keyboard's focus. */
  const focusedName = () => page.evaluate(`document.activeElement?.getAttribute('aria-label') ?? ''`);
  const percent = async () => Number(/(\d+)%/.exec((await ring().getAttribute('aria-label')) ?? '')![1]);

  it('says how much of the window the next request takes, and opens the count with Compact conversation', async () => {
    await mount(messages);
    const before = await percent();
    expect(before).toBeGreaterThan(0);
    expect(await ring().getAttribute('data-level')).toBe('ok');
    // A long message being written takes more of it.
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('word '.repeat(4000));
    await expect.poll(percent).toBeGreaterThan(before);

    await ring().click();
    const popover = page.getByRole('dialog', { name: 'Context window' });
    await expect.poll(() => popover.isVisible()).toBe(true);
    expect(await popover.textContent()).toMatch(/\d+(\.\d)?k of 200k tokens/);
    const bar = popover.getByRole('progressbar');
    expect(Number(await bar.getAttribute('aria-valuenow'))).toBe(await percent());
    const compact = popover.getByRole('button', { name: 'Compact conversation' });
    expect(await compact.getAttribute('aria-disabled')).not.toBe('true');

    await compact.click();
    // Main answers with where it compacted: the log marks it after that message, and the next request replays less.
    await expect.poll(() => page.locator('.chat-compacted').count()).toBe(1);
    const calls = await page.evaluate(() => (globalThis as unknown as Win).bridge.calls);
    expect(calls.filter((c) => c[0] === 'ai.compactConversation')).toEqual([['ai.compactConversation', 'c_1', 'w']]);
    expect(await page.evaluate(() => (globalThis as unknown as Win).compactions())).toEqual([
      { throughId: 'a1', time: '2026-12-08T00:00:00.000Z' }
    ]);
    const marker = page.locator('.chat-compacted');
    expect(await marker.textContent()).toContain('Conversation compacted');
    // Right after the reply it took in last, before the next request.
    /** The message id of the row just before or after the marker, by its place among its siblings. */
    const around = (side: 'preceding' | 'following') =>
      marker.locator(`xpath=${side}-sibling::*[1]/descendant-or-self::*[@data-message-id][1]`).getAttribute('data-message-id');
    expect(await around('preceding')).toBe('a1');
    expect(await around('following')).toBe('u2');
  });

  it('turns amber from 70% and red from 90% of a small window', async () => {
    await mount(messages, 'gpt-small');
    const box = page.getByRole('textbox', { name: 'Message', exact: true });
    const level = () => ring().getAttribute('data-level');
    await box.fill('');
    const base = await percent();
    // About four characters a token: enough words to pass 70%, then 90%, of the 64,000-token window.
    const words = (pct: number) => 'word '.repeat(Math.ceil(((pct - base) / 100) * 64_000 * 0.8));
    await box.fill(words(75));
    await expect.poll(level).toBe('warn');
    await box.fill(words(95));
    await expect.poll(level).toBe('full');
  });

  it('says why Compact conversation is unavailable, and Escape puts the popover away onto its ring', async () => {
    // One exchange: nothing older to compact.
    await mount(messages.slice(0, 2));
    await ring().click();
    const popover = page.getByRole('dialog', { name: 'Context window' });
    const compact = popover.getByRole('button', { name: 'Compact conversation' });
    expect(await compact.getAttribute('aria-disabled')).toBe('true');
    expect(await popover.textContent()).toContain('nothing older in this conversation to compact');
    await page.keyboard.press('Escape');
    await expect.poll(() => popover.count()).toBe(0);
    expect(await focusedName()).toMatch(/^Context window, \d+% used$/);
    // Tab past its last control returns to the ring too.
    await ring().click();
    // From a choice that is not the chosen one (out of the tab order, as in any radio group) as much as from the chosen one.
    await popover.getByRole('radio', { name: '90%' }).focus();
    await page.keyboard.press('Tab');
    await expect.poll(() => popover.count()).toBe(0);
    expect(await focusedName()).toMatch(/^Context window, \d+% used$/);

    // While a request runs, in this thread or another, it waits for the AI.
    await page.evaluate(() => (globalThis as unknown as Win).busy(true));
    await ring().click();
    expect(await popover.textContent()).toContain('Available when the AI finishes.');
    expect(await compact.getAttribute('aria-disabled')).toBe('true');
    await compact.click({ force: true });
    const calls = await page.evaluate(() => (globalThis as unknown as Win).bridge.calls);
    expect(calls.some((c) => c[0] === 'ai.compactConversation')).toBe(false);
  });

  it('keeps the share chosen to compact at automatically in Settings', async () => {
    await mount(messages);
    await ring().click();
    const popover = page.getByRole('dialog', { name: 'Context window' });
    const eighty = popover.getByRole('radio', { name: '80%' });
    await eighty.click();
    await expect
      .poll(async () => (await page.evaluate(() => (globalThis as unknown as Win).bridge.calls)).filter((c) => c[0] === 'app.setSettings'))
      .toEqual([['app.setSettings', { ai: { autoCompact: 80 } }]]);
    // The choice shows as saved.
    await expect.poll(() => eighty.getAttribute('aria-checked')).toBe('true');
  });

  it('shows a small window compacting at 80% while nothing is chosen, and saves Off or the share when chosen (#5306)', async () => {
    const saved = async () =>
      (await page.evaluate(() => (globalThis as unknown as Win).bridge.calls)).filter((c) => c[0] === 'app.setSettings');
    await mount(messages, 'gpt-tiny');
    await ring().click();
    const popover = page.getByRole('dialog', { name: 'Context window' });
    await expect.poll(() => popover.getByRole('radio', { name: '80%' }).getAttribute('aria-checked')).toBe('true');
    expect(await popover.getByRole('radio', { name: 'Off' }).getAttribute('aria-checked')).toBe('false');
    // The share shown, chosen, is saved: another model keeps it.
    await popover.getByRole('radio', { name: '80%' }).click();
    await expect.poll(saved).toEqual([['app.setSettings', { ai: { autoCompact: 80 } }]]);
    await popover.getByRole('radio', { name: 'Off' }).click();
    await expect.poll(saved).toEqual([
      ['app.setSettings', { ai: { autoCompact: 80 } }],
      ['app.setSettings', { ai: { autoCompact: 'off' } }]
    ]);
    await expect.poll(() => popover.getByRole('radio', { name: 'Off' }).getAttribute('aria-checked')).toBe('true');
  });

  it('shows a large window off while nothing is chosen, and saves Off when it is chosen', async () => {
    await mount(messages);
    await ring().click();
    const popover = page.getByRole('dialog', { name: 'Context window' });
    const off = popover.getByRole('radio', { name: 'Off' });
    expect(await off.getAttribute('aria-checked')).toBe('true');
    await off.click();
    await expect
      .poll(async () => (await page.evaluate(() => (globalThis as unknown as Win).bridge.calls)).filter((c) => c[0] === 'app.setSettings'))
      .toEqual([['app.setSettings', { ai: { autoCompact: 'off' } }]]);
  });

  it('marks each compaction the conversation was saved with, after the message it took in last', async () => {
    await mount(messages, undefined, {
      compactions: [
        { throughId: 'a0', time },
        { throughId: 'a1', time }
      ]
    });
    await expect.poll(() => page.locator('.chat-compacted').count()).toBe(2);
    const markers = page.locator('.chat-compacted');
    const after = [];
    for (let i = 0; i < (await markers.count()); i++)
      after.push(
        await markers
          .nth(i)
          .locator('xpath=preceding-sibling::*[1]/descendant-or-self::*[@data-message-id][1]')
          .getAttribute('data-message-id')
      );
    expect(after).toEqual(['a0', 'a1']);
  });

  it('marks a compaction the request made before it went', async () => {
    await mount(messages);
    await page.evaluate(() => (globalThis as unknown as Win).compacted([{ throughId: 'a1', time: '2026-12-08T00:00:00.000Z' }]));
    await expect.poll(() => page.locator('.chat-compacted').count()).toBe(1);
  });
});

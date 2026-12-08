/**
 * The AI conversation log stays at its end while the author is there, and offers Jump to latest only once they scroll
 * back (#4188). Two cases used to leave new content out of sight with no scrolling by the author: a message sent
 * straight after Undo all, with the run strip and a queued follow-up taking height from the log as they appeared, and a
 * turn's details opened at the foot of the log, which opened entirely below its bottom edge. The real Chat panel, store
 * and stylesheet run in a real browser, in a panel short enough for the log to scroll.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://chat-follow.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const css = readFileSync(resolve('src/renderer/src/panels/Chat.css'), 'utf8');
const PROVIDERS = JSON.stringify([
  {
    id: 'local',
    label: 'Local model',
    configured: true,
    source: 'stored',
    storage: 'local-file',
    models: [{ id: 'test-model', label: 'Test model' }]
  }
]);

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Chat } from ${src('renderer/src/panels/Chat')};`,
  `import { applyAiEvent, useStore } from ${src('renderer/src/store')};`,
  "const time = '2026-12-07T00:00:00.000Z';",
  "const model = { provider: 'local', id: 'test-model', label: 'Test model', localServer: 'http://127.0.0.1:9/v1' };",
  "const ctx = (state, mode) => ({ pageId: state.site.homePageId, pageTitle: 'About', selection: null, selectionLabel: null, viewport: 1280, mode });",
  // A long summary, so one turn fills most of the short panel.
  "const long = (n) => Array.from({ length: n }, (_, i) => 'Line ' + (i + 1) + ' of what the turn found and did.').join('\\n\\n');",
  // `edits`: earlier site renames, the latest of them the newest step in History, so its card offers Undo all.
  // `answer`: questions, the latest answered with a reply long enough to fill the log and details under its foot.
  'window.mount = (state, kind) => {',
  'const messages = [];',
  'const entries = [];',
  'for (let i = 0; i < 4; i++) {',
  "  const runId = 'run_' + i;",
  "  messages.push({ id: 'm_u' + i, role: 'user', text: kind === 'edits' ? 'Rename the site ' + i : 'Question ' + i, time, context: ctx(state, kind === 'edits' ? 'edit' : 'ask') });",
  "  if (kind === 'edits') {",
  "    const summary = 'Renamed the site to Studio ' + i + '.\\n\\n' + long(6);",
  "    messages.push({ id: 'm_a' + i, role: 'assistant', text: summary, time, runId, model, activities: [{ id: 'a' + i, label: 'Renamed the site', status: 'done', tool: 'set_site' }], result: { status: 'completed', summary, changes: [{ label: 'Renamed the site' }], validation: [], checks: [], canUndo: true } });",
  "    entries.push({ id: 'h_' + i, label: 'AI: Rename the site', source: 'ai', time, revision: i + 2, applied: true, runId });",
  '  } else {',
  "    const summary = 'The answer to question ' + i + '.\\n\\n' + long(i === 3 ? 30 : 4);",
  "    messages.push({ id: 'm_a' + i, role: 'assistant', text: summary, time, runId, model, result: { status: 'no-changes', summary, changes: [], validation: [], checks: [], canUndo: false, ask: true } });",
  '  }',
  '}',
  "const settings = { ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} }, sendOnEnter: true }, developerMode: false };",
  'flushSync(() => useStore.setState({',
  "  screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, revision: 6, history: { canUndo: entries.length > 0, canRedo: false, undoLabel: entries.length ? 'AI: Rename the site' : undefined, entries } }, pageId: state.site.homePageId,",
  `  settings, providers: ${PROVIDERS}, conversation: { id: 'c_f', title: 'Follow', createdAt: time, messages },`,
  "  runStatus: null, activeRunId: null, runMode: null, runConversationId: null, chatMode: kind === 'edits' ? 'edit' : 'ask', aiOpen: true",
  '}));',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Chat)));",
  '};',
  'window.so = {',
  // History reports the latest turn undone, as it does once Undo all has gone through (src/shared/turns.ts).
  '  undone: () => {',
  '    const snap = useStore.getState().snapshot;',
  "    const entries = snap.history.entries.map((e) => (e.runId === 'run_3' ? { ...e, applied: false } : e));",
  "    useStore.setState({ snapshot: { ...snap, revision: snap.revision + 1, history: { ...snap.history, canRedo: true, redoLabel: 'AI: Rename the site', entries } } });",
  '  },',
  // Main takes the message sent: it files the message and opens its turn, then says the request is preparing, back to
  // back (src/agent/orchestrator.ts), each its own message and so its own commit, all before the panel next draws.
  '  started: (text) => {',
  "    flushSync(() => applyAiEvent({ runId: 'run_next', conversationId: 'c_f', kind: 'message', message: { id: 'm_sent', role: 'user', text, time, context: ctx(window.state, 'edit') } }));",
  "    flushSync(() => applyAiEvent({ runId: 'run_next', conversationId: 'c_f', kind: 'message', message: { id: 'm_next', role: 'assistant', text: '', time, runId: 'run_next', activities: [] } }));",
  "    flushSync(() => applyAiEvent({ runId: 'run_next', conversationId: 'c_f', kind: 'status', status: 'preparing', mode: 'edit' }));",
  '  },',
  // The reply so far, whole.
  "  stream: (text) => flushSync(() => applyAiEvent({ runId: 'run_next', conversationId: 'c_f', kind: 'text', text })),",
  // Stop and undo, as main answers it: the request is stopping, then ends cancelled and sends its turn saying so.
  '  stopped: () => {',
  "    flushSync(() => applyAiEvent({ runId: 'run_next', conversationId: 'c_f', kind: 'status', status: 'stopping', mode: 'edit' }));",
  "    flushSync(() => applyAiEvent({ runId: 'run_next', conversationId: 'c_f', kind: 'status', status: 'cancelled', mode: 'edit' }));",
  "    flushSync(() => applyAiEvent({ runId: 'run_next', conversationId: 'c_f', kind: 'message', message: { id: 'm_next', role: 'assistant', text: 'You stopped this request.', time, runId: 'run_next', activities: [], result: { status: 'cancelled', summary: 'You stopped this request.', changes: [], validation: [], checks: [], canUndo: false } } }));",
  '  },',
  // In one commit, an earlier turn above the view gets shorter while the latest gets longer.
  '  reshape: () => flushSync(() => {',
  '    const c = useStore.getState().conversation;',
  '    const more = (m, text) => ({ ...m, text, result: { ...m.result, summary: text } });',
  "    useStore.setState({ conversation: { ...c, messages: c.messages.map((m) => (m.id === 'm_a1' ? more(m, 'Renamed the site.') : m.id === 'm_a3' ? more(m, m.text + '\\n\\n' + long(8)) : m)) } });",
  '  }),',
  // The latest turn gets longer, and nothing else changes.
  '  grow: () => flushSync(() => {',
  '    const c = useStore.getState().conversation;',
  "    useStore.setState({ conversation: { ...c, messages: c.messages.map((m) => (m.id === 'm_a3' ? { ...m, text: m.text + '\\n\\n' + long(8), result: { ...m.result, summary: m.result.summary + '\\n\\n' + long(8) } } : m)) } });",
  '  }),',
  // A collaborator's request lands in the conversation (#769).
  "  guest: () => flushSync(() => applyAiEvent({ runId: 'run_guest', conversationId: 'c_f', kind: 'message', message: { id: 'm_guest', role: 'user', text: 'Make the footer darker', time, context: ctx(window.state, 'edit'), guest: { name: 'Sam', id: 'grant-1' } } })),",
  '  calls: (path) => window.calls.filter((c) => c[0] === path).map((c) => c[1]),',
  '};'
].join('\n');

/** The preload bridge: every call answers a promise of nothing, but for what Chat asks the local server and main. */
const BRIDGE = `
  window.calls = [];
  const answers = { 'ai.localContext': { server: 'http://127.0.0.1:9/v1', reportedWindow: null }, 'ai.localModels': { ok: true, models: ['test-model'] }, 'ai.providers': ${PROVIDERS}, 'ai.send': { ok: true, runId: 'run_next' }, 'ai.undoTurn': { ok: true } };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (window.calls.push([path, args]), path === 'on' ? () => {} : path === 'pathForFile' ? '' : Promise.resolve(answers[path]))
  });
  window.builder = any('');
  window.answers = answers;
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
        name: 'chat-follow',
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

/** Where the log stands: how far it is from its end, where it is scrolled to, and whether Jump to latest shows. */
type Standing = { below: number; top: number; jump: boolean };
/** Where an element sits against the log's visible box: its top and bottom, and the log's top and bottom. */
type Seen = { top: number; bottom: number; logTop: number; logBottom: number };

describe.skipIf(!browserInstalled)('the AI log follows its end and shows what was opened (#4188)', { timeout: 30_000 }, () => {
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

  const open = async (kind: 'edits' | 'answer', motion: 'reduce' | 'no-preference' = 'reduce') => {
    context = await browser.newContext({ viewport: { width: 1000, height: 800 }, reducedMotion: motion });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${css}
              body { margin: 0; font: 13px/1.5 sans-serif; }
              .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
              /* The AI column: a dock 360px wide and short enough that a turn or two fills its log. */
              #root { width: 360px; height: 560px; display: flex; flex-direction: column; }
              textarea { min-height: 38px; max-height: 240px; box-sizing: border-box; font: inherit; }
            </style><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    const state = createStarterState('blank', 'Follow', false) as unknown;
    await page.evaluate(
      ([s, k]) => {
        (globalThis as unknown as { state: unknown }).state = s;
        (globalThis as unknown as { mount(s: unknown, k: string): void }).mount(s, k as string);
      },
      [state, kind] as const
    );
    await page.locator('[data-message-id="m_a3"]').waitFor();
    await frames();
  };

  beforeEach(() => {
    errors = [];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  /** Two frames: what a change set going is laid out, observed and scrolled for, and its scroll events are handled. */
  const frames = () => page.evaluate<void>('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))');
  const standing = () =>
    page.evaluate<Standing>(`(() => {
      const log = document.querySelector('.chat-log');
      return { below: log.scrollHeight - log.scrollTop - log.clientHeight, top: log.scrollTop, jump: !!document.querySelector('.chat-jump') };
    })()`);
  const atEnd = async () => {
    const s = await standing();
    return s.below < 2 && !s.jump;
  };
  const seen = (selector: string) =>
    page.evaluate<Seen>(`(() => {
      const log = document.querySelector('.chat-log').getBoundingClientRect();
      const el = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { top: el.top, bottom: el.bottom, logTop: log.top, logBottom: log.bottom };
    })()`);
  /** Wholly inside the log's visible box, to the pixel. */
  const inView = (s: Seen) => s.top >= s.logTop - 1 && s.bottom <= s.logBottom + 1;
  /** Clicks a toggle the reader can see, where it is, so nothing scrolls it into view first. */
  const press = async (selector: string) => {
    const s = await seen(selector);
    expect(inView(s)).toBe(true);
    const r = (await page.locator(selector).boundingBox())!;
    await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2);
  };
  /** The reader scrolls the log back, by the wheel, to put `selector`'s top `offset` px under the log's top (or to its
   * top). The wheel event says it is the reader's hand; the position is then set exactly. */
  const scrollBack = (selector: string | null, offset = 0) =>
    page.evaluate(`(() => {
      const log = document.querySelector('.chat-log');
      log.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }));
      const el = ${JSON.stringify(selector)} && document.querySelector(${JSON.stringify(selector)});
      log.scrollTop = el ? log.scrollTop + el.getBoundingClientRect().top - log.getBoundingClientRect().top - ${offset} : 0;
    })()`);
  const box = () => page.getByRole('textbox', { name: 'Message', exact: true });

  it('opens at the end of the conversation', async () => {
    await open('edits');
    expect(await atEnd()).toBe(true);
  });

  for (const how of ['Enter', 'Send'] as const)
    it(`shows a message sent by ${how} straight after Undo all, with the run strip and a queued follow-up under it`, async () => {
      await open('edits');
      const last = page.locator('[data-message-id="m_a3"]');
      await last.getByRole('button', { name: /Undo all/ }).click();
      await expect.poll(() => page.evaluate<number>("so.calls('ai.undoTurn').length")).toBe(1);
      await page.evaluate('so.undone()');
      await last.getByRole('button', { name: 'Before the undo' }).waitFor();
      await frames();
      await box().fill('Check layout spacing');
      if (how === 'Enter') await box().press('Enter');
      else await page.getByRole('button', { name: 'Send', exact: true }).click();
      await expect.poll(() => page.evaluate<number>("so.calls('ai.send').length")).toBe(1);
      // Main files what was sent.
      const [text] = (await page.evaluate<unknown[][]>("so.calls('ai.send')"))[0] as [string];
      expect(text).toBe('Check layout spacing');
      await page.evaluate(`so.started(${JSON.stringify(text)})`);
      await page.locator('[data-message-id="m_sent"]').waitFor();
      await frames();
      expect(inView(await seen('[data-message-id="m_sent"]'))).toBe(true);
      expect(await atEnd()).toBe(true);
      // A follow-up queued while it runs (⌘ or Ctrl with Enter, #4540): the Queued card takes height from the log, which
      // stays at its end.
      await box().fill('Also check footer links');
      await box().press('ControlOrMeta+Enter');
      await page.locator('.queued-message').waitFor();
      await frames();
      expect(inView(await seen('[data-message-id="m_sent"]'))).toBe(true);
      expect(await atEnd()).toBe(true);
      // Stop and undo: the run strip goes and the turn says it was stopped, and the log is still at its end.
      await page.getByRole('button', { name: 'Stop and undo' }).click();
      await expect.poll(() => page.evaluate<number>("so.calls('ai.stop').length")).toBe(1);
      await page.evaluate('so.stopped()');
      await page.locator('.queued-message.held').waitFor();
      await frames();
      expect(await atEnd()).toBe(true);
    });

  it('shows a message sent while the reader is scrolled back, and takes the way back away', async () => {
    await open('edits');
    await scrollBack(null);
    await frames();
    expect((await standing()).jump).toBe(true);
    await box().fill('Check layout spacing');
    await box().press('Enter');
    await expect.poll(() => page.evaluate<number>("so.calls('ai.send').length")).toBe(1);
    await page.evaluate("so.started('Check layout spacing')");
    await page.locator('[data-message-id="m_sent"]').waitFor();
    await frames();
    expect(inView(await seen('[data-message-id="m_sent"]'))).toBe(true);
    expect(await atEnd()).toBe(true);
  });

  it('leaves a reader scrolled back where they are when main refuses their message', async () => {
    await open('edits');
    await page.evaluate("window.answers['ai.send'] = { ok: false, message: 'The model is busy.' }");
    await scrollBack(null);
    await frames();
    const { top } = await standing();
    await box().fill('Check layout spacing');
    await box().press('Enter');
    await expect.poll(() => page.evaluate<number>("so.calls('ai.send').length")).toBe(1);
    await frames();
    // The latest card changes size afterwards (History undoes it), and a collaborator's request arrives: the log stays
    // where the reader put it.
    await page.evaluate('so.undone()');
    await page.locator('[data-message-id="m_a3"]').getByRole('button', { name: 'Before the undo' }).waitFor();
    await page.evaluate('so.guest()');
    await page.locator('[data-message-id="m_guest"]').waitFor();
    await frames();
    expect(await standing()).toEqual({ below: expect.any(Number), top, jump: true });
  });

  it('stays at the end when an earlier turn shrinks as the latest grows', async () => {
    await open('edits');
    await page.evaluate('so.reshape()');
    await frames();
    expect(await atEnd()).toBe(true);
  });

  it('shows the details opened at the foot of a reply that fills the log, keeping the toggle in view', async () => {
    await open('answer');
    expect(await atEnd()).toBe(true);
    await press('[data-message-id="m_a3"] .reply-toggle');
    expect(await page.locator('[data-message-id="m_a3"] .reply-toggle').getAttribute('aria-expanded')).toBe('true');
    await page.locator('[data-message-id="m_a3"] .reply-details').waitFor();
    await frames();
    expect(inView(await seen('[data-message-id="m_a3"] .reply-details'))).toBe(true);
    expect(inView(await seen('[data-message-id="m_a3"] .reply-toggle'))).toBe(true);
  });

  it('leaves a reader scrolled back where they are when they open details in view', async () => {
    await open('answer');
    // Back to the turn before the last, whose details open in view.
    await scrollBack('[data-message-id="m_a2"] .reply-toggle', 120);
    await frames();
    const before = await standing();
    expect(before.jump).toBe(true);
    await press('[data-message-id="m_a2"] .reply-toggle');
    await page.locator('[data-message-id="m_a2"] .reply-details').waitFor();
    await frames();
    expect(inView(await seen('[data-message-id="m_a2"] .reply-details'))).toBe(true);
    expect(await standing()).toEqual({ ...before, below: expect.any(Number) });
  });

  it('shows the steps opened at the foot of the latest card, staying at the end when all of it fits', async () => {
    await open('edits');
    await press('[data-message-id="m_a3"] .result-body .reply-toggle');
    await page.locator('[data-message-id="m_a3"] .reply-details').waitFor();
    await frames();
    expect(inView(await seen('[data-message-id="m_a3"] .reply-details'))).toBe(true);
    expect(inView(await seen('[data-message-id="m_a3"] .result-body .reply-toggle'))).toBe(true);
    expect(await atEnd()).toBe(true);
  });

  it('shows as much of the report as fits once Before the undo is opened at the end of the log', async () => {
    await open('edits');
    const last = page.locator('[data-message-id="m_a3"]');
    await last.getByRole('button', { name: /Undo all/ }).click();
    await page.evaluate('so.undone()');
    await last.getByRole('button', { name: 'Before the undo' }).waitFor();
    await frames();
    expect(await atEnd()).toBe(true);
    await press('[data-message-id="m_a3"] .report-toggle');
    await last.locator('.result-summary').waitFor();
    await frames();
    // The toggle stays in view; under it, the report shows whole or as far down the log as it reaches.
    const toggle = await seen('[data-message-id="m_a3"] .report-toggle');
    const report = await seen('[data-message-id="m_a3"] .result-summary');
    expect(inView(toggle)).toBe(true);
    expect(inView(report) || toggle.top - toggle.logTop < 16).toBe(true);
  });

  it('keeps a reader who scrolls up while a reply streams where they are', async () => {
    await open('edits');
    await page.evaluate("so.started('Check layout spacing')");
    await page.evaluate("so.stream('Checking the spacing.')");
    await frames();
    expect(await atEnd()).toBe(true);
    const log = (await page.locator('.chat-log').boundingBox())!;
    await page.mouse.move(log.x + log.width / 2, log.y + log.height / 2);
    // The wheel's scroll, played out to its end.
    const settled = page.evaluate<void>(
      "new Promise((done) => document.querySelector('.chat-log').addEventListener('scrollend', () => done(), { once: true }))"
    );
    await page.mouse.wheel(0, -200);
    await settled;
    const { top, below } = await standing();
    expect(below).toBeGreaterThan(100);
    // More of the reply, and a turn growing under the reader: they stay where they are, with the way back offered.
    await page.evaluate(`so.stream(${JSON.stringify('Checking the spacing.\n\n' + 'A paragraph on the spacing it found. '.repeat(30))})`);
    await frames();
    expect(await standing()).toEqual({ below: expect.any(Number), top, jump: true });
  });

  for (const how of ['wheel', 'PageUp'] as const)
    it(`keeps a reader who scrolls up by ${how} as output lands, before their scroll is handled`, async () => {
      await open('edits');
      await page.evaluate("so.started('Check layout spacing')");
      await frames();
      expect(await atEnd()).toBe(true);
      // In one task: the reader's input, the scroll it makes, and a piece of the reply committing before that scroll's
      // event is handled.
      const top = await page.evaluate<number>(`(() => {
        const log = document.querySelector('.chat-log');
        log.dispatchEvent(${how === 'wheel' ? "new WheelEvent('wheel', { deltaY: -150, bubbles: true, cancelable: true })" : "new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true, cancelable: true })"});
        log.scrollTop -= 150;
        const top = log.scrollTop;
        so.stream(${JSON.stringify('A paragraph on the spacing it found. '.repeat(20))});
        return top;
      })()`);
      await frames();
      expect(await standing()).toEqual({ below: expect.any(Number), top, jump: true });
    });

  it('lets a reader scroll away from details they opened as output lands, before their scroll is handled', async () => {
    await open('edits');
    await press('[data-message-id="m_a3"] .result-body .reply-toggle');
    await page.locator('[data-message-id="m_a3"] .reply-details').waitFor();
    await frames();
    expect(await atEnd()).toBe(true);
    const top = await page.evaluate<number>(`(() => {
      const log = document.querySelector('.chat-log');
      log.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true, cancelable: true }));
      log.scrollTop -= 400;
      const top = log.scrollTop;
      so.grow();
      return top;
    })()`);
    await frames();
    expect(await standing()).toEqual({ below: expect.any(Number), top, jump: true });
  });

  it('follows the end again once the log is brought back near it with no input to say how (assistive technology)', async () => {
    await open('edits');
    await scrollBack(null);
    await frames();
    expect((await standing()).jump).toBe(true);
    // Moved down to 30px short of the end, past the reader window, with no wheel, key or pointer.
    await page.waitForTimeout(600);
    await page.evaluate(
      "(() => { const log = document.querySelector('.chat-log'); log.scrollTop = log.scrollHeight - log.clientHeight - 30; })()"
    );
    await frames();
    expect(await atEnd()).toBe(true);
    await page.evaluate('so.reshape()');
    await frames();
    expect(await atEnd()).toBe(true);
  });

  it('jumps to latest smoothly, with the button gone all the way down, and lands at the end it finds', async () => {
    await open('edits', 'no-preference');
    await scrollBack(null);
    await page.locator('.chat-jump').waitFor();
    // Watched from before the click: the positions the log passes through, and whether the button ever comes back.
    await page.evaluate(`(() => {
      const log = document.querySelector('.chat-log');
      window.watch = { tops: [], back: false };
      log.addEventListener('scroll', () => window.watch.tops.push(log.scrollTop));
      new MutationObserver(() => { if (document.querySelector('.chat-jump') && window.watch.clicked) window.watch.back = true; })
        .observe(document.querySelector('.chat-body'), { childList: true, subtree: true });
      window.watch.landed = new Promise((done) => log.addEventListener('scrollend', () => done(), { once: true }));
    })()`);
    await page.evaluate('window.watch.clicked = true');
    await page.locator('.chat-jump').click();
    // The latest turn grows while the jump is on its way: it lands at the end as it is by then.
    await page.evaluate('so.reshape()');
    await page.evaluate('window.watch.landed');
    const watch = await page.evaluate<{ tops: number[]; back: boolean }>('window.watch');
    expect(watch.back).toBe(false);
    // Smooth: it passed through the turns above rather than arriving in one step.
    expect(watch.tops.length).toBeGreaterThan(2);
    await frames();
    expect(await atEnd()).toBe(true);
  });
});

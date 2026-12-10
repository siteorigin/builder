/**
 * Find in an AI conversation, and Copy chat as Markdown (#4541). Cmd/Ctrl+F with focus in the AI panel opens a find bar
 * over the transcript that counts the matches ("2 of 5"), steps between them with Enter and Shift+Enter, and closes
 * with Escape. Its matches are painted as CSS highlights, so a reply still arriving renders as it would; a turn whose
 * steps or undone report hold a match opens for it; and the match Find is on is brought into view. The real Chat panel,
 * store and stylesheet run in a real browser.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://chat-find.test';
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
  "const ctx = (state) => ({ pageId: state.site.homePageId, pageTitle: 'About', selection: null, selectionLabel: null, viewport: 1280, mode: 'edit' });",
  "const long = (n) => Array.from({ length: n }, (_, i) => 'Line ' + (i + 1) + ' of what the turn found and did.').join('\\n\\n');",
  // Four site renames, each a finished turn with one step; the second's step alone reads billing settings, and the
  // first's reply says "**reset** billing" with its words split by bold.
  'window.mount = (state) => {',
  'const messages = [];',
  'const entries = [];',
  'for (let i = 0; i < 4; i++) {',
  "  const runId = 'run_' + i;",
  "  messages.push({ id: 'm_u' + i, role: 'user', text: 'Rename the site ' + i, time, context: ctx(state), ...(i === 0 ? { images: [{ assetId: 'as_1', name: 'logo.png' }] } : {}) });",
  "  const summary = 'Renamed the site to Studio ' + i + '.' + (i === 0 ? ' Also **reset** billing address.' : '') + '\\n\\n' + long(6);",
  "  const label = i === 1 ? 'Read billing settings' : 'Renamed the site';",
  "  messages.push({ id: 'm_a' + i, role: 'assistant', text: summary, time, runId, model, activities: [{ id: 'a' + i, label, status: 'done', tool: 'set_site' }], result: { status: 'completed', summary, changes: [{ label: 'Renamed the site' }], validation: [], checks: [], canUndo: true } });",
  "  entries.push({ id: 'h_' + i, label: 'AI: Rename the site', source: 'ai', time, revision: i + 2, applied: true, runId });",
  '}',
  "const settings = { ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} }, sendOnEnter: true }, developerMode: false };",
  'flushSync(() => useStore.setState({',
  "  screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, revision: 6, history: { canUndo: true, canRedo: false, undoLabel: 'AI: Rename the site', entries } }, pageId: state.site.homePageId,",
  `  settings, providers: ${PROVIDERS}, conversation: { id: 'c_f', title: 'Renames', createdAt: time, messages },`,
  "  runStatus: null, activeRunId: null, runMode: null, runConversationId: null, chatMode: 'edit', aiOpen: true",
  '}));',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Chat)));",
  '};',
  'window.so = {',
  // History holds the second turn as undone, so its card folds what it reported under Before the undo.
  '  undone: () => {',
  '    const snap = useStore.getState().snapshot;',
  "    const entries = snap.history.entries.map((e) => (e.runId === 'run_1' ? { ...e, applied: false } : e));",
  "    useStore.setState({ snapshot: { ...snap, revision: snap.revision + 1, history: { ...snap.history, canRedo: true, redoLabel: 'AI: Rename the site', entries } } });",
  '  },',
  '  started: () => {',
  "    flushSync(() => applyAiEvent({ runId: 'run_next', conversationId: 'c_f', kind: 'message', message: { id: 'm_sent', role: 'user', text: 'Check it', time, context: ctx(window.state) } }));",
  "    flushSync(() => applyAiEvent({ runId: 'run_next', conversationId: 'c_f', kind: 'message', message: { id: 'm_next', role: 'assistant', text: '', time, runId: 'run_next', activities: [] } }));",
  "    flushSync(() => applyAiEvent({ runId: 'run_next', conversationId: 'c_f', kind: 'status', status: 'running', mode: 'edit' }));",
  '  },',
  "  stream: (text) => flushSync(() => applyAiEvent({ runId: 'run_next', conversationId: 'c_f', kind: 'text', text })),",
  '};'
].join('\n');

const BRIDGE = `
  window.calls = [];
  const answers = { 'ai.localContext': { server: 'http://127.0.0.1:9/v1', reportedWindow: null }, 'ai.localModels': { ok: true, models: ['test-model'] }, 'ai.providers': ${PROVIDERS}, 'ai.conversations': { list: [], organization: { sections: [], inbox: [], pinned: [], archived: [] }, revision: 0 } };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (window.calls.push([path, args]), path === 'on' ? () => {} : path === 'pathForFile' ? '' : window.rejectNext === path ? Promise.reject(new Error('Could not read the conversations folder.')) : window.holdNext === path ? new Promise(() => {}) : Promise.resolve(answers[path]))
  });
  window.builder = any('');
  window.answers = answers;
  window.copied = [];
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: (t) => (window.copied.push(t), Promise.resolve()) } });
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
        name: 'chat-find',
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

/** What the highlights hold: how many matches are painted, the active one's text, and whether it is in the log's view. */
type Painted = { all: number; active: string; inView: boolean };

describe.skipIf(!browserInstalled)('Find in an AI conversation and Copy chat as Markdown (#4541)', { timeout: 30_000 }, () => {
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
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const open = async () => {
    context = await browser.newContext({ viewport: { width: 1000, height: 800 }, reducedMotion: 'reduce' });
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
              #root { width: 360px; height: 560px; display: flex; flex-direction: column; }
              textarea { min-height: 38px; max-height: 240px; box-sizing: border-box; font: inherit; }
            </style><body><div id="editor-ai"><button id="ai-head">AI</button><div id="root"></div></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    const state = createStarterState('blank', 'Find', false) as unknown;
    await page.evaluate((s) => {
      (globalThis as unknown as { state: unknown }).state = s;
      (globalThis as unknown as { mount(s: unknown): void }).mount(s);
    }, state);
    await page.locator('[data-message-id="m_a3"]').waitFor();
    await frames();
  };

  const frames = () => page.evaluate<void>('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))');
  const box = () => page.getByRole('textbox', { name: 'Message', exact: true });
  const field = () => page.getByRole('textbox', { name: 'Find in this conversation' });
  const count = () => page.locator('.chat-find-count').textContent();
  const painted = () =>
    page.evaluate<Painted>(`(() => {
      const all = CSS.highlights.get('chat-find');
      const on = CSS.highlights.get('chat-find-active');
      const range = on && [...on][0];
      const log = document.querySelector('.chat-log').getBoundingClientRect();
      const r = range && range.getBoundingClientRect();
      return {
        all: (all ? all.size : 0) + (on ? on.size : 0),
        active: range ? range.toString() : '',
        inView: !!r && r.top >= log.top - 1 && r.bottom <= log.bottom + 1
      };
    })()`);
  const find = async (q: string) => {
    await box().focus();
    await page.keyboard.press('Meta+f');
    await expect
      .poll(() => page.evaluate<string | null>("document.activeElement?.getAttribute('aria-label') ?? null"))
      .toBe('Find in this conversation');
    await field().fill(q);
    await frames();
  };

  it('opens with Cmd+F from the composer, counts the matches, steps between them, and closes with Escape', async () => {
    await open();
    await find('studio');
    expect(await count()).toBe('1 of 4');
    expect(await painted()).toEqual({ all: 4, active: 'Studio', inView: true });
    // The first match is in the first turn, far above the end: it was brought into view.
    await field().press('Enter');
    expect(await count()).toBe('2 of 4');
    expect((await painted()).inView).toBe(true);
    await field().press('Shift+Enter');
    await field().press('Shift+Enter');
    expect(await count()).toBe('4 of 4');
    await page.getByRole('button', { name: 'Next match' }).click();
    expect(await count()).toBe('1 of 4');
    await field().press('Escape');
    await expect.poll(() => page.locator('.chat-find').count()).toBe(0);
    await expect.poll(() => page.evaluate<string | null>("document.activeElement?.getAttribute('aria-label') ?? null")).toBe('Message');
    expect(await painted()).toEqual({ all: 0, active: '', inView: false });
  });

  it('goes back with the Previous button, and closes on Escape from one of its buttons', async () => {
    await open();
    await find('studio');
    await page.getByRole('button', { name: 'Previous match' }).click();
    expect(await count()).toBe('4 of 4');
    expect((await painted()).inView).toBe(true);
    await page.getByRole('button', { name: 'Previous match' }).click();
    expect(await count()).toBe('3 of 4');
    await page.getByRole('button', { name: 'Previous match' }).press('Escape');
    await expect.poll(() => page.locator('.chat-find').count()).toBe(0);
  });

  it('opens from anywhere in the AI column, its heading included', async () => {
    await open();
    await page.locator('#ai-head').focus();
    await page.keyboard.press('Meta+f');
    await expect.poll(() => page.locator('.chat-find').count()).toBe(1);
  });

  it('says when nothing matches, and leaves Shift+Cmd+F to the site’s Find and replace', async () => {
    await open();
    await box().focus();
    await page.keyboard.press('Meta+Shift+f');
    await frames();
    expect(await page.locator('.chat-find').count()).toBe(0);
    await find('nowhere in this thread');
    expect(await count()).toBe('No matches');
    expect(await page.getByRole('button', { name: 'Next match' }).isDisabled()).toBe(true);
  });

  it('finds words split by formatting', async () => {
    await open();
    await find('reset billing');
    expect(await count()).toBe('1 of 1');
    expect((await painted()).active).toBe('reset billing');
    expect(
      await page.evaluate<boolean>(
        "(() => { const r = [...CSS.highlights.get('chat-find-active')][0]; return r.startContainer.parentElement.tagName === 'STRONG' && r.endContainer.parentElement.tagName !== 'STRONG'; })()"
      )
    ).toBe(true);
  });

  it('opens the steps of a turn that hold a match, and folds them again once Find closes', async () => {
    await open();
    const toggle = page.locator('[data-message-id="m_a1"] .reply-toggle');
    expect(await toggle.getAttribute('aria-expanded')).toBe('false');
    await find('billing settings');
    await expect.poll(count).toBe('1 of 1');
    expect(await toggle.getAttribute('aria-expanded')).toBe('true');
    // Only the turn holding the match opens.
    expect(await page.locator('[data-message-id="m_a0"] .reply-toggle').getAttribute('aria-expanded')).toBe('false');
    expect(await painted()).toEqual({ all: 1, active: 'billing settings', inView: true });
    await field().press('Escape');
    await frames();
    expect(await toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens an undone turn’s report when it holds a match', async () => {
    await open();
    await page.evaluate('so.undone()');
    const report = page.locator('[data-message-id="m_a1"]').getByRole('button', { name: 'Before the undo' });
    await report.waitFor();
    expect(await report.getAttribute('aria-expanded')).toBe('false');
    await find('studio 1');
    await expect.poll(count).toBe('1 of 1');
    expect(await report.getAttribute('aria-expanded')).toBe('true');
    expect((await painted()).active).toBe('Studio 1');
  });

  it('keeps counting a reply as it arrives without touching its words, and stays on its match', async () => {
    await open();
    await page.evaluate('so.started()');
    await page.evaluate("so.stream('First the header.')");
    await page.locator('[data-message-id="m_next"]').waitFor();
    await find('header');
    await expect.poll(count).toBe('1 of 1');
    // The words arrive in pieces, as a stream does: the reply's own markup is what the stream made, with no marks in it.
    await page.evaluate("so.stream('First the header. Then the **header** links.')");
    await expect.poll(count).toBe('1 of 2');
    expect(await page.locator('[data-message-id="m_next"] mark').count()).toBe(0);
    await field().press('Enter');
    expect(await count()).toBe('2 of 2');
    await page.evaluate("so.stream('First the header. Then the **header** links, and a header image.')");
    await expect.poll(count).toBe('2 of 3');
    // A match arriving ahead of it in the same reply: Find stays on the same words, now the third match.
    await page.evaluate("so.stream('A header first. First the header. Then the **header** links, and a header image.')");
    await expect.poll(count).toBe('3 of 4');
    expect(
      await page.evaluate<string>("(() => [...CSS.highlights.get('chat-find-active')][0].startContainer.parentElement.tagName)()")
    ).toBe('STRONG');
  });

  /** The conversation switcher's More actions (#5430), which holds Copy chat as Markdown. */
  const moreActions = async () => {
    await page.getByRole('button', { name: /Conversations and branches/ }).click();
    await page.getByRole('button', { name: 'More actions' }).click();
  };

  it('copies the conversation as Markdown from the conversation switcher’s More actions', async () => {
    await open();
    await moreActions();
    await page.getByRole('menuitem', { name: 'Copy chat as Markdown' }).click();
    // The switcher is put away, and the keyboard is back on its title.
    await page.getByRole('dialog', { name: 'Conversations and branches' }).waitFor({ state: 'detached' });
    await expect.poll(() => page.evaluate('document.activeElement?.hasAttribute("data-conversation-switcher")')).toBe(true);
    await expect.poll(() => page.evaluate<number>('window.copied.length')).toBe(1);
    const md = await page.evaluate<string>('window.copied[0]');
    expect(
      md.startsWith('# Renames\n\n## You\n\nRename the site 0\n\nAttached:\n- logo.png\n\n## Assistant\n\nRenamed the site to Studio 0.')
    ).toBe(true);
    expect(md.match(/^## (You|Assistant)$/gm)).toHaveLength(8);
    // The steps are not part of the dialogue.
    expect(md).not.toContain('Read billing settings');
  });

  it('opens the next conversation listed with Ctrl+Tab in the AI column, pinned first and archived passed over (#4546)', async () => {
    await open();
    await page.evaluate(`(() => {
      const at = (id, mins) => ({ id, title: id, createdAt: '2026-12-07T00:00:00.000Z', updatedAt: new Date(Date.UTC(2026, 11, 7, 12) - mins * 60000).toISOString(), prompts: [id], replies: [], changes: [] });
      window.answers['ai.conversations'] = {
        list: [at('c_f', 0), at('c_g', 1), at('c_h', 2), at('c_p', 3)],
        organization: { sections: [], inbox: [], pinned: ['c_p'], archived: ['c_g'] },
        revision: 0
      };
      window.answers['ai.openConversation'] = { id: 'c_h', title: 'Later', createdAt: '2026-12-07T00:00:00.000Z', messages: [] };
    })()`);
    // Listed: c_p (pinned), c_f (on screen), then c_h; c_g is archived.
    await page.locator('#ai-head').focus();
    await page.keyboard.press('Control+Tab');
    const opened = () => page.evaluate<string[]>("window.calls.filter(([p]) => p === 'ai.openConversation').map(([, a]) => a[0])");
    await expect.poll(opened).toEqual(['c_h']);
    // Each press steps on from the one before: past the end it wraps to the pinned one at the top.
    await page.keyboard.press('Control+Tab');
    await expect.poll(opened).toEqual(['c_h', 'c_p']);
    // From the conversation main has open, a switch to which may not show here yet (c_h shows): c_p, so on to c_f.
    await page.evaluate("window.answers['ai.conversations'] = { ...window.answers['ai.conversations'], active: { id: 'c_p' } }");
    await page.keyboard.press('Control+Tab');
    await expect.poll(opened).toEqual(['c_h', 'c_p', 'c_f']);
  });

  it('sends nothing while a conversation Ctrl+Tab opens is on its way (#4546)', async () => {
    await open();
    await page.evaluate(`(() => {
      const at = (id, mins) => ({ id, title: id, createdAt: '2026-12-07T00:00:00.000Z', updatedAt: new Date(Date.UTC(2026, 11, 7, 12) - mins * 60000).toISOString(), prompts: [id], replies: [], changes: [] });
      window.answers['ai.conversations'] = { list: [at('c_f', 0), at('c_h', 2)], organization: { sections: [], inbox: [], pinned: [], archived: [] }, revision: 0 };
      window.holdNext = 'ai.openConversation';
    })()`);
    const asked = (m: string) => page.evaluate<number>(`window.calls.filter(([p]) => p === '${m}').length`);
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Make it calmer');
    await page.keyboard.press('Control+Tab');
    await expect.poll(() => asked('ai.openConversation')).toBe(1);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    expect(await asked('ai.send')).toBe(0);
  });

  it('still offers the copy when the earlier conversations cannot be listed', async () => {
    await open();
    await page.evaluate("window.rejectNext = 'ai.conversations'");
    await moreActions();
    expect(await page.locator('.branch-switcher [role="alert"]').count()).toBe(1);
    await page.getByRole('menuitem', { name: 'Copy chat as Markdown' }).click();
    await expect.poll(() => page.evaluate<number>('window.copied.length')).toBe(1);
  });
});

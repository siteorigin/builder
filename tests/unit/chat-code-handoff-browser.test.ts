/**
 * Code selected in the code editor goes into the AI chat's message (#4545): Add to chat in the editor's strip, its
 * context menu and Cmd/Ctrl+J write a chip for the file and one for the lines at the message box's caret, after which
 * the box has focus with the message unsent and everything already written in it kept. Nothing selected, or more code
 * than a message carries, is refused whole with a toast. A sent message shows the chips, which preview the code.
 * The real Chat panel, code editor and store run in a real browser over a fake preload bridge that records what it is asked.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ChatContext } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { codeMention, fileMention, MAX_CODE_CHARS, mentionToken } from '@shared/chat-mentions';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://chat-code-handoff.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const PATH = 'src/lib/Hero.svelte';
const CODE = [
  '<script>',
  '  let { heading } = $props();',
  '</script>',
  '',
  '<h1 class="hero">{heading}</h1>',
  '<p>"@[About](page:pg_about)"</p>'
].join('\n');

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Chat } from ${src('renderer/src/panels/Chat')};`,
  `import { CodeEditor } from ${src('renderer/src/components/CodeEditor')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  "const time = '2026-12-08T00:00:00.000Z';",
  'window.mount = (state, draft, code, path, dialog) => {',
  "  const settings = { ai: { provider: 'openai', models: { openai: 'gpt-a', anthropic: '', local: '' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} }, sendOnEnter: true, setupAcknowledged: true }, developerMode: true };",
  "  const providers = [{ id: 'openai', label: 'OpenAI', configured: true, source: 'stored', storage: 'local-file', models: [{ id: 'gpt-a', label: 'GPT A' }] }];",
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, revision: 1, history: { canUndo: false, canRedo: false, entries: [] } }, pageId: state.site.homePageId,",
  "    settings, providers, conversation: { id: 'c_k', title: 'Code', createdAt: time, messages: [] }, chatDrafts: draft ? { c_k: draft } : {},",
  "    runStatus: null, activeRunId: null, chatMode: 'edit', aiOpen: true",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h('div', { style: { display: 'flex', gap: '16px' } },",
  "    h('div', { style: { width: '480px' } }, h(CodeEditor, { value: code, label: 'Hero source', language: 'javascript', checked: false, height: '300px', inDialog: false, chat: !path ? undefined : dialog ? { path, leave: (after) => { window.leaving = after; } } : { path } })),",
  "    h('div', { id: 'chat-column', style: { width: '420px' } }, h(Chat)))));",
  '};',
  "window.so = { draft: () => useStore.getState().chatDrafts.c_k ?? '', addMessage: (m) => useStore.setState({ conversation: { ...useStore.getState().conversation, messages: [m] } }), toasts: () => useStore.getState().toasts.map((t) => t.text), leave: (left) => window.leaving(left) };"
].join('\n');

/** The preload bridge: sends are recorded and accepted; anything else answers a promise of nothing. */
const BRIDGE = `
  window.bridge = { calls: [] };
  const b = window.bridge;
  const answers = { 'ai.send': () => ({ ok: true, runId: 'run_1' }) };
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
        name: 'chat-code-handoff',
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
/** The file and code chips a selection of lines `a`–`b` of CODE is written in as. */
const chips = (a: number, b: number, code: string) => `${mentionToken(fileMention(PATH))} ${mentionToken(codeMention(PATH, a, b, code))}`;
const lines = (a: number, b: number) =>
  CODE.split('\n')
    .slice(a - 1, b)
    .join('\n');

describe.skipIf(!browserInstalled)('Add to chat from the code editor (#4545)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Riverside Solar', false);

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  const mount = async (draft = '', code = CODE, dialog = false, path = PATH) => {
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
    await page.evaluate(([s, d, c, p, g]) => (globalThis as unknown as { mount(...a: unknown[]): void }).mount(s, d, c, p, g), [
      state,
      draft,
      code,
      path,
      dialog
    ] as unknown[]);
  };
  const calls = (path: string) =>
    page.evaluate(
      (p) => (globalThis as unknown as { bridge: { calls: Call[] } }).bridge.calls.filter((c) => c[0] === p).map((c) => c.slice(1)),
      path
    );
  const box = () => page.getByRole('textbox', { name: 'Message', exact: true });
  const code = () => page.getByRole('textbox', { name: 'Hero source' });
  const draft = () => page.evaluate<string>('so.draft()');
  const toasts = () => page.evaluate<string[]>('so.toasts()');
  const focused = () => page.evaluate<string | undefined>('document.activeElement?.getAttribute("aria-label") ?? undefined');
  /** Select lines `a` to `b` of the code from the keyboard: from the start of `a` to the end of `b`. */
  const selectLines = async (a: number, b: number) => {
    await code().click();
    await code().press('ControlOrMeta+Home');
    for (let i = 1; i < a; i++) await code().press('ArrowDown');
    for (let i = a; i < b; i++) await code().press('Shift+ArrowDown');
    await code().press('Shift+End');
  };
  /** Put the message box's caret `back` characters from its end, then leave it for the code editor. */
  const caretBack = async (back: number) => {
    await box().click();
    await box().press('End');
    for (let i = 0; i < back; i++) await box().press('ArrowLeft');
  };

  beforeEach(() => {
    errors = [];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('adds the selected lines from the strip at the message’s caret, keeping what is written, and focuses the message', async () => {
    await mount('Why is this heading too big?');
    // The caret left before "too big?", when the author went to the code.
    await caretBack('too big?'.length);
    await selectLines(2, 3);
    const add = page.getByRole('button', { name: 'Add to chat' });
    await add.click();
    const words = chips(2, 3, lines(2, 3));
    await expect.poll(draft).toBe(`Why is this heading ${words} too big?`);
    // The message is unsent, and the box has focus with the caret after the chips.
    expect(await calls('ai.send')).toEqual([]);
    await expect.poll(focused).toBe('Message');
    expect(await box().inputValue()).toBe('Why is this heading @Hero.svelte @Hero.svelte:2–3 too big?');
    // The caret is after the space that keeps the chips from the next word, as after an item chosen from the @ menu.
    await box().pressSequentially('here, ');
    await expect.poll(draft).toBe(`Why is this heading ${words} here, too big?`);
    // Sent, the request carries the code in its words and the file and lines beside them.
    await box().press('Enter');
    await expect.poll(async () => (await calls('ai.send')).length).toBe(1);
    const [[text, ctx]] = (await calls('ai.send')) as Array<[string, ChatContext]>;
    expect(text).toBe(`Why is this heading ${words} here, too big?`);
    expect(ctx.mentions).toEqual([
      { kind: 'file', path: PATH, label: 'Hero.svelte' },
      { kind: 'code', path: PATH, startLine: 2, endLine: 3, label: 'Hero.svelte:2–3' }
    ]);
  });

  it('adds from the editor’s context menu and from Cmd+J, and one Undo in the message takes the chips out', async () => {
    await mount();
    await selectLines(5, 5);
    // On the selected line's first letters, so the press keeps the selection.
    await page
      .locator('.cm-line')
      .nth(4)
      .click({ button: 'right', position: { x: 8, y: 6 } });
    const item = page.getByRole('menuitem', { name: /^Add to chat/ });
    await item.click();
    const first = chips(5, 5, lines(5, 5));
    await expect.poll(draft).toBe(`${first} `);
    await expect.poll(focused).toBe('Message');
    // Cmd+J in the editor adds the next selection after the first.
    await selectLines(1, 1);
    await code().press('ControlOrMeta+j');
    const second = chips(1, 1, lines(1, 1));
    await expect.poll(draft).toBe(`${first} ${second} `);
    await expect.poll(focused).toBe('Message');
    await page.evaluate("document.execCommand('undo')");
    await expect.poll(draft).toBe(`${first} `);
  });

  it('refuses nothing selected, and code past what a message carries, with a toast and the message as it was', async () => {
    await mount('Keep these words', `${'x'.repeat(MAX_CODE_CHARS)}\ny`);
    await code().click();
    await code().press('ControlOrMeta+Home');
    await code().press('ControlOrMeta+j');
    await expect.poll(toasts).toEqual([expect.stringContaining('Select some code first')]);
    await code().press('ControlOrMeta+a');
    await code().press('ControlOrMeta+j');
    await expect
      .poll(toasts)
      .toEqual([expect.stringContaining('Select some code first'), expect.stringContaining('too long to add to the chat')]);
    expect(await draft()).toBe('Keep these words');
    // The first line alone fits.
    await code().press('ControlOrMeta+Home');
    await code().press('Shift+End');
    await code().press('ControlOrMeta+j');
    await expect.poll(draft).toBe(`Keep these words ${chips(1, 1, 'x'.repeat(MAX_CODE_CHARS))} `);
  });

  it('from a dialog, writes the code in at once and focuses the message only once the dialog has closed', async () => {
    await mount('Explain', CODE, true);
    await selectLines(5, 5);
    await page.getByRole('button', { name: 'Add to chat' }).click();
    const words = chips(5, 5, lines(5, 5));
    await expect.poll(draft).toBe(`Explain ${words} `);
    // The dialog is still closing (or asking about unsaved changes): focus stays in the editor meanwhile.
    expect(await focused()).toBe('Hero source');
    // It closed: the message box takes focus with the caret after the code.
    await page.evaluate('so.leave(true)');
    await expect.poll(focused).toBe('Message');
    expect(
      await box().evaluate((b) => [
        (b as unknown as { selectionStart: number }).selectionStart,
        (b as unknown as { selectionEnd: number }).selectionEnd
      ])
    ).toEqual(['Explain @Hero.svelte @Hero.svelte:5 '.length, 'Explain @Hero.svelte @Hero.svelte:5 '.length]);
    // Kept open (Keep editing): the code stays in the message, and a toast says where it is.
    await selectLines(1, 1);
    await code().press('ControlOrMeta+j');
    await expect.poll(draft).toBe(`Explain ${words} ${chips(1, 1, lines(1, 1))} `);
    await page.evaluate('so.leave(false)');
    await expect.poll(toasts).toEqual([expect.stringContaining(`Line 1 of ${PATH} is in your AI message`)]);
    expect(await focused()).toBe('Hero source');
    // Closed while something still covers the message box: it waits, but a key pressed meanwhile means the author has
    // moved on, and the box takes nothing from them once it is free.
    await selectLines(3, 3);
    await code().press('ControlOrMeta+j');
    await expect.poll(draft).toContain(lines(3, 3));
    await box().evaluate((b) => b.closest('#chat-column')!.setAttribute('inert', ''));
    await page.evaluate('so.leave(true)');
    await code().press('ArrowRight');
    await box().evaluate((b) => b.closest('#chat-column')!.removeAttribute('inert'));
    await page.waitForTimeout(200);
    expect(await focused()).toBe('Hero source');
  });

  it('leaves Cmd+J to the app in an editor with no chat to add to', async () => {
    await mount('', CODE, false, '');
    await page.evaluate(() => {
      const w = window as unknown as { keys: string[] };
      w.keys = [];
      window.addEventListener('keydown', (e) => w.keys.push(`${e.key}${e.defaultPrevented ? ' prevented' : ''}`));
    });
    await selectLines(1, 1);
    expect(await page.getByRole('button', { name: 'Add to chat' }).count()).toBe(0);
    await code().press('ControlOrMeta+j');
    expect(await page.evaluate<string[]>('window.keys')).toContain('j');
    expect(await draft()).toBe('');
  });

  it('shows a sent message’s code chip by its file and lines, and previews the code it sent', async () => {
    await mount();
    await page.evaluate((m) => (globalThis as unknown as { so: { addMessage(m: unknown): void } }).so.addMessage(m), {
      id: 'm1',
      role: 'user',
      text: `What does ${chips(2, 3, lines(2, 3))} do?`,
      time: '2026-12-08T00:00:00.000Z',
      context: { pageId: state.site.homePageId, pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280 }
    });
    const chip = page.getByRole('button', { name: `Code: Lines 2–3 of ${PATH}` });
    await chip.waitFor();
    expect(await chip.innerText()).toBe('@Hero.svelte:2–3');
    expect(await page.locator('.msg-user').innerText()).not.toContain('](code:');
    await chip.hover();
    const preview = page.getByRole('dialog', { name: `Lines 2–3 of ${PATH}` });
    await preview.waitFor();
    expect(await preview.locator('pre').innerText()).toBe(lines(2, 3));
    // Pressed, it opens to read, its code taking the keys; Escape puts it away and gives focus back to the chip.
    await chip.click();
    await expect.poll(() => page.evaluate<string | undefined>('document.activeElement?.tagName')).toBe('PRE');
    await page.keyboard.press('Escape');
    expect(await preview.count()).toBe(0);
    await expect
      .poll(() => page.evaluate<string | undefined>('document.activeElement?.getAttribute("aria-label") ?? undefined'))
      .toBe(`Code: Lines 2–3 of ${PATH}`);
  });
});

/**
 * The Project tab's to-do list in a real browser (#1927): Enter adds a task and leaves the field ready for the next,
 * a tick moves a task to Completed and Clear completed takes those away, Alt+Up and Alt+Down move a task among its
 * group, a link to a place since removed says so, and a project opened read-only shows its tasks without a way to
 * change them. Each change goes to the project as the task operations, applied here by the engine as main would.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://project-tasks.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { applyOperations } from ${JSON.stringify(resolve('src/engine/apply'))};`,
  `import { ProjectTasks } from ${renderer('panels/ProjectTasks')};`,
  `import { useStore } from ${renderer('store')};`,
  'const state = window.__project;',
  'window.sent = [];',
  // Main's side of an edit: the batch applied to the project, which the editor is then sent as its new snapshot.
  'window.__apply = async (batch, opts) => {',
  '  window.sent.push({ operations: batch.operations, label: opts?.label });',
  '  const snap = useStore.getState().snapshot;',
  '  const next = applyOperations(snap.state, batch.operations).state;',
  '  useStore.setState({ snapshot: { ...snap, state: next, revision: snap.revision + 1 } });',
  '  return { ok: true, revision: snap.revision + 1, results: [] };',
  '};',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', pageId: state.site.homePageId, snapshot: { state, revision: 1, workspaceKey: 'w1', ...(window.__readOnly ? { readOnly: { reason: 'Another window has this project open.' } } : {}) }, selection: null }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', { className: 'panel-body' }, h(ProjectTasks))));",
  'window.store = useStore;'
].join('\n');

/** The preload bridge: an edit goes to `window.__apply`; every other call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'project.apply' ? window.__apply(...args) : any(''))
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
        name: 'project-tasks',
        enforce: 'pre',
        resolveId: (id, importer) => (id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null),
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The to-do list did not bundle');
  return chunk.code;
}

const A = 'task_aaaa1111';
const B = 'task_bbbb2222';
const C = 'task_cccc3333';

describe.skipIf(!browserInstalled)('the Project tab’s to-do list (#1927)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  async function open(state: ProjectState, opts: { readOnly?: boolean } = {}) {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const project = JSON.stringify(state).replace(/</g, '\\u003c');
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project};window.__readOnly = ${!!opts.readOnly};</script><script src="/app.js"></script>` })
    );
    await page.goto(`${SITE}/`);
    await page.locator('[data-tasks]').waitFor();
  }

  const fresh = () => createStarterState('business', 'Test Studio', false);
  const withTasks = (ops: EditOperation[]) => applyOperations(fresh(), ops).state;
  const sent = () => page.evaluate<Array<{ operations: Array<Record<string, unknown>>; label: string }>>('window.sent');
  const titles = (group: 'To do' | 'Completed') => page.evaluate<string[]>(`[...document.querySelectorAll('ul[aria-label="${group}"] .task-title')].map((e) => e.value)`);
  /** What has keyboard focus: its accessible name, and the task its row is. */
  const focused = () => page.evaluate<{ label: string | null; task: string | null }>(`({ label: document.activeElement?.getAttribute('aria-label') ?? null, task: document.activeElement?.closest('[data-task]')?.dataset.task ?? null })`);

  it('adds a task with Enter and stays in the field for the next, ignoring an empty one', async () => {
    await open(fresh());
    const field = page.getByLabel('New task', { exact: true });
    await field.fill('Replace the placeholder quotes');
    await field.press('Enter');
    await expect.poll(() => titles('To do')).toEqual(['Replace the placeholder quotes']);
    await field.fill('Wire the contact form');
    await field.press('Enter');
    await expect.poll(() => titles('To do')).toEqual(['Replace the placeholder quotes', 'Wire the contact form']);
    expect(await field.inputValue()).toBe('');
    expect((await focused()).label).toBe('New task');
    await field.press('Enter');
    const batches = await sent();
    expect(batches).toHaveLength(2);
    expect(batches.map((b) => b.label)).toEqual(['Add project task', 'Add project task']);
    expect(batches[0].operations).toEqual([{ type: 'task.add', taskId: expect.stringMatching(/^task_[a-z0-9]{8}$/), title: 'Replace the placeholder quotes' }]);
  });

  it('ticks a task off into Completed, clears the completed ones, and moves a task among its group with Alt+arrows', async () => {
    await open(withTasks([{ type: 'task.add', taskId: A, title: 'First' }, { type: 'task.add', taskId: B, title: 'Second' }, { type: 'task.add', taskId: C, title: 'Third' }]));
    await page.locator(`[data-task="${A}"] .task-title`).press('Alt+ArrowDown');
    await expect.poll(() => titles('To do')).toEqual(['Second', 'First', 'Third']);
    await expect.poll(focused).toEqual({ label: 'To do: First', task: A });
    await page.locator(`[data-task="${C}"] .task-check`).focus();
    await page.keyboard.press('Space');
    await expect.poll(() => titles('Completed')).toEqual(['Third']);
    expect(await titles('To do')).toEqual(['Second', 'First']);
    // The row moved to Completed, and its checkbox there kept the keyboard focus.
    await expect.poll(focused).toEqual({ label: 'Done: Third', task: C });
    // The last of its group moves no further down.
    await page.locator(`[data-task="${A}"] .task-title`).press('Alt+ArrowDown');
    await page.getByRole('button', { name: 'Clear completed' }).click();
    await expect.poll(() => page.locator('ul[aria-label="Completed"]').count()).toBe(0);
    const batches = await sent();
    expect(batches.map((b) => b.label)).toEqual(['Move project task', 'Complete project task', 'Clear completed project tasks']);
    expect(batches[0].operations).toEqual([{ type: 'task.move', taskId: A, anchorId: B, side: 'after' }]);
    expect(batches[1].operations).toEqual([{ type: 'task.setDone', taskId: C, done: true }]);
  });

  it('edits a title where it shows, and says a link’s place has gone', async () => {
    await open(withTasks([{ type: 'task.add', taskId: A, title: 'Check the old page', target: { kind: 'page', pageId: 'p_gone' } }]));
    expect(await page.locator(`[data-task="${A}"] .task-link`).innerText()).toBe('Page removed');
    const title = page.locator(`[data-task="${A}"] .task-title`);
    await title.fill('Check the new page');
    await title.press('Enter');
    await expect.poll(async () => (await sent()).at(-1)?.operations).toEqual([{ type: 'task.update', taskId: A, title: 'Check the new page' }]);
    expect((await sent()).at(-1)?.label).toBe('Edit project task');
  });

  it('links a task to any page or entry and to the added site settings, with nothing open', async () => {
    await open(withTasks([{ type: 'task.add', taskId: A, title: 'Check the launch post' }, { type: 'collection.create', collectionId: 'news', name: 'News' } as EditOperation, { type: 'entry.create', collectionId: 'news', entryId: 'en_launch1', title: 'Launch' } as EditOperation]));
    await page.evaluate(`window.store.setState({ pageId: null, selection: null })`);
    await page.locator(`[data-task="${A}"]`).getByRole('button', { name: /link/i }).first().click();
    const items = await page.getByRole('menuitem').allInnerTexts();
    expect(items.some((t) => t.startsWith('This page'))).toBe(false);
    expect(items.filter((t) => /^(Home|About)/.test(t)).length).toBeGreaterThan(0);
    for (const name of ['Launch', 'Published by', 'Languages', 'Privacy & cookies']) expect(items.some((t) => t.startsWith(name))).toBe(true);
    await page.getByRole('menuitem', { name: /^Launch/ }).click();
    await expect.poll(async () => (await sent()).at(-1)?.operations).toEqual([{ type: 'task.update', taskId: A, target: { kind: 'entry', entryId: 'en_launch1' } }]);
  });

  it('keeps what is being typed, and the field it is typed in, when the project becomes read-only meanwhile', async () => {
    await open(withTasks([{ type: 'task.add', taskId: A, title: 'Finish the privacy page' }]));
    const field = page.getByLabel('New task', { exact: true });
    await field.fill('Half a thought');
    await page.evaluate(`window.store.setState({ snapshot: { ...window.store.getState().snapshot, readOnly: { reason: 'Another window has this project open.' } } })`);
    await page.locator('.blocked-note').waitFor();
    expect(await field.inputValue()).toBe('Half a thought');
    expect(await page.locator(`[data-task="${A}"] .task-title`).getAttribute('readonly')).toBeNull();
    // Enter adds nothing while it is held, and says why.
    await field.press('Enter');
    expect(await field.inputValue()).toBe('Half a thought');
    expect(await sent()).toEqual([]);
  });

  it('shows the tasks of a project opened read-only with no way to change them', async () => {
    await open(withTasks([{ type: 'task.add', taskId: A, title: 'Finish the privacy page' }, { type: 'task.add', taskId: B, title: 'Upload photos' }, { type: 'task.setDone', taskId: B, done: true }]), { readOnly: true });
    expect(await titles('To do')).toEqual(['Finish the privacy page']);
    expect(await titles('Completed')).toEqual(['Upload photos']);
    expect(await page.getByLabel('New task', { exact: true }).count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Clear completed' }).count()).toBe(0);
    expect(await page.locator(`[data-task="${A}"] .task-title`).getAttribute('readonly')).toBe('');
    expect(await page.locator(`[data-task="${A}"] .task-check`).isDisabled()).toBe(true);
    expect(await page.locator('.blocked-note').innerText()).toContain('Another window has this project open.');
    expect(await sent()).toEqual([]);
  });
});

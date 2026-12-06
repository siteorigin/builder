/**
 * Project tasks in the toolbar's Notes & tasks popover in a real browser (#1927, #2890): Enter adds a task and leaves
 * the field ready for the next, a tick moves a task to Completed and Clear completed takes those away, Alt+Up and
 * Alt+Down move a task among its group, link and action menus work without closing the popover, Escape unwinds nested
 * state in order, valid links navigate and dismiss while removed links stay open with a toast, drafts survive closing
 * and reopening in the same opening, and a project opened read-only shows its tasks without a way to change them.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://project-tasks.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { applyOperations } from ${JSON.stringify(resolve('src/pipeline/apply'))};`,
  `import { NotesControl } from ${renderer('panels/NotesPopover')};`,
  `import { openMenus } from ${renderer('components/ui')};`,
  `import { setOpenWriter } from ${renderer('lib/post-draft')};`,
  `import { useStore } from ${renderer('store')};`,
  'const state = window.__project;',
  'window.sent = [];',
  'window.historyCalls = [];',
  'window.__openMenus = openMenus;',
  'window.__setOpenWriter = setOpenWriter;',
  // Main's side of an edit: the batch applied to the project, which the editor is then sent as its new snapshot.
  'window.__apply = async (batch, opts) => {',
  '  if (window.__delayApply) await new Promise((r) => setTimeout(r, window.__delayApply));',
  '  window.sent.push({ operations: batch.operations, label: opts?.label });',
  '  const snap = useStore.getState().snapshot;',
  '  const next = applyOperations(snap.state, batch.operations).state;',
  '  useStore.setState({ snapshot: { ...snap, state: next, revision: snap.revision + 1 } });',
  '  return { ok: true, revision: snap.revision + 1, results: [] };',
  '};',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', pageId: state.site.homePageId, snapshot: { state, revision: 1, workspaceKey: 'w1', history: { canUndo: true, canRedo: true, entries: [] }, conflicts: [], recentExports: [], diagnostics: [], ...(window.__readOnly ? { readOnly: { reason: 'Another window has this project open.' } } : {}) }, notes: { notes: [], guestNotes: true, opening: 'w1' }, selection: null }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h('header', { className: 'toolbar' }, h('button', { type: 'button', className: 'toolbar-page' }, 'Home')), h('footer', { className: 'status-bar', style: { position: 'fixed', left: 0, right: 0, bottom: 0, height: 26, display: 'flex', justifyContent: 'flex-end' } }, h(NotesControl), h('button', { type: 'button', className: 'problems' }, 'No problems')))));",
  'window.store = useStore;'
].join('\n');

/** The preload bridge: edits go to `window.__apply`; history calls are recorded on `window.historyCalls`. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'project.apply') return window.__apply(...args);
      if (path === 'project.undo' || path === 'project.redo') {
        window.historyCalls.push(path);
        const snap = window.store.getState().snapshot;
        const revision = snap.revision + 1;
        window.store.setState({ snapshot: { ...snap, revision } });
        return Promise.resolve({ ok: true, revision });
      }
      if (path === 'notes.list') return Promise.resolve({ notes: [], guestNotes: true });
      return any('');
    }
  });
  window.builder = any('');
`;

async function bundle(): Promise<{ script: string; styles: string }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'project-tasks',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: { write: false, minify: false, cssCodeSplit: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The to-do list did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const A = 'task_aaaa1111';
const B = 'task_bbbb2222';
const C = 'task_cccc3333';

describe.skipIf(!browserInstalled)('the toolbar popover’s to-do list (#1927, #2890)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  async function open(state: ProjectState, opts: { readOnly?: boolean } = {}) {
    page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const project = JSON.stringify(state).replace(/</g, '\\u003c');
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project};window.__readOnly = ${!!opts.readOnly};</script><script src="/app.js"></script></body>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('.notes-btn').click();
    await page.locator('.notes-popover [data-tasks]').waitFor();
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
    // The row moved into Completed, which starts folded: the keyboard focus went to its summary, which says where.
    await expect.poll(() => page.evaluate('document.activeElement?.matches(".tasks-done > summary") ?? false')).toBe(true);
    expect(await page.textContent('.tasks-done > summary')).toBe('Completed (1)');
    // Opened, a task ticked off keeps the focus on its box there.
    await page.keyboard.press('Enter');
    await page.locator(`[data-task="${B}"] .task-check`).focus();
    await page.keyboard.press('Space');
    await expect.poll(() => titles('Completed')).toEqual(['Second', 'Third']);
    await expect.poll(focused).toEqual({ label: 'Done: Second', task: B });
    // The last of its group moves no further down.
    await page.locator(`[data-task="${A}"] .task-title`).press('Alt+ArrowDown');
    await page.getByRole('button', { name: 'Clear completed' }).click();
    await expect.poll(() => page.locator('ul[aria-label="Completed"]').count()).toBe(0);
    const batches = await sent();
    expect(batches.map((b) => b.label)).toEqual(['Move project task', 'Complete project task', 'Complete project task', 'Clear completed project tasks']);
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

  it('keeps the popover open across composer link-menu pointer picks, Escape ordering, Add a note, Remove task, and closes only on valid navigation (#2890)', async () => {
    const start = fresh();
    const otherPageId = Object.keys(start.pages).find((id) => id !== start.site.homePageId)!;
    const otherTitle = start.pages[otherPageId].title;
    await open(
      applyOperations(start, [
        { type: 'task.add', taskId: A, title: 'Visit other page', target: { kind: 'page', pageId: otherPageId } },
        { type: 'task.add', taskId: B, title: 'Stale link', target: { kind: 'page', pageId: 'p_missing' } }
      ]).state
    );
    // Pointer selection in the composer's portalled Link menu keeps the popover open and attaches the link.
    const composer = page.getByLabel('New task', { exact: true });
    await composer.fill('Draft with link');
    await page.getByRole('button', { name: 'Add link to a page, post or setting' }).click();
    await page.getByRole('menuitem', { name: new RegExp(`^${otherTitle}`) }).click();
    expect(await page.locator('.notes-popover').count()).toBe(1);
    expect(await page.locator('.task-composer-link').innerText()).toContain(otherTitle);

    // Dismissing the popover (outside click) and reopening preserves the unsubmitted draft and link in the same opening.
    await page.mouse.click(800, 400);
    await expect.poll(() => page.locator('.notes-popover').count()).toBe(0);
    expect(await page.evaluate('window.__openMenus.count')).toBe(0);
    await page.locator('.notes-btn').click();
    await page.locator('.notes-popover [data-tasks]').waitFor();
    expect(await composer.inputValue()).toBe('Draft with link');
    expect(await page.locator('.task-composer-link').innerText()).toContain(otherTitle);

    // First Escape in a non-empty composer clears the draft without closing the popover; Escape on a child menu closes
    // only the menu; the next Escape closes the popover and returns focus to the toolbar button.
    await composer.focus();
    await page.keyboard.press('Escape');
    expect(await page.locator('.notes-popover').count()).toBe(1);
    expect(await composer.inputValue()).toBe('');
    expect(await page.locator('.task-composer-link').count()).toBe(0);

    // More menu -> Add a note focuses the task's note textarea without closing the popover.
    await page.locator(`[data-task="${A}"]`).getByRole('button', { name: 'Task actions' }).click();
    await page.getByRole('menuitem', { name: 'Add a note' }).click();
    expect(await page.locator('.notes-popover').count()).toBe(1);
    await expect.poll(() => page.evaluate(`document.activeElement === document.querySelector('[data-task="${A}"] .task-note textarea')`)).toBe(true);

    // Escape on an open More menu closes only the menu and keeps the popover open.
    await page.locator(`[data-task="${B}"]`).getByRole('button', { name: 'Task actions' }).click();
    await page.getByRole('menu', { name: 'Task actions' }).waitFor();
    await page.keyboard.press('Escape');
    await expect.poll(() => page.getByRole('menu', { name: 'Task actions' }).count()).toBe(0);
    expect(await page.locator('.notes-popover').count()).toBe(1);

    // Clicking a removed task link shows a toast and leaves the popover open.
    await page.locator(`[data-task="${B}"] .task-link`).click();
    expect(await page.locator('.notes-popover').count()).toBe(1);
    expect(await page.evaluate<string[]>('window.store.getState().toasts.map((t) => t.text)')).toContain('That page is no longer on the site.');

    // Remove task via More menu keeps focus in the remaining task list and keeps the popover open.
    await page.locator(`[data-task="${B}"]`).getByRole('button', { name: 'Task actions' }).click();
    await page.getByRole('menuitem', { name: 'Remove task' }).click();
    await expect.poll(() => titles('To do')).toEqual(['Visit other page']);
    expect(await page.locator('.notes-popover').count()).toBe(1);
    await expect.poll(focused).toEqual({ label: 'To do: Visit other page', task: A });

    // Escape with nothing nested closes the popover and returns focus to the toolbar button.
    await page.keyboard.press('Escape');
    await expect.poll(() => page.locator('.notes-popover').count()).toBe(0);
    await expect.poll(() => page.evaluate('document.activeElement === document.querySelector(".notes-btn")')).toBe(true);
    expect(await page.evaluate('window.__openMenus.count')).toBe(0);

    // Clicking a valid task link navigates to the page and closes the popover without dropping focus to body.
    await page.locator('.notes-btn').click();
    await page.locator(`[data-task="${A}"] .task-link`).click();
    await expect.poll(() => page.locator('.notes-popover').count()).toBe(0);
    expect(await page.evaluate('window.store.getState().pageId')).toBe(otherPageId);
    expect(await page.evaluate('window.__openMenus.count')).toBe(0);
    await expect.poll(() => page.evaluate('document.activeElement?.className ?? ""')).toBe('toolbar-page');
  });

  it('commits an active task title edit on outside click, moves up via More menu, routes Undo/Redo from checkboxes, resets drafts on opening switch, and keeps popover open on refused post navigation (#2890)', async () => {
    const start = applyOperations(fresh(), [
      { type: 'collection.create', collectionId: 'posts', name: 'Posts' } as EditOperation,
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_one', title: 'First post' } as EditOperation,
      { type: 'task.add', taskId: A, title: 'Alpha task', target: { kind: 'entry', entryId: 'en_one' } },
      { type: 'task.add', taskId: B, title: 'Beta task' }
    ]).state;
    await open(start);

    // Move up via More menu with a delayed save restores focus to the moved row's checkbox (not More).
    await page.evaluate('window.__delayApply = 40');
    await page.locator(`[data-task="${B}"]`).getByRole('button', { name: 'Task actions' }).click();
    await page.getByRole('menuitem', { name: 'Move up' }).click();
    await expect.poll(() => titles('To do')).toEqual(['Beta task', 'Alpha task']);
    await expect.poll(focused).toEqual({ label: 'To do: Beta task', task: B });
    await page.evaluate('window.__delayApply = 0');

    // Cmd/Ctrl+Z and Shift+Cmd/Ctrl+Z from a task checkbox call project undo/redo; from a text input they do not.
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    await page.keyboard.press(`${mod}+z`);
    await page.keyboard.press(`Shift+${mod}+z`);
    expect(await page.evaluate('window.historyCalls')).toEqual(['project.undo', 'project.redo']);
    await page.locator(`[data-task="${B}"] .task-title`).focus();
    await page.keyboard.press(`${mod}+z`);
    expect(await page.evaluate('window.historyCalls')).toEqual(['project.undo', 'project.redo']);

    // Refused openPost keeps the popover open with focus on the task link.
    await page.evaluate('window.__unregFlush = window.__setOpenWriter(() => Promise.resolve(false))');
    await page.locator(`[data-task="${A}"] .task-link`).focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(40);
    expect(await page.locator('.notes-popover').count()).toBe(1);
    expect(await page.evaluate(`document.activeElement === document.querySelector('[data-task="${A}"] .task-link')`)).toBe(true);
    await page.evaluate('window.__unregFlush()');

    // First outside click while an owned child menu is open closes only the menu; the second closes the popover.
    await page.locator(`[data-task="${A}"]`).getByRole('button', { name: 'Task actions' }).click();
    await page.getByRole('menu', { name: 'Task actions' }).waitFor();
    await page.waitForTimeout(20);
    await page.mouse.click(800, 400);
    await expect.poll(() => page.getByRole('menu', { name: 'Task actions' }).count()).toBe(0);
    expect(await page.locator('.notes-popover').count()).toBe(1);

    // Editing a task title then clicking outside commits the edit once before dismissing.
    const beforeEdits = (await sent()).length;
    const titleInput = page.locator(`[data-task="${B}"] .task-title`);
    await titleInput.fill('Beta edited on outside click');
    await page.mouse.click(800, 400);
    await expect.poll(() => page.locator('.notes-popover').count()).toBe(0);
    await expect.poll(async () => (await sent()).length).toBe(beforeEdits + 1);
    expect((await sent()).at(-1)?.operations).toEqual([{ type: 'task.update', taskId: B, title: 'Beta edited on outside click' }]);

    // Switching opening clears an unsubmitted composer draft.
    await page.locator('.notes-btn').click();
    await page.getByLabel('New task', { exact: true }).fill('Draft for w1');
    await page.evaluate(`window.store.setState((s) => ({ notesOpen: false, snapshot: { ...s.snapshot, workspaceKey: 'w2' } }))`);
    await page.locator('.notes-btn').click();
    expect(await page.getByLabel('New task', { exact: true }).inputValue()).toBe('');

    // Opening the popover for the first time after a writable opening became read-only shows read-only controls.
    await page.evaluate(`window.store.setState((s) => ({ notesOpen: false, snapshot: { ...s.snapshot, workspaceKey: 'w3', readOnly: null } }))`);
    await page.evaluate(`window.store.setState((s) => ({ snapshot: { ...s.snapshot, readOnly: { reason: 'Taken over before opening.' } } }))`);
    await page.locator('.notes-btn').click();
    await page.locator('.notes-popover [data-tasks]').waitFor();
    expect(await page.getByLabel('New task', { exact: true }).count()).toBe(0);
  });
});

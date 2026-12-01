/**
 * The AI assistant's own column (#2895), in the real editor with its own styles, at the widths a laptop gives the
 * window: beside the Inspector at 1728px, each resized on its own; in its place at 1600px and under (#2964), with the
 * Inspector and focus given back when the AI is hidden, and nothing brought back by a window that widens again; and as
 * the right side's one panel in the compact layout. The right rail's AI button (#2965)
 * shows and hides it and carry a run's state, and a guest's role decides whether it is there at all.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://ai-column.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Editor } from ${renderer('Editor')};`,
  `import { setState, useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'window.__store = useStore;',
  // The store's own setter, with its panel rules, as the editor's controls call it.
  'window.__set = setState;',
  'const state = window.__project;',
  "const key = window.__remote ? 'remote:j1' : 'w1';",
  'flushSync(() => useStore.setState({',
  "  screen: 'editor', mode: 'edit', leftTab: 'pages', pageId: state.site.homePageId, selection: null, rightTab: 'inspect', dockOpen: true, aiOpen: !!window.__aiOpen,",
  "  ...(window.__remote ? { remote: window.__remote, remoteAi: { joinId: 'j1', access: { allowed: true, turnsLeft: 3 }, turns: [], activeRunId: null } } : {}),",
  "  settings: { ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} }, sendOnEnter: true }, developerMode: false }, providers: [], conversation: { id: 'c_1', title: 'New', createdAt: '2026-12-01T00:00:00.000Z', messages: [] },",
  "  snapshot: { state, revision: 1, workspaceKey: key, conflicts: [], recentExports: [], diagnostics: [], recoveryNotes: [], history: { canUndo: false, canRedo: false, entries: [] }, readOnly: window.__remote ? null : null }",
  '}));',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Editor)));"
].join('\n');

/** The preload bridge, on macOS: every call answers nothing, but what is saved with the project is kept for the test. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__saved = [];
  const project = new Proxy({}, { get: (_, key) => (key === 'saveLocalState' ? async (patch) => void window.__saved.push(patch) : key === 'then' ? undefined : any('project.' + String(key))) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(String(key))) });
`;

async function bundle(): Promise<{ script: string; styles: string }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [{ name: 'ai-column', enforce: 'pre', resolveId: (id) => (id === '\0entry' ? id : null), load: (id) => (id === '\0entry' ? ENTRY : null) }],
    build: { write: false, minify: false, cssCodeSplit: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the editor did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
type Layout = { sidebar: number; dock: number; ai: number; canvas: number; aiRight: number; dockRight: number; rail: string[]; pressed: string[]; toggle: string | null };

describe.skipIf(!browserInstalled)('the AI column (#2895)', { timeout: 120_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page | null = null;
  let errors: string[] = [];
  const project = json(createStarterState('business', 'Test Studio', false));
  const packs = json(listThemes());

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    page = null;
    // The editor's own errors only: the bridge stand-in answers every call with nothing a caller can use.
    expect(errors.filter((e) => !/is not a function|Cannot read properties of undefined|convert object to primitive/i.test(e))).toEqual([]);
    errors = [];
  });

  const open = async (width: number, opts: { aiOpen?: boolean; role?: 'collaborator' | 'viewer' | 'copy-editor' } = {}) => {
    const context = await browser.newContext({ viewport: { width, height: 860 }, reducedMotion: 'reduce' });
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    const remote = opts.role
      ? { phase: 'admitted', joinId: 'j1', relayUrl: 'https://relay.test', roomId: 'r1', displayName: 'Guest', hostConnected: true, reconnecting: false, guestId: 'g1', role: opts.role, projectName: 'Acme', guestExpiresAt: null, sessionExpiresAt: null, relayClockOffsetMs: 0, hostRuntime: 'ready', previewRevision: 1, previewUrl: null, previewProblem: null, tooLarge: false, participants: [] }
      : null;
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      if (path !== '/') return route.fulfill({ status: 404, body: '' });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body style="height:100vh;margin:0"><div id="root" style="height:100%"></div><script>${BRIDGE}window.__project = ${project}; window.__packs = ${packs}; window.__aiOpen = ${!!opts.aiOpen}; window.__remote = ${json(remote)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('#editor-dock').waitFor({ state: 'attached' });
    return page;
  };

  const layout = () =>
    page!.evaluate<Layout>(`(() => {
      const w = (sel) => { const el = document.querySelector(sel); return el && el.offsetParent !== null ? Math.round(el.getBoundingClientRect().width) : 0; };
      const right = (sel) => { const el = document.querySelector(sel); return el && el.offsetParent !== null ? Math.round(el.getBoundingClientRect().right) : 0; };
      return {
        sidebar: w('#editor-sidebar'), dock: w('#editor-dock'), ai: w('#editor-ai'), canvas: Math.round(document.querySelector('.canvas').getBoundingClientRect().width),
        aiRight: right('#editor-ai'), dockRight: right('#editor-dock'),
        rail: [...document.querySelectorAll('.rail-right button')].map((b) => b.getAttribute('aria-label')),
        pressed: [...document.querySelectorAll('.rail-right [aria-pressed="true"]')].map((b) => b.getAttribute('aria-label')),
        toggle: document.querySelector('.rail-right [data-rail="ai"]')?.getAttribute('aria-pressed') ?? null
      };
    })()`);
  const state = <T>(expr: string) => page!.evaluate<T>(`(() => { const s = window.__store.getState(); return ${expr}; })()`);
  const focused = () => page!.evaluate<string>(`(() => { const a = document.activeElement; return a?.id || a?.getAttribute('aria-label') || a?.className || ''; })()`);
  const toggle = () => page!.locator('.rail-right [data-rail="ai"]');
  /** Focus a control in the Inspector, marked so a test can tell focus came back to the same one. */
  const focusDock = async () => {
    const ok = await page!.evaluate(`(() => {
      const el = [...document.querySelectorAll('#dock-panel-inspect :is(button, input, select, textarea)')].find((e) => e.offsetParent !== null && !e.disabled && e.tabIndex >= 0);
      if (!el) return false;
      document.querySelectorAll('[data-test-focus]').forEach((e) => e.removeAttribute('data-test-focus'));
      el.setAttribute('data-test-focus', '');
      el.focus();
      return document.activeElement === el;
    })()`);
    expect(ok).toBe(true);
  };
  const backInDock = () => page!.evaluate<boolean>(`!!document.activeElement?.matches('#dock-panel-inspect [data-test-focus]')`);

  it('offers the Inspector and Site styles as the right panel’s views, with a new project on the Inspector', async () => {
    await open(1440);
    const l = await layout();
    // The Project tab went to Site settings (#2897): the right rail offers the AI and the panel's two views (#2965).
    expect(l.rail).toEqual(['AI', 'Inspector', 'Site styles']);
    expect(l.pressed).toEqual(['Inspector']);
    expect([l.ai, l.toggle]).toEqual([0, 'false']);
  });

  it('shows AI beside the Inspector at 1728px, at the window’s right edge, each resized on its own', async () => {
    await open(1728);
    await toggle().click();
    let l = await layout();
    // The right rail (#2965) holds the window's right edge, the AI column beside it.
    expect(l).toMatchObject({ toggle: 'true', aiRight: 1728 - 48, dockRight: 1728 - 48 - l.ai, pressed: ['AI', 'Inspector'] });
    // Both at their default widths (#2964), with a readable canvas beside them.
    expect([l.sidebar, l.dock, l.ai]).toEqual([260, 320, 360]);
    expect(l.canvas).toBeGreaterThanOrEqual(692);
    // The AI's splitter widens the AI alone, and the right panel's widens the right panel alone.
    const dockBefore = l.dock;
    const aiBefore = l.ai;
    await page!.getByRole('separator', { name: 'Resize AI' }).focus();
    await page!.keyboard.press('ArrowLeft');
    l = await layout();
    expect(l.dock).toBe(dockBefore);
    expect(l.ai).toBe(aiBefore + 16);
    const aiNow = l.ai;
    await page!.getByRole('separator', { name: 'Resize right panel' }).focus();
    await page!.keyboard.press('ArrowRight');
    l = await layout();
    expect(l.dock).toBe(dockBefore - 16);
    expect(l.ai).toBe(aiNow);
    expect(await state('[s.aiWidth, s.rightWidth]')).toEqual([aiNow, dockBefore - 16]);
  });

  it('puts the Inspector away for the AI at 1100px, and gives it back with focus where it was when the AI is hidden', async () => {
    await open(1100);
    await focusDock();
    // Cmd+J from the Inspector: the AI takes its place, about what is selected.
    await page!.keyboard.press('Meta+j');
    let l = await layout();
    expect([l.dock, l.ai > 0, l.aiRight, l.toggle]).toEqual([0, true, 1100 - 48, 'true']);
    expect(await state('[s.dockOpen, s.dockYielded, s.rightTab]')).toEqual([false, true, 'inspect']);
    // From inside the column, the key hides it: the Inspector is back, with focus on the control it left.
    await expect.poll(() => page!.evaluate(`!!document.activeElement?.closest('#editor-ai')`)).toBe(true);
    await page!.keyboard.press('Meta+j');
    l = await layout();
    expect([l.dock > 0, l.ai, l.toggle]).toEqual([true, 0, 'false']);
    await expect.poll(backInDock).toBe(true);
    // The toggle does the same, and brings the AI back over the Inspector again.
    await toggle().click();
    expect((await layout()).dock).toBe(0);
    await toggle().click();
    l = await layout();
    expect([l.dock > 0, l.ai]).toEqual([true, 0]);
    await expect.poll(focused).toBe('AI');
  });

  it('hides the AI at 1100px when the right panel is brought forward, and leaves the SEO view where it is', async () => {
    await open(1100, { aiOpen: true });
    expect(await layout()).toMatchObject({ dock: 0 });
    await page!.evaluate(`window.__store.getState(); window.__store.setState({ leftTab: 'seo' })`);
    await page!.locator('.rail-right [data-rail="inspect"]').click();
    const l = await layout();
    expect([l.dock > 0, l.ai]).toEqual([true, 0]);
    expect(await state('[s.workspace, s.aiOpen]')).toEqual(['seo', false]);
  });

  for (const width of [1280, 1440, 1600])
    it(`shows one right-side panel at a time at ${width}px, opening one closing the other (#2964)`, async () => {
      await open(width);
      let l = await layout();
      expect([l.sidebar, l.dock, l.ai]).toEqual([260, 320, 0]);
      await toggle().click();
      l = await layout();
      expect([l.dock, l.ai > 0, l.aiRight]).toEqual([0, true, width - 48]);
      await page!.locator('.rail-right [data-rail="inspect"]').click();
      l = await layout();
      expect([l.dock > 0, l.ai]).toEqual([true, 0]);
      // The sidebar hidden and shown again never closes the right panel.
      await page!.evaluate(`window.__set({ leftTab: null })`);
      await page!.evaluate(`window.__set({ leftTab: 'pages' })`);
      expect((await layout()).dock).toBeGreaterThan(0);
    });

  it('opens the canvas wider at 1440px with the sidebar and the Inspector than the old 340px default left it (#2964)', async () => {
    await open(1440);
    const l = await layout();
    expect([l.sidebar, l.dock, l.ai]).toEqual([260, 320, 0]);
    // Beside both rails (#2965).
    expect(l.canvas).toBe(1440 - 96 - 260 - 320);
    expect(l.canvas).toBeGreaterThan(1440 - 96 - 260 - 340);
  });

  it('closes the right panel, not the AI where focus is, as the window narrows with both open, and brings nothing back as it widens (#2964)', async () => {
    await open(1728, { aiOpen: true });
    expect((await layout()).dock).toBeGreaterThan(0);
    await page!.locator('#editor-ai button').first().focus();
    expect(await page!.evaluate(`!!document.activeElement?.closest('#editor-ai')`)).toBe(true);
    await page!.setViewportSize({ width: 1600, height: 860 });
    await expect.poll(async () => (await layout()).dock).toBe(0);
    expect((await layout()).ai).toBeGreaterThan(0);
    await page!.setViewportSize({ width: 1728, height: 860 });
    // Give a widening's effects time to run: the right panel stays put away.
    await page!.waitForTimeout(100);
    expect(await layout()).toMatchObject({ dock: 0, toggle: 'true' });
    // Hiding the AI gives it back, as the author's own move.
    await toggle().click();
    expect(await layout()).toMatchObject({ ai: 0, toggle: 'false' });
    expect((await layout()).dock).toBeGreaterThan(0);
  });

  it('closes the AI, not the right panel where focus is, as the window narrows with both open, and brings nothing back as it widens (#2964)', async () => {
    await open(1728, { aiOpen: true });
    await focusDock();
    await page!.setViewportSize({ width: 1440, height: 860 });
    await expect.poll(async () => (await layout()).ai).toBe(0);
    expect((await layout()).dock).toBeGreaterThan(0);
    await page!.setViewportSize({ width: 1728, height: 860 });
    await page!.waitForTimeout(100);
    expect(await layout()).toMatchObject({ ai: 0, toggle: 'false' });
    expect((await layout()).dock).toBeGreaterThan(0);
  });

  it('saves the author’s own choice to show or hide the AI, never a hide the window’s room made', async () => {
    await open(1728, { aiOpen: true });
    const saved = () => page!.evaluate<boolean[]>(`window.__saved.filter((p) => 'aiOpen' in p).map((p) => p.aiOpen)`);
    // Working in the Inspector as the window narrows: the AI gives way, and is still the author's choice.
    await focusDock();
    await page!.setViewportSize({ width: 1100, height: 860 });
    await expect.poll(async () => (await layout()).ai).toBe(0);
    expect((await layout()).dock).toBeGreaterThan(0);
    expect(await saved()).toEqual([]);
    // Shown and hidden by its toggle: both are saved.
    await toggle().click();
    await toggle().click();
    expect(await saved()).toEqual([true, false]);
  });

  it('keeps the AI hidden when the window widens again, if the author hid it in the compact layout', async () => {
    await open(1728, { aiOpen: true });
    await page!.locator('.rail [data-rail="pages"]').focus();
    await page!.setViewportSize({ width: 900, height: 860 });
    await expect.poll(async () => (await layout()).dock + (await layout()).ai).toBe(0);
    expect((await layout()).sidebar).toBeGreaterThan(0);
    // Shown in the sidebar's place, then hidden, then Pages brought back.
    await toggle().click();
    await toggle().click();
    await page!.locator('.rail [data-rail="pages"]').click();
    await page!.setViewportSize({ width: 1728, height: 860 });
    await expect.poll(async () => (await layout()).dock).toBeGreaterThan(0);
    expect(await layout()).toMatchObject({ ai: 0, toggle: 'false' });
  });

  it('brings the AI back with the room when only the sidebar took its place in the compact layout', async () => {
    await open(1728, { aiOpen: true });
    await page!.locator('.rail [data-rail="pages"]').focus();
    await page!.setViewportSize({ width: 900, height: 860 });
    await expect.poll(async () => (await layout()).ai).toBe(0);
    // Shown in the sidebar's place, then Pages brought back over it: no choice of the author's about the AI.
    await toggle().click();
    await page!.locator('.rail [data-rail="pages"]').click();
    expect(await layout()).toMatchObject({ ai: 0 });
    await page!.setViewportSize({ width: 1728, height: 860 });
    await expect.poll(async () => (await layout()).ai).toBeGreaterThan(0);
    // The right panel was put away for the AI as the window narrowed past the room for both (#2964): it stays away.
    expect((await layout()).dock).toBe(0);
  });

  it('keeps a right panel put away for the AI put away when a one-panel zoom gives the room back wider (#2964)', async () => {
    await open(1600, { aiOpen: true });
    expect(await state('[s.dockOpen, s.dockYielded, s.aiOpen]')).toEqual([false, true, true]);
    await page!.locator('.rail [data-rail="pages"]').focus();
    await page!.setViewportSize({ width: 900, height: 860 });
    await expect.poll(async () => (await layout()).ai).toBe(0);
    await page!.setViewportSize({ width: 1728, height: 860 });
    await expect.poll(async () => (await layout()).ai).toBeGreaterThan(0);
    expect((await layout()).dock).toBe(0);
    // Still the AI's to give back.
    await toggle().click();
    expect(await layout()).toMatchObject({ ai: 0 });
    expect((await layout()).dock).toBeGreaterThan(0);
  });

  it('settles the pair before a one-panel zoom when the window narrows straight into it, so widening brings back only the AI (#2964)', async () => {
    await open(1728, { aiOpen: true });
    await page!.locator('.rail [data-rail="pages"]').focus();
    await page!.setViewportSize({ width: 900, height: 860 });
    await expect.poll(async () => (await layout()).ai).toBe(0);
    await page!.setViewportSize({ width: 1728, height: 860 });
    await expect.poll(async () => (await layout()).ai).toBeGreaterThan(0);
    expect((await layout()).dock).toBe(0);
    expect(await state('[s.dockOpen, s.dockYielded, s.aiOpen]')).toEqual([false, true, true]);
  });

  it('brings the AI back with the room when the author hid it and showed it again in the compact layout (#2964)', async () => {
    await open(1600, { aiOpen: true });
    await page!.locator('.rail [data-rail="pages"]').focus();
    await page!.setViewportSize({ width: 900, height: 860 });
    await expect.poll(async () => (await layout()).ai).toBe(0);
    await toggle().click();
    await toggle().click();
    await toggle().click();
    await page!.locator('.rail [data-rail="pages"]').click();
    expect(await layout()).toMatchObject({ ai: 0 });
    await page!.setViewportSize({ width: 1600, height: 860 });
    await expect.poll(async () => (await layout()).ai).toBeGreaterThan(0);
    expect((await layout()).dock).toBe(0);
  });

  it('is the right side’s one panel in the compact layout, taking the sidebar’s room', async () => {
    await open(900);
    // One panel shows at a time: the sidebar, the right panel put away as the editor opened.
    let l = await layout();
    expect([l.sidebar > 0, l.dock, l.ai]).toEqual([true, 0, 0]);
    // Opening the AI gives it the sidebar's room.
    await toggle().click();
    l = await layout();
    expect([l.sidebar, l.dock, l.ai > 0, l.canvas >= 440, l.aiRight]).toEqual([0, 0, true, true, 900 - 48]);
    expect(await state('s.leftTab')).toBe(null);
    // And the right panel brought forward takes the AI's place.
    await page!.locator('.rail-right [data-rail="inspect"]').click();
    l = await layout();
    expect([l.sidebar, l.dock > 0, l.ai]).toEqual([0, true, 0]);
  });

  it('keeps the conversation’s draft and a waiting question through hiding and showing the column', async () => {
    await open(1440, { aiOpen: true });
    await page!.evaluate(`window.__store.setState({ chatDrafts: { c_1: 'Make the hero warmer' } })`);
    await toggle().click();
    await toggle().click();
    expect(await state('s.chatDrafts')).toEqual({ c_1: 'Make the hero warmer' });
    // The column stays mounted while hidden: its chat is the same one.
    expect(await page!.locator('#editor-ai .chat').count()).toBe(1);
  });

  it('carries a run’s state on the right rail’s AI button while the column is hidden', async () => {
    await open(1440);
    const rail = toggle();
    // The toolbar has no AI button to carry it (#2966).
    expect(await page!.locator('.toolbar').getByRole('button', { name: 'AI', exact: true }).count()).toBe(0);
    await page!.evaluate(`window.__store.setState({ runStatus: 'running', runMode: 'edit', activeRunId: 'r1', runConversationId: 'c_1' })`);
    expect(await rail.getAttribute('aria-description')).toBe('AI: Working');
    expect(await rail.getAttribute('data-run')).toBe('working');
    expect(await rail.locator('.live:not(.asking)').count()).toBe(1);
    await page!.evaluate(`window.__store.setState({ runStatus: 'awaiting-input' })`);
    // Nor does the bar grow one while a run works or waits.
    expect(await page!.locator('.toolbar').getByRole('button', { name: 'AI', exact: true }).count()).toBe(0);
    expect(await rail.getAttribute('aria-description')).toBe('AI: Waiting for your answer');
    expect(await rail.locator('.live.asking').count()).toBe(1);
    expect(await rail.getAttribute('aria-label')).toBe('AI');
    expect(await rail.getAttribute('aria-pressed')).toBe('false');
    // The run ends: the mark goes.
    await page!.evaluate(`window.__store.setState({ runStatus: null, activeRunId: null })`);
    expect(await rail.locator('.live').count()).toBe(0);
    expect(await rail.getAttribute('aria-description')).toBeNull();
  });

  for (const [role, offered] of [
    ['collaborator', true],
    ['viewer', false],
    ['copy-editor', false]
  ] as const)
    it(`${offered ? 'gives' : 'never gives'} a ${role} the AI column`, async () => {
      await open(1440, { role, aiOpen: true });
      await page!.locator('.toolbar').waitFor();
      expect(await toggle().count()).toBe(offered ? 1 : 0);
      expect(await page!.locator('.rail-right [data-rail="ai"]').count()).toBe(offered ? 1 : 0);
      expect(await page!.locator('#editor-ai').count()).toBe(offered ? 1 : 0);
      expect(await state('s.aiOpen')).toBe(offered);
      if (offered) expect(await page!.locator('#editor-ai .remote-chat').count()).toBe(1);
      // The host's working notes are the host's (#2897): no way to them from a guest's AI column.
      expect(await page!.locator('#editor-ai').getByRole('button', { name: 'Working notes' }).count()).toBe(0);
    });
  it('steps the right panel aside for the SEO view and the writer, giving them its width, with focus kept off the toolbar (#2899)', async () => {
    await open(1728, { aiOpen: true });
    const holder = (sel: string) => page!.evaluate<number>(`Math.round(document.querySelector('${sel}').getBoundingClientRect().right)`);
    // A dock control has focus as the SEO view comes in front: the panel steps aside, and focus goes to the view.
    await focusDock();
    await page!.evaluate(`window.__set({ leftTab: 'seo' })`);
    let l = await layout();
    expect([l.dock, l.ai > 0]).toEqual([0, true]);
    expect(await holder('.seo-view-holder')).toBe(1728 - 48 - l.ai);
    await expect.poll(() => page!.evaluate(`!!document.activeElement?.closest('.seo-view-holder')`)).toBe(true);
    expect(await page!.evaluate(`!!document.activeElement?.closest('.toolbar')`)).toBe(false);
    // Shift+Cmd+\ shows it there, on its view, and the Inspector says in a line that it has nothing to inspect.
    await page!.keyboard.press('Meta+Shift+Backslash');
    l = await layout();
    expect(l.dock).toBeGreaterThan(0);
    expect(l.pressed).toEqual(['AI', 'Inspector']);
    expect(await state('[s.dockOpen, s.rightTab, s.workspace, s.aiOpen]')).toEqual([true, 'inspect', 'seo', true]);
    await expect.poll(() => page!.locator('#editor-dock .insp-workspace-note').innerText()).toBe('Nothing to inspect in the SEO view.');
    // Hidden again by the author, it stays hidden through the writer and after it.
    await page!.keyboard.press('Meta+Shift+Backslash');
    await page!.evaluate(`window.__set({ leftTab: 'posts' })`);
    await page!.evaluate(`window.__set({ leftTab: 'pages' })`);
    expect(await state('[s.dockOpen, s.workspace]')).toEqual([false, null]);
    // Shown on the page and put aside by the writer, it comes back on leaving, on the view it showed.
    await page!.keyboard.press('Meta+Shift+Backslash');
    expect(await state('[s.dockOpen, s.rightTab]')).toEqual([true, 'inspect']);
    // From a dock control into the writer, focus goes to the writer too.
    await focusDock();
    await page!.evaluate(`window.__set({ leftTab: 'posts' })`);
    await expect.poll(() => page!.evaluate(`!!document.activeElement?.closest('.post-writer-holder')`)).toBe(true);
    l = await layout();
    expect(l.dock).toBe(0);
    expect(await holder('.post-writer-holder')).toBe(1728 - 48 - l.ai);
    await page!.evaluate(`window.__set({ leftTab: 'layers' })`);
    expect((await layout()).dock).toBeGreaterThan(0);
    expect((await layout()).pressed).toEqual(['AI', 'Inspector']);
  });

  it('puts focus in Site settings when the command menu, opened from the right panel, opens it there (#2899)', async () => {
    await open(1440);
    await focusDock();
    await page!.keyboard.press('Meta+k');
    await page!.locator('.cmdk').waitFor();
    await page!.locator('.cmdk [role="option"]', { hasText: 'Site settings' }).first().click();
    await expect.poll(() => state('[s.workspace, s.dockOpen]')).toEqual(['site', false]);
    await expect.poll(() => page!.evaluate(`!!document.activeElement?.closest('.site-settings-holder')`)).toBe(true);
  });

  it('keeps the right panel owed when a one-panel window leaves a workspace for a list, and brings it back with the room (#2899)', async () => {
    await open(1440);
    await page!.evaluate(`window.__set({ leftTab: 'seo' })`);
    expect((await layout()).dock).toBe(0);
    await page!.setViewportSize({ width: 800, height: 860 });
    // Layers asked for on the way out has the window's one slot.
    await page!.evaluate(`window.__set({ leftTab: 'layers' })`);
    expect(await state('[s.leftTab, s.workspace, s.dockOpen]')).toEqual(['layers', null, false]);
    expect((await layout()).dock).toBe(0);
    // The room for both brings the panel back beside Layers, on its tab.
    await page!.setViewportSize({ width: 1440, height: 860 });
    await expect.poll(async () => (await layout()).dock).toBeGreaterThan(0);
    expect(await state('[s.leftTab, s.dockOpen, s.dockSteppedAside, s.rightTab]')).toEqual(['layers', true, false, 'inspect']);
  });

  it('brings the AI back with an owed right panel when the window widens again after a one-panel zoom (#2899)', async () => {
    await open(1728, { aiOpen: true });
    // The one-panel window keeps Pages, and remembers the dock and the AI beside it.
    await page!.setViewportSize({ width: 800, height: 860 });
    await expect.poll(() => state('[s.leftTab, s.dockOpen, s.aiOpen]')).toEqual(['pages', false, false]);
    await page!.evaluate(`window.__set({ dockOpen: true })`);
    await page!.evaluate(`window.__set({ leftTab: 'seo' })`);
    await page!.evaluate(`window.__set({ leftTab: 'pages' })`);
    expect(await state('[s.leftTab, s.dockOpen, s.dockSteppedAside]')).toEqual(['pages', false, true]);
    await page!.setViewportSize({ width: 1728, height: 860 });
    await expect.poll(() => state('[s.leftTab, s.dockOpen, s.aiOpen, s.dockSteppedAside]')).toEqual(['pages', true, true, false]);
  });

  it('leads from the AI column to the working notes it reads, in Site settings’ Project group (#2897)', async () => {
    await open(1440, { aiOpen: true });
    await page!.locator('#editor-ai').getByRole('button', { name: 'Working notes' }).click();
    expect(await state('[s.leftTab, s.workspace]')).toEqual(['site', 'site']);
    await expect.poll(focused).toBe('project-notes');
  });
});

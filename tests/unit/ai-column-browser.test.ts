/**
 * The AI assistant's own column (#2895), in the real editor with its own styles, at the widths a laptop gives the
 * window: in the right panel's place at every width (#3008), one of them chosen on the right rail, with nothing brought
 * back when either is hidden or the window is resized; and as the right side's one panel in the compact layout. The
 * right rail's AI button (#2965) shows and hides it and carries a run's state, and a guest's role decides whether it is
 * there at all.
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
  "  screen: 'editor', mode: 'edit', leftTab: 'pages', pageId: state.site.homePageId, selection: null, rightTab: 'inspect', dockOpen: !window.__aiOpen, aiOpen: !!window.__aiOpen,",
  "  ...(window.__remote ? { remote: window.__remote, remoteAi: { joinId: 'j1', access: { allowed: true, turnsLeft: 3 }, turns: [], activeRunId: null } } : {}),",
  "  settings: { ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} }, sendOnEnter: true }, developerMode: false }, providers: [], conversation: { id: 'c_1', title: 'New', createdAt: '2026-12-01T00:00:00.000Z', messages: [] },",
  '  snapshot: { state, revision: 1, workspaceKey: key, conflicts: [], recentExports: [], diagnostics: [], recoveryNotes: [], history: { canUndo: false, canRedo: false, entries: [] }, readOnly: window.__remote ? null : null }',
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
  const project = new Proxy({
    saveLocalState: async (patch) => void window.__saved.push(patch),
    publishingFormer: async () => ({ok: true, former: null})
  }, { get: (target, key) => key === 'then' ? undefined : target[key] ?? any('project.' + String(key)) });
  // App settings lists the providers as it opens (#3390): each one, none with a key.
  const keyless = ['openai', 'anthropic', 'local'].map((id) => ({ id, label: id, configured: false, source: null, storage: 'local-file', models: [] }));
  const ai = new Proxy({
    providers: async () => keyless,
    localContext: async () => ({server: 'http://127.0.0.1:9/v1', reportedWindow: null})
  }, { get: (target, key) => key === 'then' ? undefined : target[key] ?? any('ai.' + String(key)) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'ai' ? ai : key === 'project' ? project : key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(String(key))) });
`;

async function bundle(): Promise<{ script: string; styles: string }> {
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
        name: 'ai-column',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the editor did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
type Layout = {
  sidebar: number;
  dock: number;
  ai: number;
  canvas: number;
  aiRight: number;
  dockRight: number;
  rail: string[];
  pressed: string[];
  toggle: string | null;
};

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
      ? {
          phase: 'admitted',
          joinId: 'j1',
          relayUrl: 'https://relay.test',
          roomId: 'r1',
          displayName: 'Guest',
          hostConnected: true,
          reconnecting: false,
          guestId: 'g1',
          role: opts.role,
          projectName: 'Acme',
          guestExpiresAt: null,
          sessionExpiresAt: null,
          relayClockOffsetMs: 0,
          hostRuntime: 'ready',
          previewRevision: 1,
          previewUrl: null,
          previewProblem: null,
          tooLarge: false,
          participants: []
        }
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
  const focused = () =>
    page!.evaluate<string>(
      `(() => { const a = document.activeElement; return a?.id || a?.getAttribute('aria-label') || a?.className || ''; })()`
    );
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

  it('offers the Inspector and Site styles as the right panel’s views, with a new project on the Inspector', async () => {
    await open(1440);
    const l = await layout();
    // The Project tab went to Site settings (#2897): the right rail offers the AI and the panel's two views (#2965).
    expect(l.rail).toEqual(['AI', 'Inspector', 'Site styles']);
    expect(l.pressed).toEqual(['Inspector']);
    expect([l.ai, l.toggle]).toEqual([0, 'false']);
  });

  for (const width of [1100, 1440, 1728, 1920])
    it(`shows one right-side panel at a time at ${width}px, chosen on the rail, with one button pressed (#3008)`, async () => {
      await open(width);
      let l = await layout();
      // The right side's default 320px, narrowed to its 300px minimum at 1100px for a comfortable canvas (CANVAS_COMFORT).
      expect([l.sidebar > 0, l.dock, l.ai, l.pressed]).toEqual([true, width === 1100 ? 300 : 320, 0, ['Inspector']]);
      await toggle().click();
      l = await layout();
      // The right rail (#2965) holds the window's right edge, the AI column beside it in the right panel's place.
      expect([l.dock, l.ai > 0, l.aiRight, l.pressed]).toEqual([0, true, width - 48, ['AI']]);
      await page!.locator('.rail-right [data-rail="inspect"]').click();
      l = await layout();
      expect([l.dock > 0, l.ai, l.dockRight, l.pressed]).toEqual([true, 0, width - 48, ['Inspector']]);
      // The button of the panel on screen hides the right side, and nothing comes back in its place.
      await page!.locator('.rail-right [data-rail="inspect"]').click();
      l = await layout();
      expect([l.dock, l.ai, l.pressed]).toEqual([0, 0, []]);
      await toggle().click();
      await toggle().click();
      l = await layout();
      expect([l.dock, l.ai, l.pressed]).toEqual([0, 0, []]);
      // The sidebar hidden and shown again never moves the right side.
      await page!.locator('.rail-right [data-rail="inspect"]').click();
      await page!.evaluate(`window.__set({ leftTab: null })`);
      await page!.evaluate(`window.__set({ leftTab: 'pages' })`);
      l = await layout();
      expect([l.dock > 0, l.ai, l.pressed]).toEqual([true, 0, ['Inspector']]);
    });

  for (const width of [1100, 1728])
    it(`puts the Inspector away for the AI with Cmd+J at ${width}px, and hides the AI with nothing brought back (#3008)`, async () => {
      await open(width);
      await focusDock();
      // Cmd+J from the Inspector: the AI takes its place, about what is selected.
      await page!.keyboard.press('Meta+j');
      let l = await layout();
      expect([l.dock, l.ai > 0, l.aiRight, l.pressed]).toEqual([0, true, width - 48, ['AI']]);
      expect(await state('[s.dockOpen, s.aiOpen, s.rightTab]')).toEqual([false, true, 'inspect']);
      // From inside the column, the key hides it: the right side is empty, and focus goes to the rail's AI button.
      await expect.poll(() => page!.evaluate(`!!document.activeElement?.closest('#editor-ai')`)).toBe(true);
      await page!.keyboard.press('Meta+j');
      l = await layout();
      expect([l.dock, l.ai, l.pressed]).toEqual([0, 0, []]);
      await expect.poll(focused).toBe('AI');
    });

  for (const width of [1100, 1728])
    it(`hides the AI at ${width}px when the right panel is brought forward, and leaves the SEO view where it is`, async () => {
      await open(width, { aiOpen: true });
      expect(await layout()).toMatchObject({ dock: 0, pressed: ['AI'] });
      await page!.evaluate(`window.__store.setState({ leftTab: 'seo' })`);
      await page!.locator('.rail-right [data-rail="inspect"]').click();
      const l = await layout();
      expect([l.dock > 0, l.ai, l.pressed]).toEqual([true, 0, ['Inspector']]);
      expect(await state('[s.workspace, s.aiOpen]')).toEqual(['seo', false]);
    });

  for (const width of [1100, 1728])
    it(`keeps the right side one width at ${width}px whichever section shows, resized from any of them (#3021)`, async () => {
      await open(width);
      /** What would move if a switch changed the right side's width: the sidebar, the canvas and the right side. */
      const edges = async () => {
        const l = await layout();
        return { sidebar: l.sidebar, canvas: l.canvas, right: l.dock || l.ai };
      };
      const ai = () => page!.locator('.rail-right [data-rail="ai"]').click();
      const inspector = () => page!.locator('.rail-right [data-rail="inspect"]').click();
      // The default 320px is drawn at its 300px minimum at 1100px, giving way for a comfortable canvas (CANVAS_COMFORT);
      // the arrow keys and the width menus step from the width drawn, and a width set by hand keeps to CANVAS_MIN alone.
      const drawn = width === 1100 ? 300 : 320;
      let at = await edges();
      expect(at.right).toBe(drawn);
      // Switching sections, from the rail or with Cmd+J, never moves the canvas.
      await ai();
      expect(await layout()).toMatchObject({ dock: 0, pressed: ['AI'] });
      expect(await edges()).toEqual(at);
      // Resized in the AI, the Inspector takes that width (and Site styles, the same panel: right-rail-browser.test.ts).
      await page!.getByRole('separator', { name: 'Resize AI' }).focus();
      await page!.keyboard.press('ArrowLeft');
      at = await edges();
      expect(at.right).toBe(drawn + 16);
      await inspector();
      expect(await layout()).toMatchObject({ ai: 0, pressed: ['Inspector'] });
      expect(await edges()).toEqual(at);
      // Resized in the Inspector, the AI that Cmd+J brings forward takes that width.
      await page!.getByRole('separator', { name: 'Resize right panel' }).focus();
      await page!.keyboard.press('ArrowLeft');
      at = await edges();
      expect(at.right).toBe(drawn + 32);
      await page!.keyboard.press('Meta+j');
      expect(await layout()).toMatchObject({ dock: 0, pressed: ['AI'] });
      expect(await edges()).toEqual(at);
      // The width menus act on the one width too: the AI's Wider (as far as the window allows), the Inspector's Narrower,
      // and the AI's Default width, the right side's.
      const wider = Math.min(drawn + 32 + 40, width - 96 - 440 - 200);
      await page!.getByRole('button', { name: 'AI width' }).click();
      await page!.getByRole('menuitem', { name: /Wider/ }).click();
      at = await edges();
      expect(at.right).toBe(wider);
      await inspector();
      expect(await edges()).toEqual(at);
      await page!.getByRole('button', { name: 'Right panel width' }).click();
      await page!.getByRole('menuitem', { name: /Narrower/ }).click();
      at = await edges();
      expect(at.right).toBe(wider - 40);
      await ai();
      expect(await edges()).toEqual(at);
      await page!.getByRole('button', { name: 'AI width' }).click();
      await page!.getByRole('menuitem', { name: /Default width/ }).click();
      at = await edges();
      expect(at.right).toBe(drawn);
      await inspector();
      expect(await edges()).toEqual(at);
      // One width is kept with the project, each change as it was made.
      expect(await state('[s.rightWidth, "aiWidth" in s]')).toEqual([320, false]);
      expect(await page!.evaluate(`window.__saved.filter((p) => 'aiWidth' in p).length`)).toBe(0);
      expect(await page!.evaluate(`window.__saved.filter((p) => 'rightWidth' in p).map((p) => p.rightWidth)`)).toEqual([
        drawn + 16,
        drawn + 32,
        wider,
        wider - 40,
        320
      ]);
    });

  /** The seam's tooltip, once placed, starts under the whole of `bar` and stays in the window. */
  const expectTipUnder = async (bar: string) => {
    const box = (await page!.locator(bar).boundingBox())!;
    const tip = page!.locator('.tip');
    await expect.poll(async () => (await tip.boundingBox())?.y ?? -1).toBeGreaterThanOrEqual(box.y + box.height);
    const bubble = (await tip.boundingBox())!;
    expect(bubble.y + bubble.height).toBeLessThanOrEqual(860);
  };

  for (const dockOpen of [false, true])
    it(`leaves Site settings’ Close clear of the ${dockOpen ? 'open' : 'hidden'} right panel’s seam tooltip, tabbed to from the last field (#4950)`, async () => {
      await open(1440);
      await page!.evaluate(`window.__set({ leftTab: 'site', siteSettingsGroup: 'details', dockOpen: ${dockOpen} })`);
      await page!.getByRole('region', { name: 'Site settings' }).getByRole('textbox', { name: 'Email' }).focus();
      await page!.keyboard.press('Tab');
      await expect.poll(focused).toBe('Resize right panel');
      await expect
        .poll(() => page!.locator('.tip').textContent())
        .toContain(dockOpen ? 'Drag to resize' : 'Hidden. Press Enter to show it.');
      await expectTipUnder('.ssv-bar');
    });

  for (const seam of ['Resize sidebar', 'Resize right panel'])
    it(`keeps the tooltip of “${seam}” under the SEO view’s bar (#4950)`, async () => {
      await open(1440);
      await page!.evaluate(`window.__set({ leftTab: 'seo' })`);
      await page!.locator('.seo-bar').waitFor();
      // Focus given by a script in a page nothing has been pressed in counts as the keyboard's.
      await page!.getByRole('separator', { name: seam }).focus();
      await expectTipUnder('.seo-bar');
    });

  it('keeps the width a drag gave the right side when Cmd+J brings the AI forward mid-drag (#3021)', async () => {
    await open(1728);
    const seam = page!.getByRole('separator', { name: 'Resize right panel' });
    const box = (await seam.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page!.mouse.move(x, y);
    await page!.mouse.down();
    await page!.mouse.move(x - 20, y, { steps: 4 });
    await page!.mouse.move(x - 40, y, { steps: 4 });
    expect((await layout()).dock).toBe(360);
    const saved = () => page!.evaluate(`window.__saved.filter((p) => 'rightWidth' in p).map((p) => p.rightWidth)`);
    await page!.keyboard.press('Meta+j');
    // Kept with the project as the Inspector's seam goes, with the drag still under way.
    expect(await saved()).toEqual([360]);
    await page!.mouse.move(x - 60, y, { steps: 4 });
    await page!.mouse.up();
    let l = await layout();
    expect([l.dock, l.ai, l.pressed]).toEqual([0, 360, ['AI']]);
    expect(await saved()).toEqual([360]);
    expect(await page!.evaluate(`document.body.className`)).not.toMatch(/splitting-/);
    // A drag on the AI's own seam sets the same width, which the Inspector then shows.
    const aiBox = (await page!.getByRole('separator', { name: 'Resize AI' }).boundingBox())!;
    const ax = aiBox.x + aiBox.width / 2;
    await page!.mouse.move(ax, y);
    await page!.mouse.down();
    await page!.mouse.move(ax - 10, y, { steps: 4 });
    await page!.mouse.move(ax - 20, y, { steps: 4 });
    await page!.mouse.up();
    expect((await layout()).ai).toBe(380);
    expect(await saved()).toEqual([360, 380]);
    await page!.locator('.rail-right [data-rail="inspect"]').click();
    l = await layout();
    expect([l.dock, l.ai]).toEqual([380, 0]);
  });

  it('fits the right side the same in a one-panel window whichever section shows, and gives its width back (#3021)', async () => {
    await open(900);
    await page!.evaluate(`window.__set({ rightWidth: 420 })`);
    let l = await layout();
    // 900 - 96 - 440 = 364 for the right side's one panel.
    expect([l.sidebar, l.dock, l.ai]).toEqual([0, 364, 0]);
    const canvas = l.canvas;
    await toggle().click();
    l = await layout();
    expect([l.sidebar, l.dock, l.ai, l.canvas]).toEqual([0, 0, 364, canvas]);
    await page!.setViewportSize({ width: 1728, height: 860 });
    await expect.poll(async () => (await layout()).ai).toBe(420);
    await page!.locator('.rail-right [data-rail="inspect"]').click();
    l = await layout();
    expect([l.dock, l.ai]).toEqual([420, 0]);
    // The fitted width was never kept as the author's.
    expect(await state('s.rightWidth')).toBe(420);
  });

  it('opens the canvas wider at 1440px with the sidebar and the Inspector than the old 340px default left it (#2964)', async () => {
    await open(1440);
    const l = await layout();
    expect([l.sidebar, l.dock, l.ai]).toEqual([260, 320, 0]);
    // Beside both rails (#2965).
    expect(l.canvas).toBe(1440 - 96 - 260 - 320);
    expect(l.canvas).toBeGreaterThan(1440 - 96 - 260 - 340);
  });

  it('never shows or hides a right-side panel as the window narrows and widens (#3008)', async () => {
    await open(1920, { aiOpen: true });
    for (const width of [1728, 1440, 1100, 1920]) {
      await page!.setViewportSize({ width, height: 860 });
      // Give a resize's effects time to run.
      await page!.waitForTimeout(100);
      expect(await layout()).toMatchObject({ dock: 0, pressed: ['AI'] });
      expect((await layout()).ai).toBeGreaterThan(0);
    }
    await page!.locator('.rail-right [data-rail="inspect"]').click();
    for (const width of [1100, 1920]) {
      await page!.setViewportSize({ width, height: 860 });
      await page!.waitForTimeout(100);
      expect(await layout()).toMatchObject({ ai: 0, pressed: ['Inspector'] });
      expect((await layout()).dock).toBeGreaterThan(0);
    }
  });

  it('saves the author’s choice of the AI or the right panel, never a move the window’s room made', async () => {
    await open(1728, { aiOpen: true });
    const saved = () => page!.evaluate<boolean[]>(`window.__saved.filter((p) => 'aiOpen' in p).map((p) => p.aiOpen)`);
    // The right panel brought forward in the AI's place: the project opens on it next time.
    await page!.locator('.rail-right [data-rail="inspect"]').click();
    expect(await saved()).toEqual([false]);
    await toggle().click();
    expect(await saved()).toEqual([false, true]);
    // A one-panel zoom moves only the sidebar.
    await page!.setViewportSize({ width: 900, height: 860 });
    await expect.poll(async () => (await layout()).sidebar).toBe(0);
    await page!.setViewportSize({ width: 1728, height: 860 });
    await expect.poll(async () => (await layout()).sidebar).toBeGreaterThan(0);
    expect(await saved()).toEqual([false, true]);
  });

  for (const aiOpen of [true, false])
    it(`keeps the ${aiOpen ? 'AI' : 'Inspector'} through a one-panel zoom, the sidebar giving way and coming back with the room (#3008)`, async () => {
      await open(1728, { aiOpen });
      await page!.locator('.rail [data-rail="pages"]').focus();
      await page!.setViewportSize({ width: 900, height: 860 });
      await expect.poll(async () => (await layout()).sidebar).toBe(0);
      let l = await layout();
      expect([l.dock > 0, l.ai > 0, l.pressed]).toEqual([!aiOpen, aiOpen, [aiOpen ? 'AI' : 'Inspector']]);
      await page!.setViewportSize({ width: 1728, height: 860 });
      await expect.poll(async () => (await layout()).sidebar).toBeGreaterThan(0);
      l = await layout();
      expect([l.dock > 0, l.ai > 0, l.pressed]).toEqual([!aiOpen, aiOpen, [aiOpen ? 'AI' : 'Inspector']]);
      expect(await state('s.leftTab')).toBe('pages');
    });

  it('brings back no sidebar over a list the author opened and closed during a one-panel zoom (#3008)', async () => {
    await open(1728);
    await page!.setViewportSize({ width: 900, height: 860 });
    await expect.poll(async () => (await layout()).sidebar).toBe(0);
    await page!.locator('.rail [data-rail="layers"]').click();
    expect(await state('[s.leftTab, s.dockOpen]')).toEqual(['layers', false]);
    await page!.locator('.rail [data-rail="layers"]').click();
    expect(await state('s.leftTab')).toBe(null);
    await page!.setViewportSize({ width: 1728, height: 860 });
    await page!.waitForTimeout(100);
    expect(await state('[s.leftTab, s.dockOpen, s.aiOpen]')).toEqual([null, false, false]);
  });

  /** The sidebar and right panel patches saved with the project since the last clear (#4051). */
  const tabSaves = () =>
    page!.evaluate<object[]>(
      `window.__saved.filter((p) => Object.hasOwn(p, 'leftTab') || Object.hasOwn(p, 'rightTab')).map((p) => Object.hasOwn(p, 'leftTab') ? { leftTab: p.leftTab ?? null, rightTab: p.rightTab } : { rightTab: p.rightTab })`
    );
  const mode = (name: 'Edit' | 'Preview') =>
    page!.getByRole('radiogroup', { name: 'Mode', exact: true }).getByRole('radio', { name, exact: true }).click();
  const settle = async (leftTab: string) => {
    await page!.evaluate(`window.__set({ leftTab: ${JSON.stringify(leftTab)} })`);
    await expect.poll(tabSaves).toContainEqual({ leftTab, rightTab: 'inspect' });
    await page!.evaluate('window.__saved.length = 0');
  };

  it('puts both side panels away in site Preview, rails kept, and Edit gives them back without saving either (#4051)', async () => {
    await open(1440);
    await settle('layers');
    await mode('Preview');
    await expect.poll(async () => (await layout()).sidebar).toBe(0);
    let l = await layout();
    expect([l.dock, l.ai]).toEqual([0, 0]);
    expect(l.rail).toContain('Inspector');
    expect(await page!.locator('.rail [data-rail="layers"]').isVisible()).toBe(true);
    expect(await page!.locator('.preview-pill').getByRole('button', { name: 'Back to editing' }).isVisible()).toBe(true);
    expect(await tabSaves()).toEqual([]);
    // A view chosen on the right rail while the sidebar is put away saves that view, and the sidebar's list as it was.
    await page!.locator('.rail-right [data-rail="styles"]').click();
    expect(await state('[s.leftTab, s.dockOpen, s.rightTab]')).toEqual([null, true, 'styles']);
    expect(await tabSaves()).toEqual([{ rightTab: 'styles' }]);
    await mode('Edit');
    await expect.poll(async () => (await layout()).sidebar).toBeGreaterThan(0);
    l = await layout();
    expect(l.dock).toBeGreaterThan(0);
    expect(await state('[s.leftTab, s.rightTab]')).toEqual(['layers', 'styles']);
    expect(await tabSaves()).toEqual([{ rightTab: 'styles' }]);
  });

  it('keeps the saved list when site Preview ends in a one-panel window, and gives it back as the window widens (#4051)', async () => {
    await open(1728);
    await settle('layers');
    await mode('Preview');
    await expect.poll(async () => (await layout()).sidebar).toBe(0);
    await page!.setViewportSize({ width: 900, height: 860 });
    await mode('Edit');
    await expect.poll(async () => (await layout()).dock).toBeGreaterThan(0);
    expect(await state('s.leftTab')).toBe(null);
    expect(await tabSaves()).toEqual([]);
    await page!.setViewportSize({ width: 1728, height: 860 });
    await expect.poll(() => state('s.leftTab')).toBe('layers');
  });

  it('is the right side’s one panel in the compact layout, sharing the window’s one slot with the sidebar', async () => {
    await open(900);
    // One panel shows at a time: the right panel, the sidebar giving way as the editor opened.
    let l = await layout();
    expect([l.sidebar, l.dock > 0, l.ai]).toEqual([0, true, 0]);
    // The sidebar asked for takes the right side's room.
    await page!.locator('.rail [data-rail="pages"]').click();
    l = await layout();
    expect([l.sidebar > 0, l.dock, l.ai, l.pressed]).toEqual([true, 0, 0, []]);
    // Opening the AI gives it the sidebar's room.
    await toggle().click();
    l = await layout();
    expect([l.sidebar, l.dock, l.ai > 0, l.canvas >= 440, l.aiRight]).toEqual([0, 0, true, true, 900 - 48]);
    expect(await state('s.leftTab')).toBe(null);
    // And the right panel brought forward takes the AI's place.
    await page!.locator('.rail-right [data-rail="inspect"]').click();
    l = await layout();
    expect([l.sidebar, l.dock > 0, l.ai, l.pressed]).toEqual([0, true, 0, ['Inspector']]);
  });

  it('lets the author type immediately after opening AI from the rail and leaves a deliberate focus move alone', async () => {
    await open(1440);
    await page!.evaluate(`(async () => {
      const providers = await window.builder.ai.providers();
      Object.assign(providers.find(p=>p.id==='local'), {configured:true, source:'stored', models:[{id:'test-model',label:'Test model'}]});
      window.__set({providers});
    })()`);
    await toggle().click();
    expect(errors).toEqual([]);
    await page!.getByRole('textbox', { name: 'Message', exact: true }).waitFor({ timeout: 2500 });
    await expect.poll(focused).toBe('Message');
    await page!.keyboard.type('Draft my opening');
    expect(await state('s.chatDrafts.c_1')).toBe('Draft my opening');
    await toggle().click();
    await page!.evaluate(`(async () => {
      document.querySelector('.rail-right [data-rail="ai"]').click();
      await Promise.resolve();
      document.querySelector('#editor-ai .chat-guide-trigger').focus();
    })()`);
    await page!.waitForTimeout(120);
    expect(await focused()).toBe('Chat guide');
  });

  it('moves focus to the AI heading from the rail with the focus ring only for a key press (#6141)', async () => {
    await open(1440);
    // With no provider connected the column has no message box, so its heading takes focus.
    const heading = () =>
      page!.evaluate<{ focused: boolean; outline: string }>(`(() => {
        const h = document.querySelector('#editor-ai .ai-column-title');
        const cs = getComputedStyle(h);
        return { focused: document.activeElement === h, outline: cs.outlineStyle === 'none' ? 'none' : cs.outlineWidth + ' ' + cs.outlineStyle };
      })()`);
    // A mouse click: focus moves, with no ring.
    await toggle().click();
    await expect.poll(() => heading()).toEqual({ focused: true, outline: 'none' });
    // A space typed next doesn't press the rail button again.
    await page!.keyboard.press('Space');
    expect(await state('s.aiOpen')).toBe(true);
    // Hidden, then opened with Enter on the focused rail button: the ring shows.
    await toggle().click();
    expect(await state('s.aiOpen')).toBe(false);
    await toggle().focus();
    await page!.keyboard.press('Enter');
    await expect.poll(() => heading()).toEqual({ focused: true, outline: '2px solid' });
    // And with Space, which presses the button as the key comes up.
    await toggle().click();
    expect(await state('s.aiOpen')).toBe(false);
    await toggle().focus();
    await page!.keyboard.press('Space');
    await expect.poll(() => heading()).toEqual({ focused: true, outline: '2px solid' });
    expect(errors).toEqual([]);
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
    expect(await rail.getAttribute('aria-description')).toBe('Working');
    expect(await rail.getAttribute('data-run')).toBe('working');
    expect(await rail.locator('.ai-run-mark').count()).toBe(1);
    await page!.evaluate(`window.__store.setState({ runStatus: 'awaiting-input' })`);
    // Nor does the bar grow one while a run works or waits.
    expect(await page!.locator('.toolbar').getByRole('button', { name: 'AI', exact: true }).count()).toBe(0);
    expect(await rail.getAttribute('aria-description')).toBe('Waiting for your answer');
    expect(await rail.locator('svg.ai-run-ask').count()).toBe(1);
    expect(await rail.getAttribute('aria-label')).toBe('AI');
    expect(await rail.getAttribute('aria-pressed')).toBe('false');
    // The run ends: the mark goes.
    await page!.evaluate(`window.__store.setState({ runStatus: null, activeRunId: null })`);
    expect(await rail.locator('.ai-run-mark, .ai-run-ask').count()).toBe(0);
    expect(await rail.getAttribute('aria-description')).toBeNull();
  });

  it('keeps a waiting question’s status whole at the column’s narrowest, beside every action (#6769)', async () => {
    await open(1440, { aiOpen: true });
    await page!.evaluate(
      `window.__store.setState({ runStatus: 'awaiting-input', runMode: 'edit', activeRunId: 'r1', runConversationId: 'c_1' })`
    );
    const status = page!.locator('#editor-ai .col-status');
    const words = status.locator('.col-status-words');
    await words.waitFor();
    // What a screen reader is told stays the whole sentence.
    expect(await status.locator('.sr-only').textContent()).toBe('Waiting for your answer');
    expect(await words.getAttribute('aria-hidden')).toBe('true');

    type Fit = { width: number; cut: boolean; actions: string[]; clear: boolean };
    const fit = () =>
      page!.evaluate(`(() => {
        const head = document.querySelector('#editor-ai .ai-column-head');
        const words = head.querySelector('.col-status-words');
        const edge = head.getBoundingClientRect().right;
        const buttons = [...head.querySelectorAll('button')];
        return {
          width: Math.round(head.getBoundingClientRect().width),
          cut: words.scrollWidth > words.clientWidth,
          actions: buttons
            .filter((b) => b.getBoundingClientRect().width >= 20 && b.getBoundingClientRect().right <= edge)
            .map((b) => b.getAttribute('aria-label')),
          // The words end before the first action starts.
          clear: words.getBoundingClientRect().right <= Math.min(...buttons.map((b) => b.getBoundingClientRect().left))
        };
      })()`) as Promise<Fit>;

    const ACTIONS = ['Chat guide', 'Working notes', 'AI settings'];
    for (const width of [300, 340]) {
      await page!.evaluate(`window.__store.setState({ rightWidth: ${width} })`);
      await expect.poll(async () => Math.abs((await fit()).width - width)).toBeLessThanOrEqual(1);
      expect(await fit()).toMatchObject({ cut: false, actions: ACTIONS, clear: true });
    }
    // A longer translation ends in an ellipsis inside its own room, and every action keeps its place.
    await page!.evaluate(`window.__store.setState({ rightWidth: 300 })`);
    await expect.poll(async () => Math.abs((await fit()).width - 300)).toBeLessThanOrEqual(1);
    await page!.evaluate(
      `document.querySelector('#editor-ai .col-status-words').textContent = 'Es wird auf deine Antwort gewartet, bevor es weitergeht'`
    );
    expect(await fit()).toMatchObject({ cut: true, actions: ACTIONS, clear: true });
    // Clipped where it ends, with the ellipsis: without both, the words would paint over the actions.
    expect(
      await page!.evaluate(`(() => {
        const style = getComputedStyle(document.querySelector('#editor-ai .col-status-words'));
        return [style.overflowX, style.textOverflow];
      })()`)
    ).toEqual(['hidden', 'ellipsis']);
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
      // A guest's chat runs on the host's AI (#3390): no way from it to this computer's AI settings.
      expect(await page!.locator('#editor-ai .ai-settings').count()).toBe(0);
      expect(await page!.locator('#editor-ai .chat-guide-trigger').count()).toBe(0);
    });
  it('steps the right panel aside for the SEO view, giving it its width with focus kept off the toolbar (#2899), and keeps it beside the writer (#5309)', async () => {
    await open(1728);
    const holder = (sel: string) => page!.evaluate<number>(`Math.round(document.querySelector('${sel}').getBoundingClientRect().right)`);
    // A dock control has focus as the SEO view comes in front: the panel steps aside, and focus goes to the view.
    await focusDock();
    await page!.evaluate(`window.__set({ leftTab: 'seo' })`);
    let l = await layout();
    expect([l.dock, l.ai, l.pressed]).toEqual([0, 0, []]);
    expect(await holder('.seo-view-holder')).toBe(1728 - 48);
    await expect.poll(() => page!.evaluate(`!!document.activeElement?.closest('.seo-view-holder')`)).toBe(true);
    expect(await page!.evaluate(`!!document.activeElement?.closest('.toolbar')`)).toBe(false);
    // Shift+Cmd+\ shows it there, on its view, and the Inspector says in a line that it has nothing to inspect.
    await page!.keyboard.press('Meta+Shift+Backslash');
    l = await layout();
    expect(l.dock).toBeGreaterThan(0);
    expect(l.pressed).toEqual(['Inspector']);
    expect(await state('[s.dockOpen, s.rightTab, s.workspace, s.aiOpen]')).toEqual([true, 'inspect', 'seo', false]);
    await expect.poll(() => page!.locator('#editor-dock .insp-workspace-note').innerText()).toBe('Nothing to inspect in the SEO view.');
    // Hidden again by the author, it stays hidden through the writer and after it.
    await page!.keyboard.press('Meta+Shift+Backslash');
    await page!.evaluate(`window.__set({ leftTab: 'posts' })`);
    await page!.evaluate(`window.__set({ leftTab: 'pages' })`);
    expect(await state('[s.dockOpen, s.workspace]')).toEqual([false, null]);
    // Shown on the page, it stays beside the writer, which edits the open entry's details in it (#5309), and after it.
    await page!.keyboard.press('Meta+Shift+Backslash');
    expect(await state('[s.dockOpen, s.rightTab]')).toEqual([true, 'inspect']);
    await page!.evaluate(`window.__set({ leftTab: 'posts' })`);
    l = await layout();
    expect(l.dock).toBeGreaterThan(0);
    expect(l.pressed).toEqual(['Inspector']);
    expect(await state('[s.dockOpen, s.dockSteppedAside, s.workspace]')).toEqual([true, false, 'posts']);
    expect(await holder('.post-writer-holder')).toBe(1728 - 48 - l.dock);
    await page!.evaluate(`window.__set({ leftTab: 'layers' })`);
    expect((await layout()).dock).toBeGreaterThan(0);
    expect((await layout()).pressed).toEqual(['Inspector']);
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

  it('owes no right panel once a one-panel window leaves a workspace for a list, so widening brings none back (#3008)', async () => {
    await open(1440);
    await page!.evaluate(`window.__set({ leftTab: 'seo' })`);
    expect((await layout()).dock).toBe(0);
    await page!.setViewportSize({ width: 800, height: 860 });
    // Layers asked for on the way out has the window's one slot.
    await page!.evaluate(`window.__set({ leftTab: 'layers' })`);
    expect(await state('[s.leftTab, s.workspace, s.dockOpen, s.dockSteppedAside]')).toEqual(['layers', null, false, false]);
    expect((await layout()).dock).toBe(0);
    await page!.setViewportSize({ width: 1440, height: 860 });
    await page!.waitForTimeout(100);
    expect(await state('[s.leftTab, s.dockOpen, s.aiOpen]')).toEqual(['layers', false, false]);
    expect((await layout()).pressed).toEqual([]);
  });

  it('explains edit reach, context and branches in the chat, preserves the draft and returns keyboard focus', async () => {
    await open(1180, { aiOpen: true });
    const trigger = page!.getByRole('button', { name: 'Chat guide' });
    const dialog = page!.getByRole('dialog', { name: 'Chat guide' });
    const panel = dialog.getByRole('tabpanel');
    await page!.evaluate(`window.__set({ chatDrafts: { c_1: 'Draft for a different audience' } })`);
    await trigger.press('Enter');
    await dialog.waitFor();
    expect(await panel.innerText()).toContain('read-only answer');
    expect(await panel.innerText()).toContain('Whole site');
    await dialog.getByRole('tab', { name: 'Editing' }).focus();
    await page!.keyboard.press('ArrowRight');
    expect(await panel.innerText()).toContain('Working notes');
    await page!.keyboard.press('ArrowRight');
    expect(await panel.innerText()).toContain('Hand off');
    expect(await panel.innerText()).toContain('Each uses one AI request.');
    expect(await panel.innerText()).toContain('each one you try edits a separate copy of the whole site');
    expect(await panel.innerText()).toContain('Switching branches also switches designs');
    expect(await panel.innerText()).toContain('click the parent name after From');
    expect(await panel.innerText()).toContain('Use applies all or part of a design to the canvas');
    expect(await panel.innerText()).toContain('More actions menu, Promote replaces the original design');
    await page!.keyboard.press('Escape');
    await expect.poll(focused).toBe('Chat guide');
    expect(await state('s.chatDrafts.c_1')).toBe('Draft for a different audience');
    await page!.evaluate(`(() => {
      const s = window.__store.getState();
      const state = s.snapshot.state;
      window.__store.setState({snapshot: {...s.snapshot, state: {...state, manifest: {...state.manifest, editingMode: 'content'}}}});
    })()`);
    await trigger.click();
    expect(await panel.innerText()).toContain('Content mode protects this design');
    expect(await panel.innerText()).not.toContain('Developer mode');
    await dialog.getByRole('tab', { name: 'Chats and branches' }).click();
    expect(await panel.innerText()).toContain('Unlock design editing');
    expect(await panel.innerText()).not.toContain('Promote');
    await page!.evaluate(
      `window.__set({snapshot: {...window.__store.getState().snapshot, readOnly: { reason: 'Open in another window.', canUnlock: true }}})`
    );
    await dialog.getByText('You can still ask questions').waitFor();
    expect(await dialog.innerText()).not.toContain('Choose what Edit can change');
    expect(await dialog.innerText()).toContain('Read a branch without switching designs');
  });

  it('leads from the AI column to the working notes it reads, in Site settings’ Project group (#2897)', async () => {
    await open(1440, { aiOpen: true });
    await page!.locator('#editor-ai').getByRole('button', { name: 'Working notes' }).click();
    expect(await state('[s.leftTab, s.workspace]')).toEqual(['site', 'site']);
    await expect.poll(focused).toBe('project-notes');
  });

  it('opens the AI assistant tab of App settings from the AI column’s gear, at the head’s end beside the notes (#3390)', async () => {
    await open(1440, { aiOpen: true });
    // A first run: no conversation yet and no key saved, so the conversation's own header isn't there.
    await page!.evaluate(
      `(() => { const s = window.__store.getState(); window.__store.setState({ conversation: null, providers: [{ id: 'openai', label: 'OpenAI', configured: false, source: null, storage: 'local-file', models: [] }], settings: { ...s.settings, ai: { ...s.settings.ai, provider: 'openai', models: { openai: 'gpt-a', anthropic: 'claude-a', local: '' } } } }); })()`
    );
    await page!.locator('#editor-ai').getByRole('button', { name: 'Connect a provider' }).waitFor();
    const gear = page!.locator('#editor-ai .ai-column-head').getByRole('button', { name: 'AI settings' });
    // The two stand together at the head's end, the gear last.
    const together = async () => {
      const [head, notes, box] = await Promise.all([
        page!.locator('#editor-ai .ai-column-head').boundingBox(),
        page!.locator('#editor-ai .ai-notes').boundingBox(),
        gear.boundingBox()
      ]);
      expect(box!.x - (notes!.x + notes!.width)).toBeGreaterThanOrEqual(0);
      expect(box!.x - (notes!.x + notes!.width)).toBeLessThanOrEqual(8);
      expect(head!.x + head!.width - (box!.x + box!.width)).toBeLessThanOrEqual(12);
    };
    await together();
    // The same with a run's state in words beside the name, in a narrower window.
    await page!.setViewportSize({ width: 1180, height: 860 });
    await page!.evaluate(
      `window.__store.setState({ runStatus: 'awaiting-input', runMode: 'edit', activeRunId: 'r1', runConversationId: 'c_1' })`
    );
    await page!.locator('#editor-ai .col-status').waitFor();
    await together();
    await page!.evaluate(`window.__store.setState({ runStatus: null, activeRunId: null })`);
    // Reached by Tab from the notes button, where its tooltip names it.
    await page!.locator('#editor-ai .ai-notes').focus();
    await page!.keyboard.press('Tab');
    await expect.poll(focused).toBe('AI settings');
    await expect.poll(() => page!.locator('.tip').allInnerTexts()).toEqual(['AI settings']);
    await page!.keyboard.press('Enter');
    expect(await state('s.modal')).toEqual({ kind: 'settings', tab: 'ai' });
    await expect
      .poll(() => page!.getByRole('dialog').getByRole('tab', { name: 'AI assistant' }).getAttribute('aria-selected'))
      .toBe('true');
    // Closed again, it hands focus back to the gear.
    await page!.keyboard.press('Escape');
    await expect.poll(() => state('s.modal')).toBeNull();
    await expect.poll(focused).toBe('AI settings');
  });
});

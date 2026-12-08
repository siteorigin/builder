/**
 * The real editor with one of its panels failing while it renders (#3887): the Inspector, a sidebar view, the canvas
 * or the AI chat shows its own way back in its own place, and the rest of the editor stays on screen and usable. Each
 * panel is made to fail by a line the bundle adds to the top of its component, read from `window.__throw`.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, normalizePath, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://panel-failure-editor.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

/** The panels the test can make fail: each component's file and its exported name. */
const PANELS: Record<string, string> = {
  Inspector: 'panels/Inspector.tsx',
  SiteStyles: 'panels/SiteStyles.tsx',
  LayersPanel: 'panels/LayersPanel.tsx',
  Canvas: 'panels/Canvas.tsx',
  Chat: 'panels/Chat.tsx'
};

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Editor } from ${renderer('Editor')};`,
  `import { setState, useStore } from ${renderer('store')};`,
  `import { cyclePane } from ${renderer('lib/pane-cycle')};`,
  'window.__cycle = cyclePane;',
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'window.__store = useStore;',
  'window.__set = (patch) => flushSync(() => setState(patch));',
  'const state = window.__project;',
  'flushSync(() => useStore.setState({',
  "  screen: 'editor', mode: 'edit', leftTab: 'pages', pageId: state.site.homePageId, selection: null, rightTab: 'inspect', dockOpen: !window.__aiOpen, aiOpen: !!window.__aiOpen,",
  "  settings: { ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} }, sendOnEnter: true }, developerMode: false }, providers: [], conversation: { id: 'c_1', title: 'New', createdAt: '2026-12-01T00:00:00.000Z', messages: [] },",
  "  snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [], recoveryNotes: [], history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }",
  '}));',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Editor)));"
].join('\n');

/** The preload bridge, on macOS: every call answers nothing, except what a panel needs to open at all. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  const keyless = ['openai', 'anthropic', 'local'].map((id) => ({ id, label: id, configured: false, source: null, storage: 'local-file', models: [] }));
  const ai = new Proxy({}, { get: (_, key) => (key === 'providers' ? async () => keyless : key === 'then' ? undefined : any('ai.' + String(key))) });
  // Site styles asks which build this is as it opens.
  const app = new Proxy({}, { get: (_, key) => (key === 'info' ? async () => ({ dev: false }) : key === 'then' ? undefined : any('app.' + String(key))) });
  // Site styles' font settings ask which OpenType features and axes a family has, and wait on the answer (nothing here).
  const project = new Proxy({}, { get: (_, key) => (key === 'fontTypography' ? async () => null : key === 'then' || typeof key === 'symbol' ? undefined : any('project.' + String(key))) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'ai' ? ai : key === 'app' ? app : key === 'project' ? project : key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(String(key))) });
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
        name: 'panel-failure-editor',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      },
      {
        name: 'panel-failure-throws',
        enforce: 'pre',
        transform(code, id) {
          const name = Object.keys(PANELS).find((n) => id.split('?')[0] === normalizePath(resolve('src/renderer/src', PANELS[n])));
          if (!name) return null;
          const head = `export function ${name}() {`;
          if (!code.includes(head)) throw new Error(`${name} is no longer declared as \`${head}\``);
          return code.replace(head, `${head}\n  if (window.__throw?.${name}) throw new Error('${name} broke while showing');`);
        }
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

describe.skipIf(!browserInstalled)('a panel of the real editor that fails while rendering (#3887)', { timeout: 120_000 }, () => {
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

  const open = async (broken: string[], opts: { aiOpen?: boolean } = {}) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 860 }, reducedMotion: 'reduce' });
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      if (path !== '/') return route.fulfill({ status: 404, body: '' });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body style="height:100vh;margin:0"><div id="root" style="height:100%"></div><script>${BRIDGE}window.__project = ${project}; window.__packs = ${packs}; window.__aiOpen = ${!!opts.aiOpen}; window.__throw = ${json(Object.fromEntries(broken.map((n) => [n, true])))};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('#editor-dock').waitFor({ state: 'attached' });
    return page;
  };

  const failure = (p: Page, name: string) => p.getByRole('region', { name: `${name} stopped working` });
  const mend = (p: Page, name: string) => p.evaluate(`delete window.__throw.${name}`);

  it('keeps the sidebar, the canvas and the toolbar when the Inspector fails, and builds it again on Try again', async () => {
    const p = await open(['Inspector']);
    const inspector = failure(p, 'Inspector');
    await inspector.waitFor();
    expect(await p.locator('#dock-panel-inspect').getByRole('region', { name: 'Inspector stopped working' }).count()).toBe(1);
    // The rest of the editor is still there and working: the Pages view, the canvas and the right rail.
    expect(await p.locator('#editor-sidebar .side-panel-view:not([hidden]) .panel-failure').count()).toBe(0);
    expect(await p.locator('#editor-sidebar .side-panel-view:not([hidden])').innerText()).toContain('Home');
    expect(await p.locator('.canvas-holder .panel-failure').count()).toBe(0);
    expect(await p.locator('.canvas-holder > *').count()).toBeGreaterThan(0);
    // The sidebar still answers its rail: Layers opens, built and working, beside the failed Inspector.
    await p.getByRole('toolbar', { name: 'Panels' }).getByRole('button', { name: 'Layers', exact: true }).click();
    await expect.poll(() => p.evaluate('window.__store.getState().leftTab')).toBe('layers');
    await expect
      .poll(() =>
        p.locator('#editor-sidebar .side-panel-view:not([hidden])').locator('[role="tree"], [role="treeitem"], [role="tab"]').count()
      )
      .toBeGreaterThan(0);
    expect(await p.locator('#editor-sidebar .panel-failure').count()).toBe(0);
    expect(await inspector.isVisible()).toBe(true);

    await mend(p, 'Inspector');
    await inspector.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => p.locator('#dock-panel-inspect .panel-failure').count()).toBe(0);
    expect((await p.locator('#dock-panel-inspect').innerText()).trim().length).toBeGreaterThan('Inspector'.length);
  });

  it('keeps Site styles’ failure to its own view, with the Inspector beside it working', async () => {
    const p = await open(['SiteStyles']);
    await p.evaluate("window.__set({ rightTab: 'styles' })");
    await failure(p, 'Site styles').waitFor();
    expect(await p.locator('#dock-panel-styles').getByRole('region', { name: 'Site styles stopped working' }).count()).toBe(1);
    await p.evaluate("window.__set({ rightTab: 'inspect' })");
    await expect.poll(() => p.locator('#dock-panel-inspect').isVisible()).toBe(true);
    expect(await p.locator('#dock-panel-inspect .panel-failure').count()).toBe(0);
    expect((await p.locator('#dock-panel-inspect').innerText()).trim().length).toBeGreaterThan('Inspector'.length);
    // A new project opening builds the failed view afresh, once it shows again (hidden, it is held as it was).
    await mend(p, 'SiteStyles');
    await p.evaluate("window.__set({ snapshot: { ...window.__store.getState().snapshot, workspaceKey: 'w2' } })");
    await p.evaluate("window.__set({ rightTab: 'styles' })");
    await expect.poll(() => p.locator('#dock-panel-styles .panel-failure').count()).toBe(0);
    expect((await p.locator('#dock-panel-styles').innerText()).trim().length).toBeGreaterThan('Site styles'.length);
  });

  it('shows the failure in the Layers view alone, and the other views still open', async () => {
    const p = await open(['LayersPanel']);
    await p.evaluate("window.__set({ leftTab: 'layers' })");
    await failure(p, 'Layers').waitFor();
    expect(await p.locator('#dock-panel-inspect .panel-failure').count()).toBe(0);
    await p.evaluate("window.__set({ leftTab: 'pages' })");
    await expect.poll(() => failure(p, 'Layers').isVisible()).toBe(false);
    expect(await p.locator('#editor-sidebar .side-panel-view:not([hidden])').innerText()).toContain('Home');
  });

  it('keeps the canvas’s failure to the canvas, in the canvas’s place, and F6 still reaches it', async () => {
    const p = await open(['Canvas']);
    await failure(p, 'Canvas').waitFor();
    expect(await p.locator('.canvas-holder').getByRole('region', { name: 'Canvas stopped working' }).count()).toBe(1);
    expect(await p.locator('#dock-panel-inspect .panel-failure').count()).toBe(0);
    expect(await p.locator('#editor-sidebar .side-panel-view:not([hidden])').innerText()).toContain('Home');
    // It takes the canvas's width between the sidebar and the dock, not just the width of its words.
    const [card, sidebar, dock] = await Promise.all(
      [failure(p, 'Canvas'), p.locator('#editor-sidebar'), p.locator('#editor-dock')].map((l) => l.boundingBox())
    );
    expect(card!.x).toBeGreaterThanOrEqual(sidebar!.x + sidebar!.width);
    expect(card!.x + card!.width).toBeGreaterThan(dock!.x - 40);
    // The keyboard's way between the panes stops at its way back.
    const reached: string[] = [];
    for (let i = 0; i < 6; i++) {
      await p.evaluate('window.__cycle(1)');
      reached.push(
        (await p.evaluate("document.activeElement.closest('.canvas-holder') ? document.activeElement.textContent : ''")) as string
      );
    }
    expect(reached.filter(Boolean)[0]).toContain('Technical details');
  });

  it('keeps the AI chat’s failure to its column, and a new project opening builds it afresh', async () => {
    const p = await open(['Chat'], { aiOpen: true });
    await failure(p, 'AI chat').waitFor();
    expect(await p.locator('#editor-ai').getByRole('region', { name: 'AI chat stopped working' }).count()).toBe(1);
    // The column's own head, with its way to the AI settings, is outside the failure.
    expect(await p.locator('#editor-ai .ai-settings').count()).toBe(1);
    expect(await p.locator('.canvas-holder .panel-failure').count()).toBe(0);

    await mend(p, 'Chat');
    await p.evaluate("window.__set({ snapshot: { ...window.__store.getState().snapshot, workspaceKey: 'w2' } })");
    await expect.poll(() => p.locator('#editor-ai .panel-failure').count()).toBe(0);
  });
});

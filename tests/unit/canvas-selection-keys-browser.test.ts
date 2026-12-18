/**
 * The keyboard reaches the selection on the Edit canvas (#4151), on the real Canvas and store in a real browser, under a
 * frame that speaks the bridge's protocol: with focus on the canvas itself (where F6 puts it), one Tab reaches the
 * selection's toolbar, which comes before the page's own links; the arrows move the selection as Layers lists it, the
 * outline and toolbar following; Preview leaves the page's keys alone; and focus handed to a selection a command has
 * just made waits on the canvas for that selection's toolbar.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Frame, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { linkableIndexes } from '@shared/archives';
import { codeTextDesc } from '@shared/model';
import type { ElementRef } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://canvas-selection-keys.test';
const PREVIEW = 'http://preview.canvas-selection-keys.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Canvas } from ${src('renderer/src/panels/Canvas')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { focusSelection } from ${src('renderer/src/lib/selection-focus')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'window.mount = (state, packs) => {',
  '  registerPacks(packs);',
  '  flushSync(() => useStore.setState({',
  `    screen: 'editor', mode: 'edit', zoom: 1, viewport: 900, runtime: { state: 'ready', url: ${JSON.stringify(PREVIEW)} }, pageId: state.site.homePageId,`,
  "    snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], conflicts: [], diagnostics: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }",
  '  }));',
  // Inside the editor's landmark, as Editor draws it, with a control of another pane to come from.
  "  const root = createRoot(document.getElementById('root'));",
  "  flushSync(() => root.render(h('div', { className: 'editor', style: { display: 'flex', height: '100%', width: '100%' } }, h('button', { id: 'elsewhere' }, 'Elsewhere'), h('div', { className: 'canvas-holder', style: { flex: 1, display: 'flex' } }, h(Canvas)))));",
  '};',
  'window.so = {',
  '  select: (ref) => flushSync(() => useStore.setState({ selection: ref })),',
  '  selection: () => useStore.getState().selection,',
  '  project: (state) => flushSync(() => useStore.setState({ snapshot: { ...useStore.getState().snapshot, state } })),',
  '  mode: (mode) => flushSync(() => useStore.setState({ mode })),',
  '  rightTab: (rightTab) => flushSync(() => useStore.setState({ rightTab })),',
  '  panel: () => useStore.getState().rightTab,',
  '  focusSelection: (ref) => void focusSelection(ref)',
  '};'
].join('\n');

/** The preload bridge: every call answers a promise of nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => (path === 'on' || path.endsWith('.on') ? () => {} : Promise.resolve(undefined))
  });
  window.builder = any('');
`;

/** The page in the frame: links of its own, and the editor's commands kept as the preview's bridge does. */
const PAGE = `<!doctype html><meta charset="utf-8"><title>Home</title><body><a href="#main" id="skip">Skip to content</a><a href="/about/">About</a><script>
  window.got = [];
  addEventListener('message', (e) => window.got.push(e.data));
  window.send = (type, payload) => parent.postMessage({ protocolVersion: 1, sessionId: window.name, navigationId: 'nav-1', revision: 1, type, payload }, '*');
</script></body>`;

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
        name: 'canvas-selection-keys',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The canvas did not bundle');
  return chunk.code;
}

type Command = { type: string; payload: Record<string, unknown> };
type Desc = Record<string, unknown>;
type So = {
  select(r: unknown): void;
  selection(): ElementRef | null;
  project(s: unknown): void;
  mode(m: string): void;
  rightTab(t: string): void;
  panel(): string;
  focusSelection(r: unknown): void;
};

describe.skipIf(!browserInstalled)('the keyboard and the canvas selection (#4151)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let frame: Frame;
  let errors: string[];
  let state: ReturnType<typeof createStarterState>;
  /** The top level as Layers lists it: the shared header's, the page's, then the shared footer's. */
  let top: ElementRef[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${PREVIEW}/**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE }));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root" style="height: 900px; display: flex"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    state = createStarterState('business', 'Keys', false);
    const home = state.pages[state.site.homePageId];
    const shell = (part: 'header' | 'footer') =>
      state.site.shell[part].rootIds.map((nodeId) => ({ owner: { kind: 'shell' as const, id: part }, instancePath: [], nodeId }));
    top = [
      ...shell('header'),
      ...home.rootIds.map((nodeId) => ({ owner: { kind: 'page' as const, id: home.id }, instancePath: [], nodeId })),
      ...shell('footer')
    ];
    await page.evaluate(([s, packs]) => (globalThis as unknown as { mount(s: unknown, p: unknown): void }).mount(s, packs), [
      state,
      listThemes()
    ] as unknown[]);
    await expect.poll(() => page.frames().some((f) => f.url().startsWith(PREVIEW + '/'))).toBe(true);
    frame = page.frames().find((f) => f.url().startsWith(PREVIEW + '/'))!;
    await frame.waitForFunction("typeof window.send === 'function'");
    await send('ready', { path: home.route, title: 'Home' });
    await page.locator('main.canvas[data-frame="ready"]').waitFor();
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const send = (type: string, payload: Record<string, unknown>) =>
    frame.evaluate(([t, p]) => (globalThis as unknown as { send(t: string, p: unknown): void }).send(t as string, p), [
      type,
      payload
    ] as const);
  const so = <K extends keyof So>(fn: K, arg?: unknown) =>
    page.evaluate(([f, a]) => (globalThis as unknown as { so: Record<string, (a: unknown) => unknown> }).so[f as string](a), [
      fn,
      arg
    ] as const) as Promise<ReturnType<So[K]>>;
  const tracks = async () => (await frame.evaluate<Command[]>('window.got')).filter((m) => m.type === 'track');
  /** Select `ref`, once the canvas has asked the page where it is. */
  const selectTracked = async (ref: ElementRef | null) => {
    const seen = (await tracks()).length;
    await so('select', ref);
    await expect.poll(async () => (await tracks()).length).toBeGreaterThan(seen);
  };
  /** Draw the selection where the page says it is: its outline and its toolbar. */
  const draw = async () => {
    const desc = (await tracks()).at(-1)!.payload.selected as Desc;
    await send('rects', {
      hovered: [],
      selected: [{ x: 20, y: 200, width: 500, height: 120 }],
      revealed: [],
      headers: [],
      hoveredDesc: null,
      selectedDesc: desc
    });
    await page.locator('.ov-chip[data-selection]:not([data-stale])').waitFor();
  };
  const selectDrawn = async (ref: ElementRef) => {
    await selectTracked(ref);
    await draw();
  };
  const canvas = () => page.locator('main.canvas');
  const focusCanvas = () => canvas().evaluate((el) => (el as unknown as { focus(): void }).focus());
  /** What has focus: the canvas, a control of the selection's toolbar (by its label), the page, or something else. */
  const focused = () =>
    page.evaluate<string>(`(() => {
      const a = document.activeElement;
      if (!a) return 'none';
      if (a.matches('main.canvas')) return 'canvas';
      if (a.closest('.ov-chip')) return 'toolbar:' + (a.getAttribute('aria-label') ?? a.textContent);
      if (a.tagName === 'IFRAME') return 'page';
      return a.id || a.tagName;
    })()`);

  it('reaches the selection’s toolbar from the canvas with one Tab, before the page’s own links', async () => {
    await selectDrawn(top[2]);
    expect(await canvas().getAttribute('data-keys')).toBe('selection');
    // In the order Tab takes, the toolbar comes before the page.
    expect(
      await page.evaluate<boolean>(
        `!!(document.querySelector('.ov-chip').compareDocumentPosition(document.querySelector('iframe[title="Website preview"]')) & Node.DOCUMENT_POSITION_FOLLOWING)`
      )
    ).toBe(true);
    await focusCanvas();
    await page.keyboard.press('Tab');
    expect(await focused()).toMatch(/^toolbar:/);
    // The toolbar's own keys still move along it.
    const first = await focused();
    await page.keyboard.press('ArrowRight');
    const moved = await focused();
    expect(moved).toMatch(/^toolbar:/);
    expect(moved).not.toBe(first);
    // Back on the canvas, Tab comes back to where along the toolbar it was left.
    await focusCanvas();
    await page.keyboard.press('Tab');
    expect(await focused()).toBe(moved);
    // On from the toolbar, the page.
    await page.keyboard.press('Tab');
    expect(await focused()).toBe('page');
  });

  it('moves the selection from the canvas with the arrows, as Layers lists it, keeping focus on the canvas', async () => {
    await selectDrawn(top[2]);
    // Site styles draws no selection: picked from the keyboard as by a click, the Inspector comes forward.
    await so('rightTab', 'styles');
    await focusCanvas();
    await page.keyboard.press('ArrowDown');
    expect(await so('selection')).toEqual(top[3]);
    expect(await so('panel')).toBe('inspect');
    // The canvas says so, and asks the page to show it.
    await expect
      .poll(() => page.locator('main.canvas p[role="status"]').allTextContents())
      .toEqual(expect.arrayContaining([expect.stringMatching(/ selected\.$/)]));
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    expect(await so('selection')).toEqual(top[1]);
    expect(await focused()).toBe('canvas');
    // Into a placed section, its first part, and out again.
    const placed = top.findIndex((r) => {
      const n = state.pages[state.site.homePageId].nodes[r.nodeId];
      return (
        r.owner.kind === 'page' &&
        n?.kind === 'instance' &&
        Object.keys(state.components[n.definitionId]?.parts ?? {}).some((p) => p !== 'root')
      );
    });
    expect(placed).toBeGreaterThanOrEqual(0);
    await so('select', top[placed]);
    await focusCanvas();
    await page.keyboard.press('ArrowRight');
    // Its first part, as Layers lists it.
    const placedNode = state.pages[state.site.homePageId].nodes[top[placed].nodeId];
    if (placedNode?.kind !== 'instance') throw new Error('not a placement');
    const [partId, part] = Object.entries(state.components[placedNode.definitionId].parts).find(([p, v]) => p !== 'root' && !!v)!;
    expect(await so('selection')).toEqual({ owner: top[placed].owner, instancePath: [top[placed].nodeId], nodeId: part!.nodeId, partId });
    await page.keyboard.press('ArrowLeft');
    expect(await so('selection')).toEqual(top[placed]);
    // Out of the top level goes nowhere; Escape is what lets it go.
    await page.keyboard.press('ArrowLeft');
    expect(await so('selection')).toEqual(top[placed]);
    // With nothing selected, ↓ starts at the first.
    await so('select', null);
    await focusCanvas();
    await page.keyboard.press('ArrowDown');
    expect(await so('selection')).toEqual(top[0]);
  });

  it('leaves Tab and the arrows to the page in Preview', async () => {
    await selectDrawn(top[2]);
    await so('mode', 'preview');
    await expect.poll(() => canvas().getAttribute('data-keys')).toBeNull();
    await focusCanvas();
    await page.keyboard.press('ArrowDown');
    expect(await so('selection')).toEqual(top[2]);
    await page.keyboard.press('Tab');
    expect(await focused()).not.toMatch(/^toolbar:/);
  });

  it('hands focus to a selection made elsewhere: the canvas at once, then its toolbar once it shows', async () => {
    await page.locator('#elsewhere').focus();
    await selectTracked(top[1]);
    // A toolbar still drawn for another selection is not the one focus waits for.
    await page.evaluate(
      `document.querySelector('.overlay-layer').insertAdjacentHTML('afterbegin', '<div class="ov-chip" data-stale data-selection="other"><button tabindex="0">Stale</button></div>')`
    );
    await so('focusSelection', top[1]);
    await expect.poll(focused).toBe('canvas');
    await page.waitForTimeout(100);
    expect(await focused()).toBe('canvas');
    await draw();
    await expect.poll(focused).toMatch(/^toolbar:/);
  });

  it('leaves focus where the author takes it while the toolbar is on its way', async () => {
    await selectTracked(top[1]);
    await so('focusSelection', top[1]);
    await expect.poll(focused).toBe('canvas');
    await page.locator('#elsewhere').focus();
    await page.waitForTimeout(100);
    // Given up for good: back on the canvas, the toolbar showing does not take focus from it.
    await focusCanvas();
    await draw();
    await page.waitForTimeout(200);
    expect(await focused()).toBe('canvas');
  });

  it('says where shared text will show while it is typed, with no side panel to say it (#6361)', async () => {
    const nodeId = state.site.shell.header.rootIds[0];
    const desc = codeTextDesc({ owner: { kind: 'shell', id: 'header' }, nodeId, prop: 'siteName', rich: false, label: 'Site name' });
    const reach = 'Shared header. Changes will show on Home, About and Contact.';
    await selectDrawn(top[0]);
    const chip = page.locator('.ov-chip');
    expect(await chip.locator('.scope').count()).toBe(0);
    await send('dblclick', { chain: [desc], bind: desc });
    await page.locator('.ov-chip.editing').waitFor();
    await expect.poll(() => chip.locator('.scope').innerText()).toBe('on 3 pages');
    expect(await chip.getAttribute('aria-description')).toContain(reach);
    const said = async () => (await page.locator('[role="status"]').allTextContents()).map((t) => t.trim());
    // Said once the page has opened the edit, not when it was asked to, and taken back when the edit ends.
    expect(await said()).not.toContain(reach);
    const begin = (await frame.evaluate<Command[]>('window.got')).find((m) => m.type === 'beginTextEdit')!;
    await send('textEditStarted', { editId: begin.payload.editId });
    await expect.poll(said).toContain(reach);
    await send('textCancel', { editId: begin.payload.editId });
    await expect.poll(said).not.toContain(reach);
  });

  it('gives the page’s link field the collections’ indexes with the pages (#6930)', async () => {
    const nodeId = state.site.shell.header.rootIds[0];
    const desc = codeTextDesc({ owner: { kind: 'shell', id: 'header' }, nodeId, prop: 'siteName', rich: false, label: 'Site name' });
    const next = applyOperations(state, [{ type: 'collection.create', collectionId: 'posts' }]).state;
    await so('project', next);
    await selectDrawn(top[0]);
    await send('dblclick', { chain: [desc], bind: desc });
    await page.locator('.ov-chip.editing').waitFor();
    const begin = (await frame.evaluate<Command[]>('window.got')).find((m) => m.type === 'beginTextEdit')!;
    const [index] = linkableIndexes(next);
    expect(begin.payload.pages).toContainEqual({ title: index.name, route: index.route, index: true });
  });

  it('says nothing of reach while a page’s own text is typed (#6361)', async () => {
    const home = state.pages[state.site.homePageId];
    const nodeId = home.rootIds[0];
    const desc = codeTextDesc({ owner: { kind: 'page', id: home.id }, nodeId, prop: 'heading', rich: false, label: 'Heading' });
    await selectDrawn(top[1]);
    await send('dblclick', { chain: [desc], bind: desc });
    await page.locator('.ov-chip.editing').waitFor();
    expect(await page.locator('.ov-chip .scope').count()).toBe(0);
    expect(await page.locator('.ov-chip').getAttribute('aria-description')).toBeNull();
  });
});

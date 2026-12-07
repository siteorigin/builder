/**
 * A canvas screenshot taken in a real browser (#4538): what lib/canvas-capture does between the drag and the message
 * once the page has said where it is scrolled. Something opening over the region while it is taken, or the canvas
 * moving under it, takes nothing; a capture still being kept when the selector stops waiting is attached once it is.
 * The canvas is a stand-in with the editor's own structure: a scroll view, the frame's wrap and its scaled box.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://canvas-capture.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { CAPTURE_WAIT_MS, captureRegion, isCapturingScreenshot, registerCanvasSurface, startRegionCapture } from ${src('renderer/src/lib/canvas-capture')};`,
  'window.waitMs = CAPTURE_WAIT_MS;',
  'window.openEditor = (state) => {',
  '  useStore.setState({',
  "    screen: 'editor',",
  "    snapshot: { workspaceKey: 'w#1', dir: '/project', state, revision: 1, history: { canUndo: false, canRedo: false, entries: [] } },",
  '    pageId: state.site.homePageId, viewport: 1280, settings: { ai: { enabled: true } },',
  "    conversation: { id: 'c_one', title: 'New conversation', createdAt: '2026-12-07T00:00:00.000Z', messages: [] }",
  '  });',
  '  registerCanvasSurface({',
  "    frame: () => document.querySelector('iframe'),",
  "    view: () => document.querySelector('.canvas-scroll').getBoundingClientRect(),",
  '    scroll: async () => ({ x: 0, y: 40 })',
  '  });',
  '  return startRegionCapture();',
  '};',
  // `during` runs as the selector goes, before the frames the capture waits for: what happens to the window meanwhile.
  'window.take = (drag, during) => {',
  "  window.outcome = 'pending';",
  '  captureRegion(drag, () => window[during]?.(), () => {}).then((r) => (window.outcome = r));',
  '};',
  'window.read = () => {',
  '  const s = useStore.getState();',
  '  return { open: !!s.regionCapture, shots: s.chatScreenshots, toasts: s.toasts.map((t) => t.text), outcome: window.outcome, sending: isCapturingScreenshot(), aiOpen: s.aiOpen };',
  '};',
  // The selector over the window, which the capture looks through to the page.
  "window.selectorOver = () => { const d = document.createElement('div'); d.className = 'region-capture'; document.body.append(d); };",
  // The author goes on to the Inspector.
  'window.toInspector = () => useStore.setState({ aiOpen: false });',
  // A dialog over the canvas (Settings, chosen from the application menu, say).
  "window.cover = () => { const d = document.createElement('div'); d.className = 'cover'; document.body.append(d); };",
  // A panel opening beside the canvas: the page's frame moves.
  "window.shift = () => { document.querySelector('.canvas-scroll').style.left = '160px'; };"
].join('\n');

/** The preload bridge: every call answers a promise of nothing, but a capture, which waits for the test to answer it. */
const BRIDGE = `
  window.calls = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      window.calls.push([path, args]);
      if (path === 'on') return () => {};
      if (path === 'ai.captureScreenshot') return new Promise((resolve) => (window.finish = resolve));
      return Promise.resolve(undefined);
    }
  });
  window.builder = any('');
`;

const PAGE = `<!doctype html><meta charset="utf-8"><style>
  body { margin: 0; }
  .canvas-scroll { position: fixed; left: 100px; top: 50px; width: 600px; height: 400px; overflow: hidden; }
  .frame-wrap { position: relative; }
  .frame-box { width: 1280px; height: 800px; transform: scale(0.5); transform-origin: 0 0; }
  iframe { display: block; width: 1280px; height: 800px; border: 0; }
  .region-capture { position: fixed; inset: 0; }
  .cover { position: fixed; inset: 0; z-index: 10; background: #fff; }
</style><body><div class="canvas-scroll"><div class="frame-wrap"><div class="frame-box"><iframe></iframe></div></div></div>
<script>${BRIDGE}</script><script src="/app.js"></script>`;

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
        name: 'canvas-capture',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The capture module did not bundle');
  return chunk.code;
}

type Read = {
  open: boolean;
  shots: Record<string, Array<{ id: string }>>;
  toasts: string[];
  outcome: boolean | 'pending';
  /** Whether a message sent now waits for a screenshot still being added. */
  sending: boolean;
  aiOpen: boolean;
};

const SHOT = {
  id: 's_abcdefgh',
  mediaType: 'image/png',
  width: 200,
  height: 100,
  viewport: { width: 1280, height: 800, breakpoint: 'desktop' },
  region: { x: 100, y: 140, width: 400, height: 200 },
  capturedAt: '2026-12-07T00:00:00.000Z'
};
/** A region over the page: the frame shows at 100,50 at half size, clipped to its 600 × 400 view. */
const DRAG = { x: 150, y: 100, width: 200, height: 100 };

describe.skipIf(!browserInstalled)('a canvas screenshot taken (#4538)', { timeout: 30_000 }, () => {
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

  /** The editor with the selector open over the canvas, its clock the test's when `clock`. */
  const open = async (clock = false) => {
    context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    if (clock) await page.clock.install();
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE })
    );
    await page.goto(`${SITE}/`);
    const state = createStarterState('blank', 'Capture', false) as unknown;
    expect(await page.evaluate((s) => (globalThis as unknown as { openEditor(s: unknown): boolean }).openEditor(s), state)).toBe(true);
    await page.evaluate(() => (globalThis as unknown as { selectorOver(): void }).selectorOver());
  };
  const take = (during?: 'cover' | 'shift') =>
    page.evaluate(([d, w]) => (globalThis as unknown as { take(d: unknown, w?: string): void }).take(d, w), [DRAG, during] as const);
  const read = () => page.evaluate(() => (globalThis as unknown as { read(): Read }).read());
  const asked = () =>
    page.evaluate(() => (globalThis as unknown as { calls: [string][] }).calls.filter((c) => c[0] === 'ai.captureScreenshot').length);
  const finish = (r: unknown) => page.evaluate((x) => (globalThis as unknown as { finish(x: unknown): void }).finish(x), r);

  it('attaches what was taken, and the selector goes', async () => {
    await open();
    await take();
    await expect.poll(asked).toBe(1);
    await finish({ ok: true, screenshot: SHOT });
    await expect.poll(async () => (await read()).outcome).toBe(true);
    expect(await read()).toMatchObject({ open: false, shots: { c_one: [{ id: SHOT.id }] }, sending: false, aiOpen: true });
  });

  it('takes nothing when something opens over the region, and closes the selector for it', async () => {
    await open();
    await take('cover');
    await expect.poll(async () => (await read()).outcome).toBe(false);
    expect(await asked()).toBe(0);
    expect(await read()).toMatchObject({ open: false, shots: {}, toasts: [expect.stringMatching(/opened over the page/)] });
  });

  it('takes nothing when the canvas moves meanwhile, and leaves the selector open to try again', async () => {
    await open();
    await take('shift');
    await expect.poll(async () => (await read()).outcome).toBe(false);
    expect(await asked()).toBe(0);
    expect(await read()).toMatchObject({ open: true, shots: {}, toasts: [expect.stringMatching(/canvas changed/)] });
  });

  it('stops waiting on a capture still being kept, and attaches it once it is', async () => {
    await open(true);
    await take();
    // The two frames the capture waits for.
    await page.clock.runFor(100);
    await expect.poll(asked).toBe(1);
    const waitMs = await page.evaluate(() => (globalThis as unknown as { waitMs: number }).waitMs);
    await page.clock.runFor(waitMs + 100);
    // The selector goes, but a message sent now still waits for it: it can't leave without it, or take it later.
    expect(await read()).toMatchObject({
      open: false,
      shots: {},
      toasts: [expect.stringMatching(/taking a while/)],
      outcome: 'pending',
      sending: true
    });
    await page.evaluate(() => (globalThis as unknown as { toInspector(): void }).toInspector());
    await finish({ ok: true, screenshot: SHOT });
    await expect.poll(async () => (await read()).outcome).toBe(true);
    // Added where it was asked, leaving the panels as the author has them now.
    expect(await read()).toMatchObject({ shots: { c_one: [SHOT] }, sending: false, aiOpen: false });
  });
});

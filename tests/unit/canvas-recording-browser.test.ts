/**
 * A canvas region recorded in a real browser (#4539): what lib/canvas-recording and the Pick frames sheet do between
 * the drag and the message. One frame is taken at a time; one that comes back after Stop is left out; Cancel, a
 * conversation changed, or the frames attached drop the recording and every URL of it; and the sheet steps, plays,
 * picks and attaches as the keyboard and the pointer ask. The canvas is a stand-in with the editor's own structure.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://canvas-recording.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { registerCanvasSurface, startRegionCapture, isCapturingScreenshot } from ${src('renderer/src/lib/canvas-capture')};`,
  `import { cancelRecording, recordedFrames, startRecording, stopRecording } from ${src('renderer/src/lib/canvas-recording')};`,
  `import { CanvasRecording } from ${src('renderer/src/components/CanvasRecording')};`,
  'window.openEditor = (state) => {',
  '  useStore.setState({',
  "    screen: 'editor', mode: 'preview',",
  "    snapshot: { workspaceKey: 'w#1', dir: '/project', state, revision: 1, history: { canUndo: false, canRedo: false, entries: [] } },",
  '    pageId: state.site.homePageId, viewport: 1280, settings: { ai: { enabled: true } },',
  "    conversation: { id: 'c_one', title: 'New conversation', createdAt: '2026-12-07T00:00:00.000Z', messages: [] }",
  '  });',
  '  registerCanvasSurface({',
  "    frame: () => document.querySelector('iframe'),",
  "    view: () => document.querySelector('.canvas-scroll').getBoundingClientRect(),",
  // The page scrolls on as it records: each answer is further down than the last.
  '    scroll: async () => ({ x: 0, y: (window.scrolled = (window.scrolled ?? 30) + 10) })',
  '  });',
  "  createRoot(document.getElementById('ui')).render(createElement(CanvasRecording));",
  '  return startRegionCapture();',
  '};',
  'window.record = (drag) => startRecording(drag);',
  'window.stop = () => stopRecording();',
  'window.cancel = () => cancelRecording();',
  "window.otherConversation = () => useStore.setState({ conversation: { id: 'c_two', title: 'Other', createdAt: '2026-12-07T00:00:00.000Z', messages: [] } });",
  'window.read = () => {',
  '  const s = useStore.getState();',
  '  return {',
  '    rec: s.canvasRecording, frames: recordedFrames().map((f) => f.at), shots: s.chatScreenshots, toasts: s.toasts.map((t) => t.text),',
  "    frameCalls: window.calls.filter((c) => c[0] === 'ai.captureFrame').length, keepCalls: window.calls.filter((c) => c[0] === 'ai.keepFrames').map((c) => c[1][0]),",
  "    created: window.created, revoked: window.revoked, live: window.live.size, chrome: document.documentElement.classList.contains('region-capturing'), sending: isCapturingScreenshot()",
  '  };',
  '};'
].join('\n');

/** The preload bridge: a frame and a keep wait for the test to answer them; every other call answers nothing. */
const BRIDGE = `
  window.calls = [];
  window.frames = [];
  window.created = 0;
  window.revoked = 0;
  window.live = new Set();
  const create = URL.createObjectURL.bind(URL);
  const revoke = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (b) => { window.created++; const u = create(b); window.live.add(u); return u; };
  URL.revokeObjectURL = (u) => { window.revoked++; window.live.delete(u); revoke(u); };
  const jpeg = () => new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  window.answerFrame = () => window.frames.shift()?.({ ok: true, data: jpeg(), thumb: jpeg(), width: 200, height: 100 });
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      window.calls.push([path, args]);
      if (path === 'on') return () => {};
      if (path === 'ai.captureFrame') return new Promise((resolve) => window.frames.push(resolve));
      if (path === 'ai.keepFrames') return new Promise((resolve) => (window.kept = resolve));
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
  #ui { position: fixed; left: 0; top: 480px; width: 1000px; }
  /* The sheet, below the canvas, where the pointer reaches it. */
  .overlay-backdrop { position: fixed; left: 0; top: 460px; width: 1000px; }
  /* Room before the first frame and between them: a pick is read from where each is drawn, not from the timeline's width. */
  .frame-timeline { display: flex; gap: 6px; width: 600px; height: 40px; padding-left: 120px; box-sizing: border-box; }
  .frame-thumb { flex: 1 1 0; height: 40px; }
  .frame-thumb img { display: none; }
</style><body><div class="canvas-scroll"><div class="frame-wrap"><div class="frame-box"><iframe></iframe></div></div></div><div id="ui"></div>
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
        name: 'canvas-recording',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The recording module did not bundle');
  return chunk.code;
}

type Read = {
  rec: { phase: string; frames: number; id: string } | null;
  frames: number[];
  shots: Record<string, Array<{ id: string }>>;
  toasts: string[];
  frameCalls: number;
  keepCalls: Array<{ recording: string; count: number; frames: Array<{ index: number; at: number; region: { y: number } }> }>;
  created: number;
  revoked: number;
  /** Object URLs made and not yet revoked. */
  live: number;
  chrome: boolean;
  sending: boolean;
};

/** A region over the page: the frame shows at 100,50 at half size, clipped to its 600 × 400 view. */
const DRAG = { x: 150, y: 100, width: 200, height: 100 };

describe.skipIf(!browserInstalled)('a canvas region recorded (#4539)', { timeout: 30_000 }, () => {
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

  /** Call one of the page's own functions (window.read, window.stop…). */
  const call = <T = unknown>(name: string) =>
    page.evaluate((n) => (globalThis as unknown as Record<string, () => unknown>)[n]() as T, name) as Promise<T>;
  /** The editor with the selector open, then the region dragged out with Record chosen. */
  const record = async () => {
    context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE })
    );
    await page.goto(`${SITE}/`);
    const state = createStarterState('blank', 'Recording', false) as unknown;
    expect(await page.evaluate((s) => (globalThis as unknown as { openEditor(s: unknown): boolean }).openEditor(s), state)).toBe(true);
    expect(await page.evaluate((d) => (globalThis as unknown as { record(d: unknown): Promise<boolean> }).record(d), DRAG)).toBe(true);
  };
  const read = () => call<Read>('read');
  const answerFrame = () => call('answerFrame');
  /** Answer `n` frames, each once it is asked for. */
  const takeFrames = async (n: number) => {
    for (let i = 1; i <= n; i++) {
      await expect.poll(async () => (await read()).frameCalls).toBe(i);
      await answerFrame();
    }
    await expect.poll(async () => (await read()).frames.length).toBe(n);
  };

  it('takes one frame at a time without the editor’s marks, and leaves out one that comes back after Stop', async () => {
    await record();
    await expect.poll(async () => (await read()).frameCalls).toBe(1);
    expect(await read()).toMatchObject({ rec: { phase: 'recording' }, chrome: true });
    // The next waits for the one being taken, however long it takes.
    await page.waitForTimeout(400);
    expect((await read()).frameCalls).toBe(1);
    await answerFrame();
    await expect.poll(async () => (await read()).frameCalls).toBe(2);
    await call('stop');
    await answerFrame();
    await page.waitForTimeout(300);
    const r = await read();
    expect(r).toMatchObject({ rec: { phase: 'picking', frames: 1 }, chrome: false, frameCalls: 2 });
    expect(r.frames).toEqual([0]);
    // The sheet shows it.
    await expect.poll(() => page.getByRole('dialog', { name: 'Pick frames' }).isVisible()).toBe(true);
  });

  it('drops the recording and every URL of it on Cancel', async () => {
    await record();
    await takeFrames(2);
    await call('cancel');
    const r = await read();
    expect(r).toMatchObject({ rec: null, frames: [], chrome: false });
    expect(r.created).toBe(4);
    expect(r.live).toBe(0);
  });

  it('is discarded when the conversation changes', async () => {
    await record();
    await takeFrames(1);
    await call('otherConversation');
    const r = await read();
    expect(r).toMatchObject({ rec: null, frames: [], toasts: [expect.stringMatching(/conversation changed/)] });
    expect(r.live).toBe(0);
  });

  it('lets a Send go and drops the recording when the conversation changes while the frames are kept', async () => {
    await record();
    await takeFrames(2);
    await call('stop');
    const sheet = page.getByRole('dialog', { name: 'Pick frames' });
    await expect.poll(() => sheet.isVisible()).toBe(true);
    await page.keyboard.press('Enter');
    await sheet.getByRole('button', { name: 'Attach 1 frame' }).click();
    await expect.poll(async () => (await read()).keepCalls.length).toBe(1);
    expect(await read()).toMatchObject({ rec: { phase: 'keeping' }, sending: true });
    // Picks hold while they are kept.
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    expect(await sheet.getByRole('status').textContent()).toMatch(/^1 of 4 selected/);
    await call('otherConversation');
    const r = await read();
    expect(r).toMatchObject({ rec: null, frames: [], sending: false, live: 0 });
    // What main kept afterwards is attached to nothing.
    await page.evaluate(() => (globalThis as unknown as { kept(r: unknown): void }).kept({ ok: true, screenshots: [] }));
    await page.waitForTimeout(100);
    expect(await read()).toMatchObject({ rec: null, shots: {}, sending: false });
  });

  it('steps, picks and attaches the frames picked in the sheet', async () => {
    await record();
    await takeFrames(12);
    await call('stop');
    const sheet = page.getByRole('dialog', { name: 'Pick frames' });
    await expect.poll(() => sheet.isVisible()).toBe(true);
    const timeline = sheet.getByRole('listbox', { name: 'Frames' });
    const position = () => sheet.getByText(/^Frame \d+ of 12/).textContent();
    const count = () => sheet.getByRole('status').textContent();
    const focused = () =>
      page.evaluate(
        () =>
          (
            globalThis as unknown as { document: { activeElement: { getAttribute(n: string): string | null } | null } }
          ).document.activeElement?.getAttribute('aria-label') ?? null
      );
    await expect.poll(focused).toBe('Frames');
    await page.keyboard.press('ArrowRight');
    expect(await position()).toMatch(/^Frame 2 of 12/);
    await page.keyboard.press('Shift+ArrowRight');
    expect(await position()).toMatch(/^Frame 12 of 12/);
    await page.keyboard.press('Home');
    expect(await position()).toMatch(/^Frame 1 of 12/);
    await page.keyboard.press('Enter');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    expect(await count()).toMatch(/^2 of 4 selected/);
    // Play from the first frame runs to the last at the recording's pace.
    await page.keyboard.press('Home');
    await page.keyboard.press(' ');
    await expect.poll(position, { timeout: 10_000 }).toMatch(/^Frame 12 of 12 at /);

    // A Shift-click range from the last picked frame takes only what the message has room for.
    const thumb = (i: number) => timeline.getByRole('option').nth(i);
    await thumb(3).click();
    expect(await count()).toMatch(/^3 of 4 selected/);
    await thumb(8).click({ modifiers: ['Shift'] });
    expect(await count()).toMatch(/^4 of 4 selected/);
    // Frames 1 and 12 picked by the keyboard, 4 by the click, then 5 from the range 4 to 9 before the cap.
    const selected = await timeline
      .getByRole('option', { selected: true })
      .evaluateAll((els) => els.map((el) => (el as unknown as { getAttribute(n: string): string }).getAttribute('aria-label')));
    expect(selected.map((l) => Number(/Frame (\d+)/.exec(l)![1]))).toEqual([1, 4, 5, 12]);

    // Pick evenly replaces the picks: every 5th of 12 frames is the 1st, 6th and 11th.
    await sheet.getByRole('button', { name: 'Pick evenly' }).click();
    await page.getByRole('menuitem', { name: 'Every 5th frame' }).click();
    expect(await count()).toMatch(/^3 of 4 selected/);

    await sheet.getByRole('button', { name: 'Attach 3 frames' }).click();
    await expect.poll(async () => (await read()).keepCalls.length).toBe(1);
    const asked = (await read()).keepCalls[0];
    expect(asked.count).toBe(12);
    expect(asked.frames.map((f) => f.index)).toEqual([1, 6, 11]);
    // Each frame names the region it shows: the page's answer for it, further down for each later frame.
    const ys = asked.frames.map((f) => f.region.y);
    expect(ys[0]).toBeLessThan(ys[1]);
    expect(ys[1]).toBeLessThan(ys[2]);
    expect((await read()).sending).toBe(true);
    await page.evaluate((recording) => {
      const shot = (id: string, index: number) => ({
        id,
        mediaType: 'image/jpeg',
        width: 200,
        height: 100,
        viewport: { width: 1280, height: 800, breakpoint: 'desktop' },
        region: { x: 100, y: 140, width: 400, height: 200 },
        capturedAt: '2026-12-08T00:00:00.000Z',
        frame: { recording, index, count: 12, at: 0, duration: 2000 }
      });
      (globalThis as unknown as { kept(r: unknown): void }).kept({
        ok: true,
        screenshots: [shot('s_aaaaaaaa', 1), shot('s_bbbbbbbb', 6), shot('s_cccccccc', 11)]
      });
    }, asked.recording);
    await expect.poll(async () => (await read()).rec).toBeNull();
    const r = await read();
    expect(r.shots.c_one.map((s) => s.id)).toEqual(['s_aaaaaaaa', 's_bbbbbbbb', 's_cccccccc']);
    expect(r).toMatchObject({ frames: [], sending: false });
    expect(r.live).toBe(0);
    expect(await sheet.count()).toBe(0);
  });
});

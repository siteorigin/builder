/**
 * The canvas shows how far a project's first page has got while it is on its way (#4403): a short bar and the phase,
 * over the outline and over the picture standing in for the page (the one kept from the last opening, #1766, or a new
 * project's starter page while its website tools are set up, #3832), from the preview starting to the page ready. It is
 * only a sign: it takes no pointer events, moves nothing, says nothing to screen readers, stands still with motion
 * reduced, and is gone in the commit the page is ready, or a card has something to say. The real Canvas, store and
 * styles run in a real browser, under a frame that speaks the bridge's protocol and a preload that hands out pictures.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Frame, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import type { KeptFrame, KeptPageInfo } from '@shared/kept-page';
import type { PreviewStartStep } from '@shared/preview-start';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://startup-progress.test';
const PREVIEW = 'http://preview.startup-progress.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Canvas } from ${src('renderer/src/panels/Canvas')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'window.mount = (state, packs, over) => {',
  '  registerPacks(packs);',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', mode: 'edit', zoom: 1, viewport: 900, pageId: state.site.homePageId, frameReady: false, previewIssue: null,",
  "    runtime: over.runtime ?? { state: 'idle' }, ...(over.store ?? {}),",
  "    snapshot: { workspaceKey: '/sites/acme#1', dir: '/sites/acme', state, assetUsage: {}, missingAssets: [], conflicts: [], diagnostics: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null, ...(over.snapshot ?? {}) }",
  '  }));',
  "  const root = createRoot(document.getElementById('stage'));",
  '  flushSync(() => root.render(h(Canvas)));',
  '};',
  'window.so = {',
  '  set: (p) => flushSync(() => useStore.setState(p)),',
  // Another opening, as App's openSnapshot puts it in place: its snapshot and runtime, the frame not ready, no page problem.
  '  reopen: (snapshot, runtime) => flushSync(() => useStore.setState((s) => ({ snapshot: { ...s.snapshot, ...snapshot }, runtime, frameReady: false, previewIssue: null })))',
  '};'
].join('\n');

/**
 * The preload bridge: the picture kept of the project and the starter's page, as the test sets them, made into PNGs
 * here and decoded by the canvas's own hooks; the perf bridge keeps the editor's marks. Every other call answers a
 * promise of nothing.
 */
const BRIDGE = `
  window.perfRecords = [];
  window.builderPerf = { send: (record) => window.perfRecords.push(record) };
  window.asked = [];
  window.pictures = { kept: null, starter: false, held: false, release: null };
  async function png(w, h) {
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext('2d');
    g.fillStyle = '#d33';
    g.fillRect(0, 0, w, h);
    return new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
  }
  const answers = {
    'projects.keptPicture': async (dir) => {
      window.asked.push({ kind: 'kept', dir });
      const k = window.pictures.kept;
      return k ? { token: k.token, bytes: await png(k.pixelWidth, k.pixelHeight), type: 'image/png' } : null;
    },
    'project.starterPicture': async (opening, frame) => {
      window.asked.push({ kind: 'starter', opening, frame });
      if (!window.pictures.starter) return null;
      // Held until the test lets it go: the setup's card shows until the picture arrives, however long that is.
      if (window.pictures.held) await new Promise((r) => (window.pictures.release = r));
      const w = Math.round(frame.width * frame.scale);
      const h = Math.round(frame.height * frame.scale);
      return { info: { ...frame, token: 's'.repeat(64), pixelWidth: w, pixelHeight: h }, bytes: await png(w, h), type: 'image/png' };
    }
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) =>
      path === 'on' || path.endsWith('.on') ? () => {} : answers[path] ? answers[path](...args) : (window.asked.push({ kind: path }), Promise.resolve(undefined))
  });
  window.builder = any('');
`;

/** The page in the frame: it keeps the editor's commands and sends reports as the preview's bridge does. */
const PAGE = `<!doctype html><meta charset="utf-8"><title>Home</title><body><script>
  window.got = [];
  addEventListener('message', (e) => window.got.push(e.data));
  window.send = (type, payload) => parent.postMessage({ protocolVersion: 1, sessionId: window.name, navigationId: 'nav-1', revision: 1, type, payload }, '*');
</script></body>`;

/** The editor's styles, in its cascade order (styles/index.css). */
const css = [
  '@layer tokens, reset, base, primitives, layout, components;',
  ...['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'styles/layout.css'],
  'components/EditorSkeleton.css',
  'panels/PreviewStatus.css',
  'panels/Canvas.css'
]
  .map((n) => (n.startsWith('@') ? n : readFileSync(resolve('src/renderer/src', n), 'utf8')))
  .join('\n');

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
        name: 'startup-progress',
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

type Box = { left: number; top: number; width: number; height: number };
type Shown = { phase: string | null; text: string | null } | null;
type Asked = { kind: string; dir?: string; opening?: string; frame?: KeptFrame };
/** The page's own globals, as the scripts handed to page.evaluate see them (this file compiles without the DOM). */
type Global = {
  mount(state: unknown, packs: unknown, over: unknown): void;
  so: { set(p: unknown): void; reopen(snapshot: unknown, runtime: unknown): void };
  asked: Asked[];
  pictures: { kept: KeptPageInfo | null; starter: boolean; held: boolean; release: (() => void) | null };
  perfRecords: { kind: string; name: string }[];
};

/** The progress as shown now: its phase and words, or null when there is none. */
const SHOWN = `(() => {
  const el = document.querySelector('[data-testid="startup-progress"]');
  return el ? { phase: el.getAttribute('data-phase'), text: el.textContent } : null;
})()`;
/** What the canvas's screen readers hear: every live region's words. */
const SPOKEN = `[...document.querySelectorAll('[role="status"], [role="alert"], [aria-live]')].map((n) => n.textContent)`;

describe.skipIf(!browserInstalled)('the progress over a project’s first page (#4403)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  let state: ReturnType<typeof createStarterState>;
  let home: { id: string; route: string; first: string };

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
    page.on('pageerror', (e) => errors.push(e.stack ?? e.message));
    await page.clock.install();
    await page.route(`${PREVIEW}/**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE }));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>html,body{margin:0}</style><style>${css}</style><body><div id="stage" style="position:absolute;left:0;top:0;width:1100px;height:800px;display:flex"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    state = createStarterState('business', 'Acme', false);
    const p = state.pages[state.site.homePageId];
    home = { id: p.id, route: p.route, first: p.rootIds[0] };
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const mount = (over: { runtime?: unknown; snapshot?: unknown; store?: unknown } = {}) =>
    page.evaluate(([s, packs, o]) => (globalThis as unknown as Global).mount(s, packs, o), [state, listThemes(), over] as unknown[]);
  const set = (p: unknown) => page.evaluate((x) => (globalThis as unknown as Global).so.set(x), p);
  const reopen = (snapshot: unknown, runtime: unknown) =>
    page.evaluate(([s, r]) => (globalThis as unknown as Global).so.reopen(s, r), [snapshot, runtime] as const);
  const steps = (...names: PreviewStartStep[]) => names.map((step, i) => ({ step, at: 1000 + i }));
  const shown = () => page.evaluate<Shown>(SHOWN);
  const rect = (sel: string) =>
    page.evaluate<Box | null>(
      `(() => { const r = document.querySelector(${JSON.stringify(sel)})?.getBoundingClientRect(); return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null; })()`
    );
  /** How much of the bar is filled, once it has eased to where it is going. */
  const filled = () =>
    page.evaluate<number>(`(async () => {
      const fill = document.querySelector('.startup-progress-fill');
      await Promise.all(fill.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished.catch(() => undefined)));
      return fill.getBoundingClientRect().width;
    })()`);
  const visible = (testId: string) => page.getByTestId(testId).isVisible();
  const asked = () => page.evaluate(() => (globalThis as unknown as Global).asked);
  /** The page's clock held still from now: only the test moves it (runFor), so no deadline passes on its own. */
  const pause = async () => page.clock.pauseAt((await page.evaluate<number>('Date.now()')) + 10);
  /** The frame showing the preview's page, once the canvas has given it one. */
  const frame = async (): Promise<Frame> => {
    await expect.poll(() => page.frames().some((f) => f.url().startsWith(PREVIEW + '/')), { timeout: 5_000 }).toBe(true);
    const f = page.frames().find((x) => x.url().startsWith(PREVIEW + '/'))!;
    await f.waitForFunction("typeof window.send === 'function'");
    return f;
  };
  const send = (f: Frame, type: string, payload: Record<string, unknown>) =>
    f.evaluate(([t, p]) => (globalThis as unknown as { send(t: string, p: unknown): void }).send(t as string, p), [type, payload] as const);
  const marks = (name: string) =>
    page.evaluate((n) => (globalThis as unknown as Global).perfRecords.filter((r) => r.kind === 'mark' && r.name === n).length, name);
  /** The frame the canvas draws the home page in, as it asks the main process to picture a starter's page at. */
  const frameAsked = async (): Promise<KeptFrame> => {
    await expect.poll(async () => (await asked()).some((a) => a.kind === 'starter'), { timeout: 5_000 }).toBe(true);
    return (await asked()).find((a) => a.kind === 'starter')!.frame!;
  };
  /** Whether a click where the progress is reaches what lies under it: a button put there, under it. */
  const clickReachesUnder = async () => {
    const at = await page.evaluate<{ x: number; y: number }>(`(() => {
      const r = document.querySelector('[data-testid="startup-progress"]').getBoundingClientRect();
      const b = document.createElement('button');
      b.id = 'under';
      b.style.cssText = 'position:fixed;z-index:1;opacity:0;left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px';
      window.clicks = 0;
      b.onclick = () => (window.clicks += 1);
      document.body.append(b);
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await page.mouse.click(at.x, at.y);
    const clicks = await page.evaluate<number>(`(() => { document.getElementById('under').remove(); return window.clicks ?? 0; })()`);
    return clicks === 1;
  };

  it('says the preview starting through every step its process reports, then the page opening, over the outline', async () => {
    // A preview not started yet, as an early start the opening has not taken over shows: no steps to go on.
    await mount({ runtime: { state: 'idle' } });
    expect(await page.getByTestId('canvas-skeleton').count()).toBe(1);
    expect(await shown()).toEqual({ phase: 'starting', text: 'Starting preview…' });
    expect(await page.locator('.startup-progress-track').isVisible()).toBe(true);
    expect(await page.locator('.startup-progress-label').isVisible()).toBe(true);
    const before = await filled();
    await set({ runtime: { state: 'starting', attempt: 1 } });
    expect(await shown()).toEqual({ phase: 'starting', text: 'Starting preview…' });
    // Each step moves the bar on, in the status bar's words: the steps pass too quickly to read, and name machinery.
    await set({ runtime: { state: 'starting', attempt: 1, steps: steps('process') } });
    expect(await shown()).toEqual({ phase: 'process', text: 'Starting preview…' });
    const process = await filled();
    await set({ runtime: { state: 'starting', attempt: 1, steps: steps('process', 'loading') } });
    expect(await shown()).toEqual({ phase: 'loading', text: 'Starting preview…' });
    const loading = await filled();
    expect(process).toBeGreaterThan(before);
    expect(loading).toBeGreaterThan(process);
    // The preview running and the page given to the frame: the page opening, until it is ready.
    await set({ runtime: { state: 'ready', url: PREVIEW } });
    const f = await frame();
    expect(await shown()).toEqual({ phase: 'opening', text: 'Opening page…' });
    expect(await filled()).toBeGreaterThan(loading);
    // Every change to the canvas from here, as it lands: the progress is never there with the page ready.
    await page.evaluate(`(() => {
      window.seen = [];
      new MutationObserver(() => window.seen.push({
        ready: document.querySelector('main.canvas')?.getAttribute('data-frame') === 'ready',
        progress: !!document.querySelector('[data-testid="startup-progress"]'),
        leaving: !!document.querySelector('.canvas-skeleton.leaving')
      })).observe(document.getElementById('stage'), { subtree: true, childList: true, attributes: true });
    })()`);
    await send(f, 'ready', { path: home.route, title: 'Home' });
    await page.locator('main.canvas[data-frame="ready"]').waitFor();
    const seen = await page.evaluate<{ ready: boolean; progress: boolean; leaving: boolean }[]>('window.seen');
    expect(seen.filter((s) => s.ready && s.progress)).toEqual([]);
    // Gone in the commit the page is ready, while the outline lifts off it.
    expect(seen.find((s) => s.ready)).toEqual({ ready: true, progress: false, leaving: true });
  });

  it('sits over the page’s top-left corner in the strip above it, at Fit and at a set zoom, keeping its words', async () => {
    await mount({ runtime: { state: 'starting', attempt: 1, steps: steps('process', 'loading', 'creating', 'listening', 'first-page') } });
    for (const [zoom, viewport] of [
      ['fit', 1280],
      ['fit', 390],
      [0.75, 900],
      [0.5, 390]
    ] as const) {
      await set({ zoom, viewport });
      const sheet = (await rect('.sk-page'))!;
      const bar = (await rect('[data-testid="startup-progress"]'))!;
      expect(Math.abs(bar.left - sheet.left)).toBeLessThanOrEqual(1);
      // In the strip: clear of the page below it, and inside the page's width.
      expect(bar.top + bar.height).toBeLessThanOrEqual(sheet.top);
      expect(bar.left + bar.width).toBeLessThanOrEqual(sheet.left + sheet.width + 1);
      // Over a narrow page the bar shortens before the phase's words are cut to nothing.
      expect((await rect('.startup-progress-label'))!.width).toBeGreaterThan(60);
      expect((await rect('.startup-progress-track'))!.width).toBeGreaterThanOrEqual(24);
    }
    // A canvas narrower than the progress's least room (a large App Zoom beside the panels): it stops at the canvas's edge.
    await page.evaluate(`document.getElementById('stage').style.width = '140px'`);
    await expect.poll(async () => (await rect('main.canvas'))!.width, { timeout: 5_000 }).toBe(140);
    const bar = (await rect('[data-testid="startup-progress"]'))!;
    expect(bar.left + bar.width).toBeLessThanOrEqual(140);
  });

  it('keeps its bar at full length and its words whole where the strip has room', async () => {
    // The row is sized by its content: a track with no width of its own gave it nothing, so the bar started at its least
    // and the words lost their last letter to the ellipsis.
    await mount({ runtime: { state: 'starting', attempt: 1, steps: steps('process') } });
    expect((await rect('.startup-progress-track'))!.width).toBe(64);
    const label = await page.evaluate<{ scroll: number; client: number }>(
      `(() => { const l = document.querySelector('.startup-progress-label'); return { scroll: l.scrollWidth, client: l.clientWidth }; })()`
    );
    expect(label.scroll).toBeLessThanOrEqual(label.client);
  });

  it('shows once the opening has waited long enough to be worth a sign, while the pointer says nothing can be picked', async () => {
    const shownNow = () =>
      page.evaluate<boolean>(`document.querySelector('[data-testid="startup-progress"]')?.classList.contains('shown') ?? false`);
    // A project opened again with its preview running is ready in about half a second: nothing flashes up for it.
    await mount({ runtime: { state: 'starting', attempt: 1 } });
    expect(await shown()).toEqual({ phase: 'starting', text: 'Starting preview…' });
    expect(await shownNow()).toBe(false);
    await expect.poll(shownNow, { timeout: 3_000 }).toBe(true);
    expect(await page.evaluate<string>(`getComputedStyle(document.querySelector('.canvas-scroll')).cursor`)).toBe('progress');
    // The page ready: the pointer is the canvas's own again.
    await set({ runtime: { state: 'ready', url: PREVIEW } });
    await send(await frame(), 'ready', { path: home.route, title: 'Home' });
    await page.locator('main.canvas[data-frame="ready"]').waitFor();
    expect(await page.evaluate<string>(`getComputedStyle(document.querySelector('.canvas-scroll')).cursor`)).not.toBe('progress');
  });

  it('shows at once over the starter’s page when the wait has already run past its card', async () => {
    await page.evaluate(() => void Object.assign((globalThis as unknown as Global).pictures, { starter: true, held: true }));
    await mount({
      runtime: { state: 'preparing', message: 'Installing the website tools…' },
      snapshot: { starterPage: { pageId: home.id, route: home.route } }
    });
    await expect.poll(async () => (await asked()).some((a) => a.kind === 'starter'), { timeout: 5_000 }).toBe(true);
    expect(await visible('preview-preparing')).toBe(true);
    await page.waitForTimeout(800);
    await page.evaluate(() => (globalThis as unknown as Global).pictures.release!());
    await page.getByTestId('kept-page').waitFor();
    expect(await page.evaluate<boolean>(`document.querySelector('[data-testid="startup-progress"]').classList.contains('shown')`)).toBe(
      true
    );
  });

  it('takes no clicks, says nothing to screen readers, and stands still with motion reduced', async () => {
    await mount({ runtime: { state: 'starting', attempt: 1, steps: steps('process') } });
    const facts = () =>
      page.evaluate(`(() => {
        const el = document.querySelector('[data-testid="startup-progress"]');
        const after = getComputedStyle(el.querySelector('.startup-progress-fill'), '::after');
        return {
          hidden: el.getAttribute('aria-hidden'),
          pointer: getComputedStyle(el).pointerEvents,
          speaks: el.matches('[role], [aria-live], [tabindex]') || el.querySelectorAll('[role], [aria-live], [tabindex], button, a, input').length > 0,
          sheen: after.content === 'none' ? null : after.animationName,
          moving: el.getAnimations({ subtree: true }).length
        };
      })()`);
    expect(await facts()).toEqual({ hidden: 'true', pointer: 'none', speaks: false, sheen: 'startup-progress-sheen', moving: 1 });
    expect(await clickReachesUnder()).toBe(true);
    // A step moving on is heard nowhere new: the status bar and the opening's announcement say the wait.
    const spoken = await page.evaluate<string[]>(SPOKEN);
    await set({ runtime: { state: 'starting', attempt: 1, steps: steps('process', 'loading') } });
    expect((await shown())?.phase).toBe('loading');
    expect(await page.evaluate<string[]>(SPOKEN)).toEqual(spoken);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await facts()).toEqual({ hidden: 'true', pointer: 'none', speaks: false, sheen: null, moving: 0 });
    expect(await clickReachesUnder()).toBe(true);
    // It says the phase where the outline's own caption would have said the preview is loading: never both.
    expect(await page.locator('.sk-caption').count()).toBe(0);
    expect(await shown()).toEqual({ phase: 'loading', text: 'Starting preview…' });
  });

  it('stands over the picture kept of the page through its first screen, with the picture’s marks as they were', async () => {
    // Somewhere the outline's formula would not put the page: the progress follows the frame, as measured.
    await page.addStyleTag({ content: '.canvas-scroll { padding-left: 160px; }' });
    // The frame the page is drawn in, as the canvas asks a starter's page to be pictured at; then the project opened
    // again with its page kept at that frame.
    await mount({ runtime: { state: 'starting' }, snapshot: { starterPage: { pageId: home.id, route: home.route } } });
    const at = await frameAsked();
    const kept: KeptPageInfo = {
      ...at,
      token: 'k'.repeat(64),
      pixelWidth: Math.round(at.width * at.scale),
      pixelHeight: Math.round(at.height * at.scale)
    };
    await page.evaluate((k) => void ((globalThis as unknown as Global).pictures.kept = k), kept);
    expect(await marks('canvas.keptPageShown')).toBe(0);
    await reopen({ workspaceKey: '/sites/acme#2', starterPage: null, keptPage: kept }, { state: 'starting' });
    await page.getByTestId('kept-page').waitFor();
    expect(await marks('canvas.keptPageShown')).toBe(1);
    expect(await shown()).toEqual({ phase: 'starting', text: 'Starting preview…' });
    // At the frame's own corner, measured: not where the outline's page would be.
    const box = (await rect('.frame-box'))!;
    const bar = (await rect('[data-testid="startup-progress"]'))!;
    expect(Math.abs(box.left - (1100 - 900) / 2)).toBeGreaterThan(20);
    expect(Math.abs(bar.left - box.left)).toBeLessThanOrEqual(1);
    expect(bar.top + bar.height).toBeLessThanOrEqual(box.top);
    expect(await clickReachesUnder()).toBe(true);
    // Nothing under it is laid out for it: the frame, the picture and their wrap are where they are without it.
    const boxes = () =>
      page.evaluate<string>(
        `JSON.stringify(['.frame-box', '.kept-page', '.frame-wrap'].map((s) => document.querySelector(s).getBoundingClientRect()))`
      );
    const withIt = await boxes();
    await page.evaluate(`document.querySelector('[data-testid="startup-progress"]').style.display = 'none'`);
    expect(await boxes()).toBe(withIt);
    await page.evaluate(`document.querySelector('[data-testid="startup-progress"]').style.display = ''`);

    await set({ runtime: { state: 'ready', url: PREVIEW } });
    const f = await frame();
    // Under the picture the page opening is still the preview starting, as the status bar says until the page takes over.
    expect(await shown()).toEqual({ phase: 'opening', text: 'Starting preview…' });
    expect(await marks('canvas.ready')).toBe(0);
    const held = { frame: await rect('.frame-box'), page: await rect('iframe[title="Website preview"]') };
    // From here no deadline passes on its own: only the page's first screen ends the wait under the picture.
    await pause();
    // The page says it is ready under the picture: the canvas marks it ready as always, and holds the picture (and the
    // progress) until its first screen is drawn.
    await send(f, 'ready', { path: home.route, title: 'Home' });
    await expect.poll(() => f.evaluate<boolean>("window.got.some((m) => m.type === 'firstScreen')"), { timeout: 5_000 }).toBe(true);
    expect(await marks('canvas.ready')).toBe(1);
    expect(await shown()).toEqual({ phase: 'opening', text: 'Starting preview…' });
    expect(await page.getByTestId('kept-page').count()).toBe(1);
    expect(await page.getByTestId('canvas-skeleton').count()).toBe(0);
    expect(await page.locator('main.canvas[data-frame="ready"]').count()).toBe(0);
    await send(f, 'firstScreen', {});
    await page.locator('main.canvas[data-frame="ready"]').waitFor();
    expect(await shown()).toBeNull();
    expect(await page.getByTestId('kept-page').count()).toBe(0);
    // The page takes the picture's place where it was, with the progress gone: nothing moved for it.
    expect({ frame: await rect('.frame-box'), page: await rect('iframe[title="Website preview"]') }).toEqual(held);
    expect(await marks('canvas.keptPageShown')).toBe(1);
    expect(await marks('canvas.ready')).toBe(1);
  });

  it.each([
    [700, 1],
    [320, 0.5]
  ] as const)(
    'leaves the frame’s width label its end of the strip, or takes it when both cannot fit (%i px at %s)',
    async (viewport, zoom) => {
      await page.evaluate(() => void ((globalThis as unknown as Global).pictures.starter = true));
      await mount({
        runtime: { state: 'starting', attempt: 1, steps: steps('process', 'loading', 'creating', 'listening', 'first-page') },
        snapshot: { starterPage: { pageId: home.id, route: home.route } },
        store: { viewport, zoom }
      });
      await page.getByTestId('kept-page').waitFor();
      const bar = (await rect('[data-testid="startup-progress"]'))!;
      const label = await rect('.frame-width-label:not(.measure):not(.gone)');
      // A page wide enough has room for both; one too narrow for both leaves the strip to the progress.
      expect(!!label).toBe(zoom === 1);
      if (label) expect(bar.left + bar.width).toBeLessThanOrEqual(label.left);
      expect((await rect('.startup-progress-label'))!.width).toBeGreaterThan(60);
    }
  );

  it('says a new project’s website tools are being set up once its starter’s page stands in, not before', async () => {
    await page.evaluate(() => void Object.assign((globalThis as unknown as Global).pictures, { starter: true, held: true }));
    await mount({
      runtime: { state: 'preparing', message: 'Installing the website tools…' },
      snapshot: { starterPage: { pageId: home.id, route: home.route } }
    });
    // Until the starter's page is pictured, the setup has its card.
    await expect.poll(async () => (await asked()).some((a) => a.kind === 'starter'), { timeout: 5_000 }).toBe(true);
    expect(await shown()).toBeNull();
    expect(await visible('preview-preparing')).toBe(true);
    await page.evaluate(() => (globalThis as unknown as Global).pictures.release!());
    await page.getByTestId('kept-page').waitFor();
    expect(await shown()).toEqual({ phase: 'setup', text: 'Setting up website tools…' });
    expect(await page.getByTestId('preview-preparing').count()).toBe(0);
    // An element selected that the picture was not taken with: the picture cannot stand in, and the setup has its card.
    await set({ selection: { owner: { kind: 'page', id: home.id }, instancePath: [], nodeId: home.first } });
    expect(await page.getByTestId('kept-page').count()).toBe(0);
    expect(await shown()).toBeNull();
    expect(await visible('preview-preparing')).toBe(true);
    await set({ selection: null });
    await page.getByTestId('kept-page').waitFor();
    expect((await shown())?.phase).toBe('setup');
    await set({ runtime: { state: 'starting', attempt: 1, steps: steps('process', 'natives') } });
    expect(await shown()).toEqual({ phase: 'natives', text: 'Starting preview…' });
  });

  it('gives way to the card once a start runs long, timed for each opening on its own', async () => {
    await pause();
    await mount({ runtime: { state: 'starting', attempt: 1, steps: steps('process') } });
    await page.clock.runFor(14_800);
    expect((await shown())?.phase).toBe('process');
    // Another project opened just before the last one's start would have run long, its early start not taken over yet.
    await reopen({ workspaceKey: '/sites/harbour#1', dir: '/sites/harbour' }, { state: 'idle' });
    expect(await shown()).toEqual({ phase: 'starting', text: 'Starting preview…' });
    await page.clock.runFor(5_000);
    expect(await shown()).toEqual({ phase: 'starting', text: 'Starting preview…' });
    // Its own start taken over is the same wait, timed from its opening, not from the takeover.
    await set({ runtime: { state: 'starting', attempt: 7, steps: steps('process', 'loading') } });
    await page.clock.runFor(9_800);
    expect((await shown())?.phase).toBe('loading');
    await page.clock.runFor(400);
    expect(await shown()).toBeNull();
    expect(await visible('preview-starting')).toBe(true);
  });

  it('gives way to the card for a stop or a preview that cannot run, and comes back for a start tried again', async () => {
    await mount({ runtime: { state: 'starting', attempt: 1, steps: steps('process') } });
    expect((await shown())?.phase).toBe('process');
    await set({ runtime: { state: 'error', message: 'Vite could not start.' } });
    expect(await shown()).toBeNull();
    expect(await visible('preview-stopped')).toBe(true);
    await page.getByTestId('preview-stopped').getByRole('button', { name: 'Try again' }).click();
    expect((await asked()).filter((a) => a.kind === 'project.retryPreview')).toHaveLength(1);
    await set({ runtime: { state: 'starting', attempt: 2 } });
    expect(await shown()).toEqual({ phase: 'starting', text: 'Starting preview…' });
    await set({ runtime: { state: 'unavailable', message: 'This folder cannot be previewed.' } });
    expect(await shown()).toBeNull();
    expect(await visible('preview-unavailable')).toBe(true);
  });

  it('is gone for a page that failed to open, and while it is loaded again', async () => {
    await mount({ runtime: { state: 'ready', url: PREVIEW } });
    await frame();
    expect((await shown())?.phase).toBe('opening');
    await set({ previewIssue: 'This page couldn’t be previewed.' });
    expect(await shown()).toBeNull();
    await page
      .getByRole('group', { name: 'Page problem' })
      .getByRole('button', { name: /Try again/ })
      .click();
    await expect.poll(() => page.evaluate<string[]>(SPOKEN), { timeout: 5_000 }).toContain('Reloading the page…');
    // The problem gone while the page loads again: still the retry's wait, not the first page's.
    await set({ previewIssue: null });
    expect(await shown()).toBeNull();
  });

  it('is never shown over a project followed from another computer, whose preview is the host’s', async () => {
    await mount({ runtime: { state: 'starting', attempt: 1, steps: steps('process') }, snapshot: { workspaceKey: 'remote:host-1' } });
    expect(await shown()).toBeNull();
    await set({ runtime: { state: 'ready', url: PREVIEW } });
    await frame();
    expect(await shown()).toBeNull();
  });
});

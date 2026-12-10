/**
 * Opening a recent project from Welcome goes straight to one loading screen: the editor's outline shows in the frame
 * the card is clicked, before the main process has even been asked, and stays until the project arrives. A trust
 * prompt or a failure brings Welcome back as it was, focus included; a menu command chosen meanwhile waits for the
 * screen that follows. On the canvas, a fast start leaves the outline in place, while the waits that have something to
 * say keep their cards. The real App, Welcome and preview status run in a real browser, over a stand-in for the preload.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());

/** The page's own globals, as the scripts handed to page.evaluate see them (this file compiles without the DOM). */
type Node = {
  textContent: string | null;
  isConnected: boolean;
  inert?: boolean;
  offsetParent: unknown;
  focus(): void;
  click(): void;
  closest(s: string): Node | null;
};
type Dom = {
  document: { querySelector(s: string): Node | null; querySelectorAll(s: string): Iterable<Node>; activeElement: Node | null };
  requestAnimationFrame(cb: () => void): void;
  calls: unknown[];
  main: { send(c: string, p: unknown): void; answerOpen(r: unknown): void };
  so: Record<string, (...x: unknown[]) => unknown>;
  region: Node | null;
};
const SITE = 'http://open-outline.test';
/** The fake clock's frame: a frame is always due within one. */
const FRAME_MS = 16;
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { App, openSnapshot } from ${renderer('App')};`,
  `import { PreviewStatus, useSlowWait } from ${renderer('panels/PreviewStatus')};`,
  `import { getState, setState } from ${renderer('store')};`,
  "createRoot(document.getElementById('root')).render(h(App));",
  // The canvas's preview status on its own, as Canvas renders it, and the slow-wait timer it reads.
  'let showStatus;',
  'function Status() {',
  "  const [props, set] = useState({ runtime: { state: 'starting' }, outlined: false, slow: null });",
  '  showStatus = set;',
  '  const slow = useSlowWait(props.runtime);',
  "  return h('div', { id: 'status', 'data-slow': String(slow) }, h(PreviewStatus, { runtime: props.runtime, outlined: props.outlined, slow: props.slow ?? slow }));",
  '}',
  "createRoot(document.getElementById('status-root')).render(h(Status));",
  'window.so = {',
  "  packsReady: () => setState({ packs: { ready: true, refused: [], userDir: '', devDirs: [] } }),",
  '  opening: () => getState().openingProject,',
  '  modal: () => getState().modal,',
  '  set: (p) => setState(p),',
  '  layout: () => { const s = getState(); return { leftTab: s.leftTab, leftWidth: s.leftWidth, rightWidth: s.rightWidth, viewport: s.viewport, zoom: s.zoom }; },',
  '  dock: () => { const s = getState(); return { workspace: s.workspace, dockOpen: s.dockOpen, dockSteppedAside: s.dockSteppedAside, dockAwaitsPick: s.dockAwaitsPick }; },',
  // The project's snapshot arriving, with the layout its workspace file holds, as the main process sends it.
  "  openSnapshot: (localState, workspaceKey = '/sites/opened#1') => openSnapshot({ workspaceKey, revision: 1, runtime: { state: 'idle' }, localState, state: { manifest: {}, site: { name: 'Coast Florist', homePageId: 'home' }, pages: { home: {} }, components: {}, tokens: {}, assets: { assets: {} }, collections: {} }, missingAssets: [] }),",
  '  status: (props) => flushSync(() => showStatus(props))',
  '};'
].join('\n');

/**
 * The preload: recent projects to open, an open the test answers, and the main process's messages sent by the test.
 * Anything else is a request that is never answered, as one still on its way.
 */
const BRIDGE = `
  window.calls = [];
  const listeners = {};
  const answers = {};
  const now = new Date().toISOString();
  const recents = [
    { dir: '/sites/acme', name: 'Acme Bakery', openedAt: now },
    { dir: '/sites/harbour', name: 'Harbour Dental', openedAt: now },
    { dir: '/sites/gone', name: 'Gone Studio', openedAt: now, missing: true },
    { dir: '/sites/coast', name: 'Coast Florist', openedAt: now, layout: { leftTab: 'layers', leftWidth: 300, rightWidth: 400, viewport: 768, zoom: 0.5 } },
    { dir: '/sites/pier', name: 'Pier Gallery', openedAt: now, layout: { leftTab: 'seo' } },
    { dir: '/sites/north', name: 'North Studio', openedAt: now, layout: { leftTab: 'pages', leftWidth: 260, rightWidth: 400, aiOpen: true } }
  ];
  const never = () => new Promise(() => {});
  const ns = (impl) => new Proxy(impl, { get: (t, k) => (k in t ? t[k] : typeof k === 'symbol' || k === 'then' ? undefined : () => never()) });
  window.main = {
    send: (channel, payload) => [...(listeners[channel] ?? [])].forEach((cb) => cb(payload)),
    answerOpen: (r) => answers.open(r)
  };
  window.builder = new Proxy(
    {
      platform: 'darwin',
      on: (channel, cb) => {
        (listeners[channel] ??= new Set()).add(cb);
        return () => listeners[channel].delete(cb);
      },
      // A dropped file's path on disk: a stand-in folder for the file's name, none for a file named 'no-path'.
      pathForFile: (file) => (file.name === 'no-path' ? '' : '/drops/' + file.name),
      menuReady: () => window.calls.push('menuReady'),
      menuReceived: (id) => window.calls.push('menuReceived:' + id),
      menuDialogState() {},
      leaveResult() {},
      setPreviewScheme() {},
      project: ns({ feed: async () => null, retryPreview: (attempt) => void window.calls.push(['retryPreview', attempt ?? null]) }),
      app: ns({ releaseMemory: () => void window.calls.push('releaseMemory'), welcomeShown: async () => void window.calls.push('welcomeShown') }),
      projects: ns({
        recents: async () => recents,
        warm: async (dir) => void window.calls.push(['warm', dir]),
        open: (dir, opts) => {
          window.calls.push(['open', dir ?? null, opts ?? null]);
          return new Promise((resolve) => (answers.open = resolve));
        }
      })
    },
    { get: (t, k) => (k in t ? t[k] : typeof k === 'symbol' || k === 'then' ? undefined : ns({})) }
  );
`;

const css = [
  ...['tokens', 'reset', 'primitives', 'layout'].map((n) => `styles/${n}.css`),
  'Welcome.css',
  'components/EditorSkeleton.css',
  'panels/PreviewStatus.css'
]
  .map((n) => readFileSync(resolve('src/renderer/src', n), 'utf8'))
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
        name: 'open-outline',
        enforce: 'pre',
        resolveId: (id, importer) => {
          if (id === '\0entry') return id;
          // The editor's own code is still on its way throughout: the outline is what shows meanwhile.
          if (importer && /editor-module$/.test(id)) return '\0editor';
          return id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null;
        },
        load: (id) =>
          id === '\0entry'
            ? ENTRY
            : id === '\0editor'
              ? 'export const editorModule = () => null; export const loadEditor = () => new Promise(() => {});'
              : id === '\0empty'
                ? ''
                : null
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The app did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('opening a recent project shows one loading screen from the click', { timeout: 30_000 }, () => {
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

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.clock.install();
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>html,body,#root{height:100%;margin:0}</style><style>${css}</style><body><div id="root"></div><div id="status-root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('.recent-card', { hasText: 'Acme Bakery' }).waitFor();
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const calls = () => page.evaluate(() => (globalThis as unknown as Dom).calls);
  const opens = async () => (await calls()).filter((c) => Array.isArray(c) && c[0] === 'open');
  const send = (channel: string, payload: unknown) =>
    page.evaluate(([c, p]) => (globalThis as unknown as Dom).main.send(c as string, p), [channel, payload] as const);
  const answerOpen = (r: unknown) => page.evaluate((a) => (globalThis as unknown as Dom).main.answerOpen(a), r);
  const so = <T>(fn: string, ...args: unknown[]) =>
    page.evaluate(([f, a]) => (globalThis as unknown as Dom).so[f as string](...(a as unknown[])) as T, [fn, args] as const);
  /** Click a card, and say what the next frame to be painted shows: the clock is run to it, so it comes when paused too. */
  const clickAndLook = async (name: string) => {
    // A project past the latest few is behind Show all while designs follow the list: shown first, as the author would.
    await page.evaluate((n) => {
      const g = globalThis as unknown as Dom;
      if (![...g.document.querySelectorAll('.recent-card')].some((c) => c.textContent?.includes(n)))
        g.document.querySelector('.recent-more')?.click();
    }, name);
    const look = await page.evaluateHandle((n) => {
      const g = globalThis as unknown as Dom;
      const card = [...g.document.querySelectorAll('.recent-card')].find((c) => c.textContent?.includes(n));
      card!.focus();
      card!.click();
      const shown = (el: Node | null) => !!el && el.offsetParent !== null;
      return {
        frame: new Promise<{ outline: boolean; welcome: boolean; canvas: boolean }>((done) =>
          g.requestAnimationFrame(() =>
            done({
              outline: shown(g.document.querySelector('.editor-skeleton')),
              welcome: shown(g.document.querySelector('.welcome')),
              canvas: shown(g.document.querySelector('.canvas-skeleton'))
            })
          )
        )
      };
    }, name);
    await page.clock.runFor(FRAME_MS);
    return look.evaluate(({ frame }) => frame);
  };
  const visible = (sel: string) => page.locator(sel).first().isVisible();
  const count = (sel: string) => page.locator(sel).count();
  const text = (sel: string) => page.locator(sel).first().textContent();
  const statusText = () =>
    page.evaluate(() =>
      [...(globalThis as unknown as Dom).document.querySelectorAll('[role="status"]')].map((s) => s.textContent?.trim()).filter(Boolean)
    );

  it('shows the outline in the frame the card is clicked, before the project is asked for, and announces it once', async () => {
    // From the click the clock moves only as the test moves it, so the second below is the opening's alone, however
    // long each step takes in real time. Held at one instant while it pauses, so pausing moves it neither way.
    const now = await page.evaluate(() => Date.now());
    await page.clock.setFixedTime(now);
    await page.clock.pauseAt(now);
    await page.clock.setSystemTime(now);
    // The themes are still being verified, so the main process has not been asked yet: the outline is the click's.
    expect(await clickAndLook('Acme Bakery')).toEqual({ outline: true, welcome: false, canvas: true });
    expect(await opens()).toEqual([]);
    await expect.poll(statusText).toContain('Opening Acme Bakery…');
    // The outline alone answers the click, with the project's name where the toolbar will put it: its one loading sign,
    // the sheen across the page, starts only once the wait is noticeable (a second).
    expect(await text('.editor-skeleton .sk-name')).toBe('Acme Bakery');
    expect(await count('.sk-page.live')).toBe(0);
    await page.clock.runFor(900 - FRAME_MS);
    // Real time passing, as it does on a loaded machine, is not the opening's.
    await new Promise((r) => setTimeout(r, 300));
    expect(await count('.sk-page.live')).toBe(0);
    await page.clock.runFor(200);
    await expect.poll(() => count('.sk-page.live')).toBe(1);
    // The sheen moves, and nothing else does: the page keeps its frame's shape and stays still, never taking another
    // part's styles for its `live` (the AI run mark's turning arc once made it a thin spinning bar).
    const sheet = await page.locator('.sk-page').evaluate((e) => {
      const g = globalThis as unknown as { getComputedStyle(e: unknown, p?: string): { animationName: string; borderTopWidth: string } };
      const box = (e as unknown as { getBoundingClientRect(): { width: number; height: number } }).getBoundingClientRect();
      return {
        tall: box.height > box.width / 4,
        turns: g.getComputedStyle(e).animationName,
        border: g.getComputedStyle(e).borderTopWidth,
        sheen: g.getComputedStyle(e, '::after').animationName
      };
    });
    expect(sheet).toEqual({ tall: true, turns: 'none', border: '0px', sheen: 'sk-sweep' });
    await page.clock.resume();
    // Nothing in the outline is reachable or read out, and Welcome is kept, not drawn.
    expect(await page.locator('.editor-skeleton').getAttribute('aria-hidden')).toBe('true');
    expect(await page.locator('.editor-skeleton').evaluate((e) => (e as unknown as Node).inert)).toBe(true);
    await expect.poll(() => count('.welcome')).toBeGreaterThan(0);
    await expect.poll(() => visible('.welcome')).toBe(false);

    await so('packsReady');
    await expect.poll(opens).toEqual([['open', '/sites/acme', null]]);
    // Opened: the outline stays until the project's snapshot takes its place, never Welcome in between.
    await answerOpen({ ok: true });
    await page.clock.runFor(100);
    await expect.poll(() => visible('.editor-skeleton')).toBe(true);
    await expect.poll(() => visible('.welcome')).toBe(false);
    expect((await statusText()).filter((t) => t === 'Opening Acme Bakery…')).toHaveLength(1);
    // Closed before it could show: Welcome again.
    await send('project:closed', undefined);
    await expect.poll(() => visible('.welcome')).toBe(true);
    await expect.poll(() => count('.editor-skeleton')).toBe(0);
    expect(await so('opening')).toBeNull();
  });

  /** The outline's panels and page, as drawn: what would visibly jump if the project's own layout replaced them. */
  const outlineSizes = () =>
    page.evaluate(() => {
      const g = globalThis as unknown as { document: { querySelector(s: string): { getBoundingClientRect(): { width: number } } | null } };
      const w = (sel: string) => g.document.querySelector(sel)?.getBoundingClientRect().width ?? null;
      return { side: w('.editor-skeleton .sk-side'), dock: w('.editor-skeleton .sk-dock'), page: w('.editor-skeleton .sk-page') };
    });

  it('draws the outline at the project’s own panel widths and page size from the click, so its snapshot moves nothing', async () => {
    await so('packsReady');
    expect((await clickAndLook('Coast Florist')).outline).toBe(true);
    // Its saved sidebar and dock widths, and its page at half of its 768px preview width: a zoom of the author's own,
    // which the right panel's room would not change, so the panel shows in a 1280px window too (#3765).
    const clicked = await outlineSizes();
    expect(clicked).toEqual({ side: 300, dock: 400, page: 384 });
    // Its own sidebar view too, which the editor opens on.
    expect(await so('layout')).toEqual({ leftTab: 'layers', leftWidth: 300, rightWidth: 400, viewport: 768, zoom: 0.5 });
    await expect.poll(opens).toEqual([['open', '/sites/coast', null]]);
    await answerOpen({ ok: true });
    // The snapshot is what sets the editor's layout: from anything, it lands where the click drew.
    await so('set', { leftWidth: 420, rightWidth: 560, viewport: 390, zoom: 1.25 });
    await so('openSnapshot', { leftTab: 'layers', leftWidth: 300, rightWidth: 400, viewport: 768, zoom: 0.5 });
    await page.clock.runFor(FRAME_MS);
    expect(await so('opening')).toBeNull();
    expect(await visible('.editor-skeleton')).toBe(true);
    expect(await outlineSizes()).toEqual(clicked);
    expect(await so('dock')).toMatchObject({ dockOpen: true, dockAwaitsPick: false });
  });

  it('draws a project left with the AI at the right side’s one width, as the editor will (#3021)', async () => {
    await so('packsReady');
    expect((await clickAndLook('North Studio')).outline).toBe(true);
    // The AI's outline, at the width saved for the right side, whichever section showed.
    const clicked = await outlineSizes();
    expect(await visible('.editor-skeleton .sk-ai')).toBe(true);
    // The sidebar at its default gives way for a 640px canvas at 1280px (CANVAS_COMFORT), down to its 200px minimum; the
    // right side's 400px was set by hand and is kept.
    expect(clicked).toMatchObject({ side: 200, dock: 400 });
    expect(await so('layout')).toMatchObject({ rightWidth: 400 });
    await expect.poll(opens).toHaveLength(1);
    await answerOpen({ ok: true });
    // The snapshot is what sets the editor's layout: from another width, with the right panel showing, it lands where the
    // click drew, the AI at the saved width.
    await so('set', { rightWidth: 560, aiOpen: false, dockOpen: true });
    await so('openSnapshot', { leftTab: 'pages', leftWidth: 260, rightWidth: 400, aiOpen: true });
    await page.clock.runFor(FRAME_MS);
    expect(await so('layout')).toMatchObject({ rightWidth: 400 });
    // The AI holds the right side: nothing waits for a pick (#3765).
    expect(await so('dock')).toMatchObject({ dockOpen: false, dockAwaitsPick: false });
    expect(await visible('.editor-skeleton .sk-ai')).toBe(true);
    expect(await outlineSizes()).toEqual(clicked);
  });

  it('draws a project that opens into the SEO view without the right panel, which steps aside for it (#2899)', async () => {
    await so('packsReady');
    await so('set', { leftTab: 'pages', dockOpen: true });
    expect((await clickAndLook('Pier Gallery')).outline).toBe(true);
    expect((await outlineSizes()).dock).toBeNull();
    await expect.poll(opens).toHaveLength(1);
    await answerOpen({ ok: true });
    await so('openSnapshot', { leftTab: 'seo' });
    // In a 1280px window the right panel waits for the first pick on the page (#3765), so it has nothing to step aside.
    expect(await so('dock')).toEqual({ workspace: 'seo', dockOpen: false, dockSteppedAside: false, dockAwaitsPick: true });
  });

  it('opens a live session’s host project on the Inspector beside the sidebar in a narrow window, as the host’s AI is not there (#3765)', async () => {
    await so('packsReady');
    await so('openSnapshot', {}, 'remote:j1');
    expect(await so('dock')).toMatchObject({ dockOpen: true, dockAwaitsPick: false });
    // And this computer's own project waits, armed afresh over whatever the last opening left.
    await so('set', { dockOpen: true, dockAwaitsPick: false });
    await so('openSnapshot', {});
    expect(await so('dock')).toMatchObject({ dockOpen: false, dockAwaitsPick: true });
  });

  it('draws a project with no saved layout at the defaults, not at the last project’s sizes', async () => {
    await so('packsReady');
    // The project before this one left its own layout in the store.
    await so('set', { leftTab: null, dockOpen: true, leftWidth: 420, rightWidth: 560, viewport: 390, zoom: 1.25 });
    expect((await clickAndLook('Acme Bakery')).outline).toBe(true);
    const clicked = await outlineSizes();
    // The default sidebar, the right panel waiting for the first pick in a 1280px window (#3765), and the 1280px desktop
    // page at Fit, narrowed to the canvas beside the sidebar and the two rails: 68%, not the 46% both panels leave it.
    expect(clicked).toEqual({ side: 260, dock: null, page: 1280 - 96 - 260 - 56 });
    expect(await so('layout')).toEqual({ leftTab: 'pages', leftWidth: 260, rightWidth: 320, viewport: 1280, zoom: 'fit' });
    await expect.poll(opens).toHaveLength(1);
    await answerOpen({ ok: true });
    // A hand-edited file's values of the wrong kind, which the card's list leaves out, open on the same defaults.
    await so('openSnapshot', { leftTab: false, leftWidth: '300', viewport: 'wide', zoom: 0.6 });
    await page.clock.runFor(FRAME_MS);
    expect(await outlineSizes()).toEqual(clicked);
  });

  it('brings Welcome back with the trust prompt when the project needs trusting', async () => {
    await so('packsReady');
    expect((await clickAndLook('Harbour Dental')).outline).toBe(true);
    await expect.poll(opens).toHaveLength(1);
    await answerOpen({ ok: false, needsTrust: { dir: '/sites/harbour', name: 'Harbour Dental', reason: 'new' } });
    await expect.poll(() => count('.editor-skeleton')).toBe(0);
    await expect.poll(() => visible('.welcome')).toBe(true);
    await expect.poll(() => page.getByRole('dialog').first().isVisible()).toBe(true);
    expect(await page.getByRole('dialog').first().textContent()).toContain('Harbour Dental');
  });

  it('brings Welcome back with the notice and focus on the card when the open fails, and offers a held command again', async () => {
    await so('packsReady');
    expect((await clickAndLook('Acme Bakery')).outline).toBe(true);
    await expect.poll(opens).toHaveLength(1);
    // A File menu command chosen while the outline shows waits, unconfirmed, for the screen that follows.
    await send('menu:command', { cmd: 'settings', id: 7 });
    expect(await calls()).not.toContain('menuReceived:7');
    const ready = (await calls()).filter((c) => c === 'menuReady').length;
    await answerOpen({ ok: false, message: 'The project folder could not be read.' });
    await expect.poll(() => visible('.welcome')).toBe(true);
    await expect.poll(() => count('.editor-skeleton')).toBe(0);
    await expect.poll(() => page.getByText('The project folder could not be read.').first().isVisible()).toBe(true);
    await expect
      .poll(() => page.evaluate(() => (globalThis as unknown as Dom).document.activeElement?.closest('.recent-card')?.textContent ?? ''))
      .toContain('Acme Bakery');
    await expect.poll(async () => (await calls()).filter((c) => c === 'menuReady').length).toBeGreaterThan(ready);
  });

  it('starts the preview of the card the pointer rests on or keyboard focus stays on, and lets it go once they leave (#1767)', async () => {
    await so('packsReady');
    const now = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(now + 1000);
    const warms = async () => (await calls()).filter((c) => Array.isArray(c) && c[0] === 'warm').map((c) => (c as unknown[])[1]);
    // Passing over a card starts nothing; resting on one starts it.
    await page.locator('.recent-card', { hasText: 'Acme Bakery' }).hover();
    await page.clock.runFor(50);
    await page.locator('.recent-card', { hasText: 'Harbour Dental' }).hover();
    await page.clock.runFor(150);
    expect(await warms()).toEqual(['/sites/harbour']);
    // A missing project's card has nothing to start, and once off the cards for a while the one started is let go.
    await page.locator('.recent-card', { hasText: 'Gone Studio' }).hover();
    await page.clock.runFor(150);
    expect(await warms()).toEqual(['/sites/harbour']);
    await page.clock.runFor(2000);
    expect(await warms()).toEqual(['/sites/harbour', null]);
    // Keyboard focus that stays on a card starts it too.
    await page.mouse.move(2, 2);
    await page.locator('.recent-card', { hasText: 'Acme Bakery' }).focus();
    await page.keyboard.press('ArrowDown');
    await page.clock.runFor(150);
    expect(await warms()).toEqual(['/sites/harbour', null, '/sites/harbour']);
    // Another app brought forward: Welcome is left, and the project let go, though focus stays on the card.
    await page.evaluate(() => (globalThis as unknown as { dispatchEvent(e: Event): boolean }).dispatchEvent(new Event('blur')));
    await page.clock.runFor(2000);
    expect(await warms()).toEqual(['/sites/harbour', null, '/sites/harbour', null]);
    // Back, and the card it rests on again starts it.
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowDown');
    await page.clock.runFor(150);
    expect(await warms()).toEqual(['/sites/harbour', null, '/sites/harbour', null, '/sites/harbour']);
    // Opened: the open has it. Nothing is let go, or sent, while it opens.
    await page.keyboard.press('Enter');
    await expect.poll(opens).toEqual([['open', '/sites/harbour', null]]);
    await page.clock.runFor(3000);
    expect(await warms()).toEqual(['/sites/harbour', null, '/sites/harbour', null, '/sites/harbour']);
  });

  it('gives back what a closed project left once Welcome has stood ten seconds, never at launch or for a close an open followed (#1941)', async () => {
    await so('packsReady');
    // The clock moves only as the test moves it.
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
    const releases = async () => (await calls()).filter((c) => c === 'releaseMemory').length;
    // A fresh launch's Welcome has nothing of a project to give back.
    await page.clock.runFor(60_000);
    expect(await releases()).toBe(0);
    // A project closed: Welcome is back, and what it left goes back ten seconds on, once.
    await send('project:closed', undefined);
    await expect.poll(() => visible('.welcome')).toBe(true);
    await page.clock.runFor(9_999);
    expect(await releases()).toBe(0);
    await page.clock.runFor(1);
    await expect.poll(releases).toBe(1);
    await page.clock.runFor(60_000);
    expect(await releases()).toBe(1);
    // Closed again, and the outline drawn over Welcome by an open this window's cards did not start: nothing counts
    // while it covers Welcome, and the whole wait starts once Welcome is uncovered.
    await send('project:closed', undefined);
    await so('set', { openingProject: { id: 99, name: 'Coast Florist' }, openingSince: 0 });
    await expect.poll(() => visible('.editor-skeleton')).toBe(true);
    await page.clock.runFor(60_000);
    expect(await releases()).toBe(1);
    await so('set', { openingProject: null, openingSince: null });
    await expect.poll(() => visible('.welcome')).toBe(true);
    await page.clock.runFor(9_999);
    expect(await releases()).toBe(1);
    await page.clock.runFor(1);
    await expect.poll(releases).toBe(2);
    // Closed again, then a recent project opened at once (#1808): nothing goes while it opens, nor once it has failed.
    await send('project:closed', undefined);
    await page.clock.runFor(1_000);
    expect((await clickAndLook('Acme Bakery')).outline).toBe(true);
    await expect.poll(opens).toHaveLength(1);
    await page.clock.runFor(30_000);
    await answerOpen({ ok: false, message: 'The project folder could not be read.' });
    await expect.poll(() => visible('.welcome')).toBe(true);
    await page.clock.runFor(60_000);
    expect(await releases()).toBe(2);
    // Closed again, and File > Open Project… chosen just before the ten seconds, its chooser left open: Welcome still
    // shows, and nothing goes for that close.
    await send('project:closed', undefined);
    await page.clock.runFor(9_999);
    await send('menu:command', { cmd: 'open-project', id: 9 });
    await expect.poll(opens).toHaveLength(2);
    expect((await opens())[1]).toEqual(['open', null, null]);
    await page.clock.runFor(60_000);
    expect(await visible('.welcome')).toBe(true);
    expect(await releases()).toBe(2);
  });

  it('says Welcome is on show at launch and each time it is uncovered again, so the theme catalog is checked (#5138)', async () => {
    const shown = async () => (await calls()).filter((c) => c === 'welcomeShown').length;
    // At launch, before the themes are verified: the check is not held back for them.
    await expect.poll(shown).toBe(1);
    await so('packsReady');
    // The outline over Welcome is a project opening: nothing is said while it covers Welcome.
    await so('set', { openingProject: { id: 99, name: 'Coast Florist' }, openingSince: 0 });
    await expect.poll(() => visible('.editor-skeleton')).toBe(true);
    expect(await shown()).toBe(1);
    // The open came to nothing: Welcome is back, and said again.
    await so('set', { openingProject: null, openingSince: null });
    await expect.poll(() => visible('.welcome')).toBe(true);
    await expect.poll(shown).toBe(2);
  });

  it('closes History with its project, so it never shows over the one opened next (#4217)', async () => {
    await so('packsReady');
    await so('set', { modal: { kind: 'history', tab: 'versions' } });
    await send('project:closed', undefined);
    await expect.poll(() => so('modal')).toBeNull();
  });

  it('keeps Welcome for an open that starts with a chooser (Find folder…)', async () => {
    await so('packsReady');
    expect(await clickAndLook('Gone Studio')).toEqual({ outline: false, welcome: true, canvas: false });
    await expect.poll(opens).toEqual([['open', null, { folder: true, replaces: '/sites/gone' }]]);
    expect(await so('opening')).toBeNull();
    await answerOpen({ ok: false });
    await expect.poll(() => visible('.welcome')).toBe(true);
  });

  it('leaves the outline in place over a fast start, and keeps the cards for the waits that have something to say', async () => {
    const card = () => page.locator('#status .status-card');
    // Outlined: a start that has not run long, and a preview not started yet, show nothing of their own.
    await so('status', { runtime: { state: 'starting' }, outlined: true, slow: false });
    await expect.poll(() => card().count()).toBe(0);
    await so('status', { runtime: { state: 'idle' }, outlined: true, slow: false });
    await expect.poll(() => card().count()).toBe(0);
    // A start that runs long says so, and setting up the website tools does wherever it is not outlined.
    await so('status', { runtime: { state: 'starting' }, outlined: true, slow: true });
    await expect
      .poll(async () => ((await card().count()) ? await card().first().textContent() : ''))
      .toContain('This is taking longer than usual.');
    await so('status', { runtime: { state: 'preparing', message: 'Setting up website tools…' }, outlined: false, slow: false });
    await expect.poll(async () => ((await card().count()) ? await card().first().textContent() : '')).toContain('Setting up website tools');
    // Outlined only while a new project's starter page stands in for its first page (#3832): the setup shows nothing of
    // its own until it runs long, the status bar saying it is under way.
    await so('status', { runtime: { state: 'preparing', message: 'Setting up website tools…' }, outlined: true, slow: false });
    await expect.poll(() => card().count()).toBe(0);
    await so('status', { runtime: { state: 'preparing', message: 'Setting up website tools…' }, outlined: true, slow: true });
    await expect.poll(async () => ((await card().count()) ? await card().first().textContent() : '')).toContain('Setting up website tools');
    // Not outlined, the start keeps its own card, as before.
    await so('status', { runtime: { state: 'starting' }, outlined: false, slow: false });
    await expect.poll(async () => ((await card().count()) ? await card().first().textContent() : '')).toContain('Starting preview');
    await so('status', {
      runtime: { state: 'error', message: "The preview hit an error while loading Vite: Cannot find module 'vite'" },
      outlined: true,
      slow: false
    });
    await expect
      .poll(async () => ((await card().count()) ? await card().first().textContent() : ''))
      .toContain('The preview couldn’t start');
    expect(await page.locator('#status .status-card-text').first().textContent()).toContain("Cannot find module 'vite'");
    // A preview that cannot run from the project's folder (#1366) says why, and the project it is in is still edited.
    const why = 'The preview can’t run from this project’s location, because the folder “Client #47” has “#” in its name.';
    await so('status', { runtime: { state: 'unavailable', message: why }, outlined: false, slow: false });
    await expect.poll(async () => ((await card().count()) ? await card().first().textContent() : '')).toContain(why);
    const text = await card().first().textContent();
    expect(text).toContain('Preview unavailable');
    expect(text).toContain('You can keep editing in Layers and the Inspector.');
    expect(text).not.toContain('look through it');
  });

  it('lists a start’s steps with how long each took and the running time of the one under way, and restarts it once it runs long (#3264)', async () => {
    const card = () => page.locator('#status .status-card');
    const body = () => page.locator('#status .status-card-text').first().textContent();
    const rows = () => page.locator('#status .start-step').allTextContents();
    const restart = () => card().getByRole('button', { name: 'Restart preview' });
    // Time held still, so each time on the card is exact.
    const now = (await page.evaluate(() => Date.now())) + 1000;
    await page.clock.pauseAt(now);
    const steps = [
      { step: 'process', at: now - 60_000 },
      { step: 'loading', at: now - 59_000 },
      { step: 'creating', at: now - 20_000 }
    ];
    await so('status', { runtime: { state: 'starting', attempt: 7, steps }, outlined: false });
    expect(await rows()).toEqual([
      'Starting the preview process, done1 s',
      'Loading Vite, done39 s',
      'Creating the dev server, under way20 s',
      'Starting the dev server',
      'Waiting for the home page'
    ]);
    expect(await page.locator('#status .start-step[aria-current="step"]').textContent()).toContain('Creating the dev server');
    // Not run long: nothing to restart yet.
    expect(await card().getByRole('button').count()).toBe(0);
    // The step under way keeps time, a tick a second, while the card is up; the start runs long and can be restarted.
    await page.clock.runFor(15_500);
    expect((await rows())[2]).toBe('Creating the dev server, under way35 s');
    expect(await body()).toContain('This is taking longer than usual.');
    expect(await card().getByRole('button', { name: 'Project health' }).count()).toBe(0);
    await restart().click();
    // The start that replaces it is a wait of its own: not long yet, so under the outline it shows nothing.
    await so('status', { runtime: { state: 'starting', attempt: 8, steps: [{ step: 'process', at: now + 15_500 }] }, outlined: true });
    expect(await page.locator('#status').getAttribute('data-slow')).toBe('false');
    expect(await card().count()).toBe(0);
    await page.clock.runFor(15_500);
    await restart().click();
    expect((await calls()).filter((c) => Array.isArray(c) && c[0] === 'retryPreview')).toEqual([
      ['retryPreview', 7],
      ['retryPreview', 8]
    ]);
    // A start no process speaks for yet has no steps and nothing to restart.
    await so('status', { runtime: { state: 'starting' }, outlined: false, slow: true });
    expect(await page.locator('#status .start-step').count()).toBe(0);
    expect(await card().getByRole('button', { name: 'Restart preview' }).count()).toBe(0);
    // A macOS start loads the native binaries as a step of its own, listed in its place once begun (#3439).
    const at = await page.evaluate(() => Date.now());
    await so('status', {
      runtime: {
        state: 'starting',
        attempt: 9,
        steps: [
          { step: 'process', at: at - 3_000 },
          { step: 'natives', at: at - 2_000 }
        ]
      },
      outlined: false
    });
    expect(await rows()).toEqual([
      'Starting the preview process, done1 s',
      'Loading native binaries, under way2 s',
      'Loading Vite',
      'Creating the dev server',
      'Starting the dev server',
      'Waiting for the home page'
    ]);
    await so('status', {
      runtime: {
        state: 'starting',
        attempt: 9,
        steps: [
          { step: 'process', at: at - 3_000 },
          { step: 'natives', at: at - 2_000 },
          { step: 'loading', at }
        ]
      },
      outlined: false
    });
    expect(await rows()).toEqual([
      'Starting the preview process, done1 s',
      'Loading native binaries, done2 s',
      'Loading Vite, under way0 s',
      'Creating the dev server',
      'Starting the dev server',
      'Waiting for the home page'
    ]);
  });

  it('says why a preview stopped on the card itself, the details folded away (#3264)', async () => {
    const card = () => page.locator('#status .status-card');
    const title = () => card().locator('h3').textContent();
    const body = () => page.locator('#status .status-card-text').first().textContent();
    const stalled = 'The preview timed out while creating the dev server: that step went 2 min without finishing.';
    await so('status', { runtime: { state: 'error', message: stalled, detail: `${stalled}\n\nSteps:` }, outlined: false, slow: false });
    expect(await title()).toBe('The preview couldn’t start');
    expect(await body()).toContain(stalled);
    expect(await card().locator('.status-card-details').getAttribute('open')).toBeNull();
    // A cause that happens to say a thing stopped is still a start that never got going.
    const thrown = 'The preview hit an error while loading Vite: The database stopped unexpectedly.';
    await so('status', {
      runtime: { state: 'error', message: thrown, detail: 'Error: The database stopped unexpectedly.' },
      outlined: false,
      slow: false
    });
    expect(await title()).toBe('The preview couldn’t start');
    expect(await body()).toContain(thrown);
    // One that ran and stopped says only that: its title says it all.
    await so('status', {
      runtime: { state: 'error', message: 'The preview process stopped unexpectedly.', detail: 'The preview process exited with code 1.' },
      outlined: false,
      slow: false
    });
    expect(await title()).toBe('The preview stopped');
    expect(await body()).not.toContain('stopped unexpectedly');
  });

  it('times a start as slow 15 seconds after it began, afresh for each wait', async () => {
    const slow = () => page.locator('#status').getAttribute('data-slow');
    await so('status', { runtime: { state: 'starting' }, outlined: true });
    await page.clock.runFor(14_000);
    expect(await slow()).toBe('false');
    await page.clock.runFor(1_500);
    expect(await slow()).toBe('true');
    // The page came up, then the preview restarted: a new wait, not slow yet.
    await so('status', { runtime: { state: 'ready', url: 'http://127.0.0.1:1' }, outlined: false });
    await so('status', { runtime: { state: 'starting' }, outlined: true });
    expect(await slow()).toBe('false');
    // Stopped part way through and started again: timed from the new start, never the old one's deadline.
    await page.clock.runFor(10_000);
    await so('status', { runtime: { state: 'error', message: 'The preview process stopped unexpectedly.' }, outlined: false });
    await so('status', { runtime: { state: 'starting' }, outlined: true });
    await page.clock.runFor(10_000);
    expect(await slow()).toBe('false');
    await page.clock.runFor(5_500);
    expect(await slow()).toBe('true');
  });

  it('times a preview not started yet and its start as one wait, and says so in the region already there', async () => {
    const slow = () => page.locator('#status').getAttribute('data-slow');
    await so('status', { runtime: { state: 'idle' }, outlined: true });
    await page.evaluate(() => {
      const g = globalThis as unknown as Dom;
      g.region = g.document.querySelector('#status [role="status"]');
    });
    await page.clock.runFor(10_000);
    await so('status', { runtime: { state: 'starting' }, outlined: true });
    await page.clock.runFor(4_000);
    expect(await slow()).toBe('false');
    await page.clock.runFor(1_500);
    expect(await slow()).toBe('true');
    expect(
      await page.evaluate(() => {
        const g = globalThis as unknown as Dom;
        return g.region === g.document.querySelector('#status [role="status"]') && g.region?.textContent;
      })
    ).toBe('Starting the preview is taking longer than usual.');
  });

  it('keeps the slow-start announcer as the same region when the card takes over from the outline', async () => {
    await so('status', { runtime: { state: 'starting' }, outlined: true, slow: false });
    await page.evaluate(() => {
      const g = globalThis as unknown as Dom;
      g.region = g.document.querySelector('#status [role="status"]');
    });
    await so('status', { runtime: { state: 'starting' }, outlined: true, slow: true });
    expect(
      await page.evaluate(() => {
        const g = globalThis as unknown as Dom;
        const region = g.region;
        return !!region?.isConnected && region === g.document.querySelector('#status [role="status"]') && region.textContent;
      })
    ).toBe('Starting the preview is taking longer than usual.');
  });

  /** Drag `names` (files, or text when none) over Welcome's main pane, and `drop` them where the cue then is. */
  const drag = async (type: 'dragenter' | 'dragover' | 'dragleave' | 'drop', names: string[] | null, selector = '.welcome-main') => {
    // Built in the page, whose DOM this file's own types (Node's) do not have.
    const dataTransfer = await page.evaluateHandle(`(() => {
      const dt = new DataTransfer();
      const names = ${JSON.stringify(names)};
      if (names) for (const name of names) dt.items.add(new File(['x'], name));
      else dt.setData('text/plain', 'Some words');
      return dt;
    })()`);
    await page.dispatchEvent(selector, type, { dataTransfer, bubbles: true, cancelable: true });
  };

  it('opens a project ZIP file dropped on Welcome as Open project… does, with a cue over the window while it is dragged (#2406)', async () => {
    await so('packsReady');
    await drag('dragenter', ['cafe-source.zip']);
    await expect.poll(() => visible('.welcome-drop')).toBe(true);
    expect(await text('.welcome-drop')).toContain('Drop to open');
    // Over the cue itself, which stands over the side rail too, the drag goes on.
    await drag('dragover', ['cafe-source.zip'], '.welcome-drop');
    await drag('drop', ['cafe-source.zip'], '.welcome-drop');
    await expect.poll(() => count('.welcome-drop')).toBe(0);
    await expect.poll(opens).toEqual([['open', '/drops/cafe-source.zip', { dropped: true }]]);
    // The trust prompt that follows says what the project holds, under its warning, which is as it always was.
    await answerOpen({
      ok: false,
      needsTrust: {
        dir: '/sites/cafe',
        name: 'Cafe',
        reason: 'unpacked',
        summary: { pages: 3, codeComponents: 0, endpoints: 1, converters: 0, headCode: 'markup', packages: 0 }
      }
    });
    const dialog = page.getByRole('dialog').first();
    await expect.poll(() => dialog.isVisible()).toBe(true);
    const said = (await dialog.textContent()) ?? '';
    expect(said).toContain('Trust and open lets this project run code on your computer to build its preview.');
    expect(said).toContain('What’s in it');
    expect(said).toContain('3 pages.');
    expect(said).toContain('1 API endpoint');
    expect(said).toContain('with no scripts');
    expect(said).not.toContain('No code of its own');
  });

  it('offers the projects and websites a dropped folder holds, and opens the one chosen as a drop of its own folder (#4563)', async () => {
    await so('packsReady');
    await drag('dragenter', ['clients']);
    await drag('drop', ['clients'], '.welcome-drop');
    await expect.poll(opens).toEqual([['open', '/drops/clients', { dropped: true }]]);
    await answerOpen({
      ok: false,
      sites: {
        folder: '/drops/clients',
        found: [
          { kind: 'project', dir: '/drops/clients/cafe', name: 'Cafe' },
          { kind: 'website', dir: '/drops/clients/old/bakery', name: 'Riverside Bakery' }
        ],
        partial: true
      }
    });
    const dialog = page.getByRole('dialog').first();
    await expect.poll(() => dialog.isVisible()).toBe(true);
    const said = (await dialog.textContent()) ?? '';
    expect(said).toContain('Choose a site to open');
    expect(said).toContain('This folder holds at least 1 project and 1 website.');
    expect(said).toContain('old/bakery');
    expect(said).toContain('Not all of this folder could be looked through');
    // The first is chosen to start with, and opens as it is.
    expect(await page.getByRole('button', { name: 'Open', exact: true }).isEnabled()).toBe(true);
    await page.getByRole('radio', { name: /Riverside Bakery/ }).check();
    await page.getByRole('button', { name: 'Start a project from it' }).click();
    await expect.poll(() => dialog.isVisible()).toBe(false);
    await expect.poll(opens).toEqual([
      ['open', '/drops/clients', { dropped: true }],
      ['open', '/drops/clients/old/bakery', { dropped: true }]
    ]);
  });

  it('opens nothing for several things dropped at once, a file with no path, or a drag of text, and says why', async () => {
    await so('packsReady');
    await drag('dragenter', null);
    expect(await count('.welcome-drop')).toBe(0);
    await drag('dragenter', ['a.zip', 'b.zip']);
    await drag('drop', ['a.zip', 'b.zip'], '.welcome-drop');
    await expect.poll(() => page.getByText('Drop one project at a time').count()).toBe(1);
    await drag('dragenter', ['no-path']);
    await drag('drop', ['no-path'], '.welcome-drop');
    await expect.poll(() => page.getByText('That can’t be opened from here').count()).toBe(1);
    expect(await opens()).toEqual([]);
  });

  it('takes the cue away when the drag leaves the window, and takes no drop while a project is on its way', async () => {
    await so('packsReady');
    await drag('dragenter', ['cafe-source.zip']);
    await expect.poll(() => visible('.welcome-drop')).toBe(true);
    // Left before the drag moved onto the cue: Chromium tells what it was over last, the pane under the cue.
    await drag('dragleave', ['cafe-source.zip'], '.welcome-main');
    await expect.poll(() => count('.welcome-drop')).toBe(0);
    // Left from over the cue itself.
    await drag('dragenter', ['cafe-source.zip']);
    await expect.poll(() => visible('.welcome-drop')).toBe(true);
    await drag('dragleave', ['cafe-source.zip'], '.welcome-drop');
    await expect.poll(() => count('.welcome-drop')).toBe(0);
    // An open on its way: a drop meanwhile starts no second one.
    expect((await clickAndLook('Acme Bakery')).outline).toBe(true);
    await expect.poll(opens).toHaveLength(1);
    await page.evaluate(`(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(['x'], 'cafe-source.zip'));
      const welcome = document.querySelector('.welcome');
      for (const type of ['dragenter', 'drop']) welcome.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    })()`);
    expect(await count('.welcome-drop')).toBe(0);
    expect(await opens()).toHaveLength(1);
  });
});

/**
 * Compare sizes (#5380), in a real browser: the canvas's page at Desktop, Tablet and Phone, each a passive measuring
 * frame at its own width beside the canvas; turned on and off without leaving a frame or a listener behind; edits
 * reaching the frames without loading them again; a run of page changes loading only the last page; a new server or
 * project never showing the last one's page; and the wheel, Show on canvas and a load that failed. In Edit (#5506), a
 * press on a size's page asks the page what is there and hands the canvas the pick (lib/compare-pick), every size
 * outlines the canvas's selection, and the size the canvas shows is marked as the one being edited. Show selection
 * (#5874) asks every size's page to bring the canvas's selection into view, and says where a width hides it.
 *
 * The preview server is a stand-in: each page it serves says it is ready as the preview bridge does, at its own address,
 * and records what the editor sends it.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PROTOCOL } from '@shared/bridge';
import { MEDIA_QUERIES } from '@shared/styles';
import { createStarterState } from '@catalogue/starters';

/** Frames load after the pane's settle: polls wait longer than Vitest's 1 s default, for a loaded machine. */
const poll = <T>(fn: () => T | Promise<T>) => expect.poll(fn, { timeout: 10_000 });

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://size-compare.test';
const PREVIEW = 'http://preview.size-compare.test';
const OTHER = 'http://other-preview.size-compare.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
const CSS = ['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'panels/SizeCompare.css']
  .map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
  .join('\n');

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { endStep, showStep } from ${renderer('lib/style-preview')};`,
  // A picture's focus stepped in the Inspector, as the canvas at Desktop judges it; null ends the drag.
  'let pictured;',
  'window.picture = (state) => { pictured = state; flushSync(() => useStore.setState((s) => ({ snapshot: { ...s.snapshot, state } }))); };',
  "window.focusStep = (value) => value === null ? endStep('focus') : showStep('focus', { state: pictured, owner: { kind: 'page', id: Object.keys(pictured.pages)[0] }, nodeId: 'pic', scope: 'base', property: 'objectPosition', value, size: 'desktop' });",
  `import { SizeCompare } from ${renderer('panels/SizeCompare')};`,
  `import { sizeCompareShown } from ${renderer('lib/size-compare')};`,
  `import { toggleSizeCompare } from ${renderer('lib/canvas-commands')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { shareCompareSelection, takeComparePicks } from ${renderer('lib/compare-pick')};`,
  // The canvas's side: every pick a size hands over is noted, and taken unless window.__refuse says otherwise.
  'window.__picks = [];',
  'takeComparePicks((p) => { window.__picks.push(p); return !window.__refuse; });',
  'window.share = (desc) => flushSync(() => shareCompareSelection(desc));',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', pageId: 'p_home', viewport: 1280, leftTab: 'pages', frameReady: true, runtime: { state: 'ready', url: window.__preview }, snapshot: { state: { manifest: {}, tokens: {} }, revision: 1, workspaceKey: 'w1', readOnly: null }, canvasAt: { opening: 'w1', url: window.__preview, path: '/' } }));",
  'const App = () => { const shown = useStore(sizeCompareShown); return shown ? h(SizeCompare, { width: 520 }) : null; };',
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', { style: { display: 'flex', height: '900px' } }, h(App))));",
  'window.set = (patch) => flushSync(() => useStore.setState(patch));',
  'window.get = (key) => useStore.getState()[key];',
  'window.toggle = () => { let r; flushSync(() => { r = toggleSizeCompare(); }); return r; };'
].join('\n');

/**
 * The preload bridge: every call answers nothing; the events the pane listens to can be sent (window.__emit), and how
 * many listen is counted. Every window message listener added and removed is counted too.
 */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__listeners = {};
  const on = (channel, cb) => {
    (window.__listeners[channel] ??= []).push(cb);
    return () => (window.__listeners[channel] = window.__listeners[channel].filter((f) => f !== cb));
  };
  window.__emit = (channel, payload) => (window.__listeners[channel] ?? []).forEach((cb) => cb(payload));
  window.builder = new Proxy({}, {
    get: (_, key) => (key === 'on' ? on : key === 'platform' ? 'darwin' : key === 'then' || typeof key === 'symbol' ? undefined : any(String(key)))
  });
  window.__messageListeners = new Set();
  const add = window.addEventListener.bind(window);
  const remove = window.removeEventListener.bind(window);
  window.addEventListener = (type, fn, opts) => (type === 'message' && window.__messageListeners.add(fn), add(type, fn, opts));
  window.removeEventListener = (type, fn, opts) => (type === 'message' && window.__messageListeners.delete(fn), remove(type, fn, opts));
`;

/** A page of the stand-in preview server: says it is ready at its own address, and records what the editor sends. */
const PREVIEW_PAGE = (path: string) => `<!doctype html><meta charset="utf-8"><title>${path}</title>
<style>body { margin: 0; } main { height: 4000px; }</style>
<body><main>${path}</main><script>
  const say = (type, payload) => parent.postMessage({ protocolVersion: ${PROTOCOL}, sessionId: window.name, navigationId: 'n1', revision: 0, type, payload }, '*');
  window.__got = [];
  addEventListener('message', (e) => {
    const m = e.data;
    if (!m || m.sessionId !== window.name) return;
    if (m.type === 'stylePreview') (window.__styles ??= []).push(m.payload);
    window.__got.push(m.type === 'mode' ? 'mode:' + m.payload.mode : m.type === 'scrollBy' ? 'scrollBy:' + Math.round(m.payload.y) : m.type === 'scrollTo' ? 'scrollTo:' + JSON.stringify(m.payload) : m.type);
    // A measuring frame says where its page is after a scroll, as the bridge does (window.__atBottom: at its end).
    if (m.type === 'scrollBy') say('scrollEdges', { top: false, bottom: window.__atBottom === true });
    // What is at a point: an element named for where it is, in the page's own pixels, as a pick there names it, with the
    // copy it is and the marked text and word there. Held while window.__hold is set, until window.__release().
    if (m.type === 'pointAt') {
      const at = Math.round(m.payload.x) + ',' + Math.round(m.payload.y);
      window.__got[window.__got.length - 1] = 'pointAt:' + at + (m.payload.parts ? ':parts' : '');
      const node = { ctx: 'page', node: 'at-' + at };
      const answer = () =>
        say('pointed', {
          requestId: m.payload.requestId,
          chain: [node],
          nths: [2],
          bind: { ...node, bind: 'title' },
          bindNth: 1,
          place: { text: 'Same words', caret: 5, char: 5, within: [0], withinBind: 1 },
          rect: null,
          scroll: [0, 0]
        });
      if (window.__hold) (window.__held ??= []).push(answer);
      else answer();
    }
    // The selection measured where this page shows it (window.__box: its box here; none where this width hides it).
    if (m.type === 'track') {
      window.__got[window.__got.length - 1] = 'track:' + JSON.stringify(m.payload.selected ?? null);
      const box = window.__box === undefined ? { x: 10, y: 20, width: 200, height: 40 } : window.__box;
      say('rects', { selected: m.payload.selected && box ? [box] : [], selectedDesc: m.payload.selected ?? null, viewport: { width: innerWidth } });
    }
  });
  window.__release = () => {
    const held = window.__held ?? [];
    window.__hold = false;
    window.__held = [];
    held.forEach((answer) => answer());
  };
  // The preview server's update for a save, sent to every page of it that is open (as Vite's hot updates are).
  new BroadcastChannel('updates').onmessage = (e) => {
    document.querySelector('main').textContent = e.data.text;
    say('revisionApplied', { revision: e.data.revision });
  };
  say('ready', { path: ${JSON.stringify(path)}, title: document.title });
</script>`;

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
        name: 'size-compare',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the pane did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('Compare sizes (#5380)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  /** Every address the preview servers were asked for, in order. */
  let loads: string[];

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

  async function open(compareSizes = true) {
    page = await (await browser.newContext()).newPage();
    errors = [];
    loads = [];
    page.on('pageerror', (e) => errors.push(e.message));
    for (const server of [PREVIEW, OTHER])
      await page.route(`${server}/**`, (route) => {
        const u = new URL(route.request().url());
        loads.push(`${u.origin === OTHER ? 'other:' : ''}${u.pathname}`);
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: PREVIEW_PAGE(u.pathname) });
      });
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${CSS}</style><body><div id="root"></div><script>${BRIDGE}window.__preview = ${JSON.stringify(PREVIEW)};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.waitForFunction('typeof window.set === "function"');
    if (compareSizes) {
      expect(await page.evaluate('window.toggle()')).toBe(true);
      await ready(3);
    }
  }

  const set = (patch: Record<string, unknown>) =>
    page.evaluate((p) => (globalThis as unknown as { set: (p: unknown) => void }).set(p), patch);
  const snapshot = async () =>
    (await page.evaluate('window.get("snapshot")')) as Record<string, unknown> & { state: Record<string, unknown> };
  const emit = (channel: string, payload: unknown) =>
    page.evaluate(([c, p]) => (globalThis as unknown as { __emit: (c: string, p: unknown) => void }).__emit(c as string, p), [
      channel,
      payload
    ] as const);
  const arrive = (path: string, url = PREVIEW, opening = 'w1') => set({ canvasAt: { opening, url, path } });
  const ready = (n: number) => poll(() => page.locator('.size-compare-page[data-state="ready"]').count()).toBe(n);
  /** Each frame: its size, address, laid-out width and scale, and whether it is a measuring frame. */
  const frames = () =>
    page.evaluate<Array<{ size: string; src: string; width: string; transform: string; measuring: boolean; name: string }>>(
      `[...document.querySelectorAll('.size-compare-card')].flatMap((card) => [...card.querySelectorAll('iframe')].map((el) => ({ size: card.dataset.size, src: el.getAttribute('src'), width: el.style.width, transform: el.style.transform, measuring: (el.getAttribute('name') ?? '').startsWith('so-measure-'), name: el.getAttribute('name') })))`
    );
  /** What each size's page reports of itself: its laid-out width and what the editor sent it. */
  const insides = async () =>
    Promise.all(
      (await frames()).map(async (f) => {
        const frame = page.frame({ name: f.name });
        if (!frame) throw new Error(`no frame ${f.name}`);
        const inside = (await frame.evaluate(
          '({ width: innerWidth, got: window.__got, text: document.querySelector("main").textContent })'
        )) as {
          width: number;
          got: string[];
          text: string;
        };
        return { ...inside, name: f.name };
      })
    );
  /** The listeners left: window message listeners, and the preview's load failures listened to. */
  const listening = () =>
    page.evaluate<[number, number]>(`[window.__messageListeners.size, (window.__listeners['preview:load-failed'] ?? []).length]`);

  it('shows a picture’s focus on every size’s page before its save, and takes it off (#6935)', async () => {
    await open();
    const state = createStarterState('business', 'Compare', false);
    const home = Object.values(state.pages)[0];
    home.nodes.pic = { id: 'pic', kind: 'image', image: { assetId: null, alt: '' } } as unknown as (typeof home.nodes)[string];
    home.rootIds.push('pic');
    await page.evaluate(`window.picture(${JSON.stringify(state)})`);
    await page.evaluate("window.focusStep('30% 60%')");
    const told = () =>
      Promise.all(
        page
          .frames()
          .filter((f) => f.name().startsWith('so-measure-'))
          .map((f) => f.evaluate<Array<Record<string, unknown>>>('window.__styles ?? []'))
      );
    await poll(async () => (await told()).map((got) => got.length)).toEqual([1, 1, 1]);
    const shown = (await told()).map(([p]) => [p.navigationId, p.decls, p.media, (p.desc as { node: string }).node]);
    expect(shown.map((x) => x[2]).sort()).toEqual([MEDIA_QUERIES.desktop, MEDIA_QUERIES.tablet, MEDIA_QUERIES.phone].sort());
    for (const [navigationId, decls, , node] of shown)
      expect([navigationId, decls, node]).toEqual(['n1', [['object-position', '30% 60%']], 'pic']);
    // Each size's page is told the query its own width answers.
    for (const f of page.frames().filter((f) => f.name().startsWith('so-measure-')))
      expect(await f.evaluate('matchMedia(window.__styles[0].media).matches')).toBe(true);
    await page.evaluate('window.focusStep(null)');
    await poll(async () => (await told()).map((got) => got.at(-1)?.clear)).toEqual([true, true, true]);
  });

  it('shows the canvas’s page at Desktop, Tablet and Phone, each a measuring frame at its own width, as visitors see it', async () => {
    await open();
    const shown = await frames();
    expect(shown.map((f) => [f.size, f.src, f.width, f.measuring])).toEqual([
      ['desktop', `${PREVIEW}/`, '1280px', true],
      ['tablet', `${PREVIEW}/`, '834px', true],
      ['phone', `${PREVIEW}/`, '390px', true]
    ]);
    // Each in a session of its own, scaled down to the pane, never past actual size.
    expect(new Set(shown.map((f) => f.name)).size).toBe(3);
    for (const f of shown) expect(f.transform).toMatch(/^scale\(0\.\d+\)$/);
    // Laid out at that width, so its own breakpoints apply, and told to show as visitors see it.
    for (const inside of await insides()) expect(inside.got).toEqual(['mode:preview']);
    expect((await insides()).map((i) => i.width)).toEqual([1280, 834, 390]);
    // The names say each size and its width apart (read out as one name, "Desktop, 1280 px"); the size being edited
    // says so instead of offering itself (#5875).
    expect(await page.locator('.size-compare-label').allInnerTexts()).toEqual([
      expect.stringMatching(/^Desktop\s*,?\s*1280\s*px\s+Editing$/),
      expect.stringMatching(/^Tablet\s*,?\s*834\s*px\s+Show on canvas$/),
      expect.stringMatching(/^Phone\s*,?\s*390\s*px\s+Show on canvas$/)
    ]);
    // Wide enough for the grid: one scale for all three.
    expect(await page.locator('[data-testid="size-compare"]').getAttribute('data-arrangement')).toBe('grid');
    expect(new Set(shown.map((f) => f.transform)).size).toBe(1);
    // Out of reach of the keyboard and screen readers: the pane's own buttons are.
    for (const el of await page.locator('.size-compare iframe').all()) {
      expect(await el.getAttribute('tabindex')).toBe('-1');
      expect(await el.getAttribute('aria-hidden')).toBe('true');
    }
  });

  it('turns on and off, and leaves no frame or listener behind, however often', async () => {
    await open(false);
    const before = await listening();
    expect(await page.locator('.size-compare').count()).toBe(0);
    for (let i = 0; i < 3; i++) {
      expect(await page.evaluate('window.toggle()')).toBe(true);
      await ready(3);
      expect(await listening()).toEqual([before[0] + 3, before[1] + 3]);
      expect(await page.evaluate('window.get("compareSizes")')).toBe(true);
      // Off from the pane's own button, or the toggle.
      if (i % 2) expect(await page.evaluate('window.toggle()')).toBe(true);
      else await page.getByRole('button', { name: 'Hide Compare sizes' }).click();
      await poll(() => page.locator('.size-compare iframe').count()).toBe(0);
      expect(page.frames().filter((f) => f.url().startsWith(PREVIEW))).toHaveLength(0);
      expect(await listening()).toEqual(before);
    }
    expect(loads).toEqual(Array(9).fill('/'));
  });

  it('gives way to Component Studio, and comes back with the canvas’s page, never asked for there', async () => {
    await open();
    await set({ definitionMode: { definitionId: 'c1', studio: { definitionId: 'c1' } } });
    await poll(() => page.locator('.size-compare').count()).toBe(0);
    // Not turned on over it: the toggle does nothing.
    await set({ compareSizes: false });
    expect(await page.evaluate('window.toggle()')).toBe(false);
    await set({ compareSizes: true });
    await set({ definitionMode: null });
    await ready(3);
    expect((await frames()).map((f) => f.src)).toEqual(Array(3).fill(`${PREVIEW}/`));
  });

  it('takes each saved edit as the canvas does, without loading its frames again', async () => {
    await open();
    const sessions = (await frames()).map((f) => f.name);
    for (const revision of [2, 3, 4]) {
      await set({ snapshot: { ...(await snapshot()), revision } });
      // The save's update, as the preview server sends it to every page it serves: each size shows it, still open.
      await page
        .frame({ name: sessions[0] })!
        .evaluate(`new BroadcastChannel('updates').postMessage({ text: 'Edit ${revision}', revision: ${revision} })`);
      await poll(async () => (await insides()).map((i) => i.text)).toEqual(Array(3).fill(`Edit ${revision}`));
    }
    // The same page reported again by the canvas (a reload in place) is no new page either.
    await arrive('/');
    await page.waitForTimeout(400);
    expect((await frames()).map((f) => f.name)).toEqual(sessions);
    expect(loads).toEqual(Array(3).fill('/'));
    // A page renamed: the canvas arrives at its new address, and the frames follow it.
    await arrive('/about-us/');
    await ready(3);
    await poll(async () => (await frames()).map((f) => f.src)).toEqual(Array(3).fill(`${PREVIEW}/about-us/`));
    expect((await frames()).some((f) => sessions.includes(f.name))).toBe(false);
  });

  it('opened while the canvas is on its way to another page, waits for that page', async () => {
    await open(false);
    await set({ frameReady: false });
    expect(await page.evaluate('window.toggle()')).toBe(true);
    await page.waitForTimeout(400);
    expect(await page.locator('.size-compare iframe').count()).toBe(0);
    await arrive('/next/');
    await set({ frameReady: true });
    await ready(3);
    expect(loads).toEqual(Array(3).fill('/next/'));
    // The canvas staying on its own page answering an error (not ready while it tries again): the sizes load nothing,
    // and say why, until the page works.
    await set({ frameReady: false, canvasAt: { opening: 'w1', url: PREVIEW, path: '/next/', error: true } });
    await poll(() => page.locator('.size-compare iframe').count()).toBe(0);
    expect(await page.locator('.size-compare-note').innerText()).toMatch(/answered with an error/);
    await page.waitForTimeout(400);
    expect(loads).toHaveLength(3);
    await set({ frameReady: true, canvasAt: { opening: 'w1', url: PREVIEW, path: '/next/', error: false } });
    await ready(3);
    expect(loads).toEqual(Array(6).fill('/next/'));
  });

  it('loads the page at the query the canvas arrived with', async () => {
    await open();
    await arrive('/search/?q=chairs');
    await poll(async () => (await frames()).map((f) => f.src)).toEqual(Array(3).fill(`${PREVIEW}/search/?q=chairs`));
    await ready(3);
  });

  it('never loads the page the canvas had on its way out of a layout with no entry', async () => {
    await open();
    const shot = await snapshot();
    const collections = { c1: { settings: { id: 'c1', name: 'Posts', template: { sections: [] } }, entries: {} } };
    await set({ snapshot: { ...shot, state: { ...shot.state, collections } }, templateMode: { collectionId: 'c1', entryId: null } });
    expect(await page.locator('.size-compare iframe').count()).toBe(0);
    // Another page chosen: the canvas still says it is on the page it kept behind the layout until the new one arrives,
    // however long that takes, and is not ready meanwhile.
    await set({ templateMode: null, frameReady: false });
    await page.waitForTimeout(600);
    expect(await page.locator('.size-compare iframe').count()).toBe(0);
    await arrive('/next/');
    await set({ frameReady: true });
    await ready(3);
    expect((await frames()).map((f) => f.src)).toEqual(Array(3).fill(`${PREVIEW}/next/`));
    expect(loads).toEqual([...Array(3).fill('/'), ...Array(3).fill('/next/')]);
  });

  it('loads only the last of a run of page changes, and keeps one frame and listener per size', async () => {
    await open();
    const before = await listening();
    for (const path of ['/a/', '/b/', '/c/', '/d/']) await arrive(path);
    await poll(async () => (await frames()).map((f) => f.src)).toEqual(Array(3).fill(`${PREVIEW}/d/`));
    await ready(3);
    expect(loads).toEqual([...Array(3).fill('/'), ...Array(3).fill('/d/')]);
    expect(await page.locator('.size-compare iframe').count()).toBe(3);
    expect(page.frames().filter((f) => f.url().startsWith(PREVIEW))).toHaveLength(3);
    expect(await listening()).toEqual(before);
    for (const inside of await insides()) expect(inside.got).toEqual(['mode:preview']);
  });

  it('never shows another server’s or project’s page while the canvas arrives on the new one', async () => {
    await open();
    // The preview server restarted on another address: the old page goes at once, before the canvas reports.
    await set({ runtime: { state: 'ready', url: OTHER } });
    expect(await page.locator('.size-compare iframe').count()).toBe(0);
    expect(await page.locator('.size-compare-state').first().innerText()).toMatch(/Waiting for the page/);
    await arrive('/', OTHER);
    await ready(3);
    expect((await frames()).map((f) => f.src)).toEqual(Array(3).fill(`${OTHER}/`));
    // Another project opened on that server: nothing of this one's until its canvas arrives.
    await set({ snapshot: { ...(await snapshot()), workspaceKey: 'w2' } });
    expect(await page.locator('.size-compare iframe').count()).toBe(0);
    await arrive('/', OTHER, 'w2');
    await ready(3);
    // The preview stopping takes every frame with it.
    await set({ runtime: { state: 'starting' } });
    expect(await page.locator('.size-compare iframe').count()).toBe(0);
    expect(await page.locator('.size-compare-note').innerText()).toMatch(/Starting the preview/);
  });

  it('shows no page under a collection’s layout with no entry to show it on, and the page again after', async () => {
    await open();
    const shot = await snapshot();
    const collections = { c1: { settings: { id: 'c1', name: 'Posts', template: { sections: [] } }, entries: {} } };
    await set({
      snapshot: { ...shot, state: { ...shot.state, collections } },
      templateMode: { collectionId: 'c1', entryId: null }
    });
    expect(await page.locator('.size-compare iframe').count()).toBe(0);
    expect(await page.locator('.size-compare-note').innerText()).toBe('This layout has no entry to show it on yet.');
    await set({ templateMode: null });
    await ready(3);
    expect((await frames()).map((f) => f.src)).toEqual(Array(3).fill(`${PREVIEW}/`));
  });

  it('scrolls a size’s page with the wheel over it, at the page’s scale, and shows a size on the canvas', async () => {
    await open();
    const tablet = page.locator('.size-compare-card[data-size="tablet"] .size-compare-page');
    const scale = Number((await frames())[1].transform.match(/scale\(([\d.]+)\)/)![1]);
    await tablet.hover();
    await page.mouse.wheel(0, 100);
    await poll(async () => (await insides())[1].got).toEqual(['mode:preview', `scrollBy:${Math.round(100 / scale)}`]);
    // The other sizes are not scrolled.
    expect((await insides())[0].got).toEqual(['mode:preview']);
    await page.locator('.size-compare-card[data-size="tablet"]').getByRole('button', { name: 'Show on canvas' }).click();
    expect(await page.evaluate('window.get("viewport")')).toBe(834);
    // The same button says so now (the pane draws the size once its own render has settled), and keeps focus, taking no click.
    const show = page.locator('.size-compare-card[data-size="tablet"] .size-compare-show');
    await poll(() => show.innerText()).toBe('Editing');
    expect(await show.getAttribute('aria-disabled')).toBe('true');
    expect(await page.evaluate('document.activeElement?.className')).toContain('size-compare-show');
    expect(await page.evaluate('document.activeElement?.textContent')).toBe('Editing');
    // The sizes stay as they were: none is loaded again.
    expect(loads).toEqual(Array(3).fill('/'));
  });

  it('scrolls a short pane through its sizes, and a size’s page once it is in view, until that page is at its end', async () => {
    await open();
    await page.evaluate("document.getElementById('root').firstElementChild.style.height = '260px'");
    const pane = "document.querySelector('.size-compare-body')";
    await poll(() => page.evaluate(`${pane}.scrollHeight > ${pane}.clientHeight + 1`)).toBe(true);
    const scrolled = () => page.evaluate(`${pane}.scrollTop`) as Promise<number>;
    // The desktop size, wholly in view at the top: the wheel scrolls its page, not the pane.
    await page.locator('.size-compare-card[data-size="desktop"] .size-compare-page').hover();
    const [desktop] = await frames();
    await page.frame({ name: desktop.name })!.evaluate('window.__atBottom = true');
    await page.mouse.wheel(0, 40);
    await poll(async () => (await insides())[0].got.filter((g) => g.startsWith('scrollBy')).length).toBe(1);
    expect(await scrolled()).toBe(0);
    // Its page at its end: the pane scrolls on to the next sizes, and the page is still asked, in case it has grown.
    await page.mouse.wheel(0, 40);
    await poll(scrolled).toBeGreaterThan(0);
    await poll(async () => (await insides())[0].got.filter((g) => g.startsWith('scrollBy')).length).toBe(2);
    // The desktop size, partly scrolled out of view at the top: the wheel up scrolls the pane back to it first.
    await page.evaluate(`${pane}.scrollTop = 60`);
    expect(await scrolled()).toBe(60);
    const box = (await page.evaluate(
      '(() => { const r = document.querySelector(\'.size-compare-card[data-size="desktop"] .size-compare-page\').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.bottom - 10 }; })()'
    )) as { x: number; y: number };
    await page.mouse.move(box.x, box.y);
    await page.mouse.wheel(0, -20);
    await poll(scrolled).toBeLessThan(60);
    expect((await insides())[0].got.filter((g) => g.startsWith('scrollBy'))).toHaveLength(2);
  });

  /** The picks the sizes handed the canvas: size, double-click, deep, and where on the page the element pressed is. */
  const picks = () =>
    page.evaluate<Array<{ size: string; double: boolean; deep: boolean; at: number[] }>>(
      "window.__picks.map((p) => ({ size: p.size, double: p.double, deep: p.deep, at: p.chain[0].node.slice(3).split(',').map(Number) }))"
    );
  const pageBox = async (size: string) => (await page.locator(`.size-compare-card[data-size="${size}"] .size-compare-page`).boundingBox())!;
  const scaleOf = async (size: string) => Number((await frames()).find((f) => f.size === size)!.transform.match(/scale\(([\d.]+)\)/)![1]);
  /** Where on a size's page a point `dx`, `dy` into its card is, in the page's own pixels. */
  const onPage = async (size: string, dx: number, dy: number) => {
    const scale = await scaleOf(size);
    return [expect.closeTo(dx / scale, 0), expect.closeTo(dy / scale, 0)];
  };
  const share = (desc: unknown) => page.evaluate(`window.share(${JSON.stringify(desc)})`);

  it('hands the canvas a press on a size’s page in Edit, asked of the page at its own scale, the page taking no pointer (#5506)', async () => {
    await open();
    const tablet = await pageBox('tablet');
    await page.mouse.click(tablet.x + 50, tablet.y + 30);
    await poll(picks).toEqual([{ size: 'tablet', double: false, deep: false, at: await onPage('tablet', 50, 30) }]);
    // Handed on as the page named it: which copy, the marked text and its copy, the word, and where focus was.
    expect(
      await page.evaluate(
        '(({ nths, bind, bindNth, place, focus }) => ({ nths, bind: bind.bind, bindNth, place, focus: focus === document.body }))(window.__picks[0])'
      )
    ).toEqual({
      nths: [2],
      bind: 'title',
      bindNth: 1,
      place: { text: 'Same words', caret: 5, char: 5, within: [0], withinBind: 1 },
      focus: true
    });
    // The page was asked as a click there names what it is on: its parts, slots and marked text too.
    expect((await insides())[1].got).toEqual(['mode:preview', expect.stringMatching(/^pointAt:\d+,\d+:parts$/)]);
    // Each press of a double-click, then the double-click, as the canvas's own page reports them.
    const phone = await pageBox('phone');
    await page.mouse.dblclick(phone.x + 20, phone.y + 24);
    const at = await onPage('phone', 20, 24);
    await poll(async () => (await picks()).length).toBe(4);
    expect((await picks()).slice(1)).toEqual([
      { size: 'phone', double: false, deep: false, at },
      { size: 'phone', double: false, deep: false, at },
      { size: 'phone', double: true, deep: false, at }
    ]);
    // Alt (or Cmd) goes deep, as on the canvas.
    await page.keyboard.down('Alt');
    await page.mouse.click(phone.x + 20, phone.y + 24);
    await page.keyboard.up('Alt');
    await poll(async () => (await picks()).at(-1)).toEqual({ size: 'phone', double: false, deep: true, at });
    // The pages themselves take no pointer, and nothing reached the desktop's.
    expect(
      await page.evaluate("[...document.querySelectorAll('.size-compare iframe')].map((e) => getComputedStyle(e).pointerEvents)")
    ).toEqual(Array(3).fill('none'));
    expect((await insides())[0].got).toEqual(['mode:preview']);
  });

  it('asks nothing of a size’s page in Preview, while a comment pin is placed, or of a page kept while the next settles', async () => {
    await open();
    const box = await pageBox('desktop');
    expect(await page.locator('.size-compare-page[data-pickable]').count()).toBe(3);
    await set({ mode: 'preview' });
    expect(await page.locator('.size-compare-page[data-pickable]').count()).toBe(0);
    await page.mouse.click(box.x + 10, box.y + 10);
    await set({ mode: 'edit', commentMode: { workspaceKey: 'w1' } });
    expect(await page.locator('.size-compare-page[data-pickable]').count()).toBe(0);
    await page.mouse.click(box.x + 10, box.y + 10);
    await set({ commentMode: null });
    // The canvas arrived at another page: the sizes keep the last one until the run of changes settles, and it is not
    // the page the canvas shows, so a press there picks nothing.
    await arrive('/next/');
    expect(await page.locator('.size-compare-page[data-pickable]').count()).toBe(0);
    await page.mouse.click(box.x + 10, box.y + 10);
    // Nor while the canvas's own page is on its way.
    await poll(async () => (await frames()).map((f) => f.src)).toEqual(Array(3).fill(`${PREVIEW}/next/`));
    await ready(3);
    await set({ frameReady: false });
    expect(await page.locator('.size-compare-page[data-pickable]').count()).toBe(0);
    await page.mouse.click(box.x + 10, box.y + 10);
    await page.waitForTimeout(200);
    expect(await picks()).toEqual([]);
    for (const inside of await insides()) expect(inside.got.filter((g) => g.startsWith('pointAt'))).toEqual([]);
    // The canvas there again: the new page's sizes take a press.
    await set({ frameReady: true });
    await page.mouse.click(box.x + 10, box.y + 10);
    await poll(async () => (await picks()).map((p) => p.size)).toEqual(['desktop']);
  });

  it('lets an answer go that comes after a later press was answered, or after its page stopped taking presses', async () => {
    await open();
    const [, , phoneFrame] = await frames();
    const phoneInside = page.frame({ name: phoneFrame.name })!;
    const phone = await pageBox('phone');
    const tablet = await pageBox('tablet');
    // The phone's page is slow to answer; the tablet's answers the press made after it first.
    await phoneInside.evaluate('window.__hold = true');
    await page.mouse.click(phone.x + 20, phone.y + 24);
    await poll(async () => (await insides())[2].got.some((g) => g.startsWith('pointAt'))).toBe(true);
    await page.mouse.click(tablet.x + 50, tablet.y + 30);
    await poll(async () => (await picks()).map((p) => p.size)).toEqual(['tablet']);
    await phoneInside.evaluate('window.__release()');
    await page.waitForTimeout(150);
    expect((await picks()).map((p) => p.size)).toEqual(['tablet']);
    // Where focus was is taken as the press is made: a field focused while the page answers is not it.
    await phoneInside.evaluate('window.__hold = true');
    await page.mouse.click(phone.x + 20, phone.y + 24);
    await page.evaluate("(() => { const f = document.createElement('input'); f.id = 'meanwhile'; document.body.append(f); f.focus(); })()");
    await phoneInside.evaluate('window.__release()');
    await poll(async () => (await picks()).map((p) => p.size)).toEqual(['tablet', 'phone']);
    expect(await page.evaluate("window.__picks.at(-1).focus === document.body && document.activeElement.id === 'meanwhile'")).toBe(true);
    await page.evaluate("document.getElementById('meanwhile').remove()");
    // Asked, then Preview and back to Edit before the answer: the press was made before, and is let go.
    const asked = async () => (await insides())[2].got.filter((g) => g.startsWith('pointAt')).length;
    const before = await asked();
    await phoneInside.evaluate('window.__hold = true');
    await page.mouse.click(phone.x + 20, phone.y + 24);
    await poll(asked).toBe(before + 1);
    await set({ mode: 'preview' });
    await set({ mode: 'edit' });
    await phoneInside.evaluate('window.__release()');
    await page.waitForTimeout(150);
    expect((await picks()).map((p) => p.size)).toEqual(['tablet', 'phone']);
    // A press answered in its turn is handed on.
    await page.mouse.click(phone.x + 20, phone.y + 24);
    await poll(async () => (await picks()).map((p) => p.size)).toEqual(['tablet', 'phone', 'phone']);
  });

  it('outlines the canvas’s selection where each size shows it, at that size’s scale, and none where it is hidden', async () => {
    await open();
    const [, , phone] = await frames();
    await page.frame({ name: phone.name })!.evaluate('window.__box = null');
    const desc = { ctx: 'page', node: 'hero' };
    await share(desc);
    // Each size's page is asked to measure it.
    await poll(async () => (await insides()).map((i) => i.got)).toEqual(Array(3).fill(['mode:preview', `track:${JSON.stringify(desc)}`]));
    const outlines = (size: string) => page.locator(`.size-compare-card[data-size="${size}"] .size-compare-selected`);
    await poll(() => outlines('desktop').count()).toBe(1);
    await poll(() => outlines('tablet').count()).toBe(1);
    // The phone's page hides it at that width: nothing is outlined there.
    expect(await outlines('phone').count()).toBe(0);
    for (const size of ['desktop', 'tablet']) {
      const scale = await scaleOf(size);
      const at = await page.evaluate(
        `[...document.querySelectorAll('.size-compare-card[data-size="${size}"] .size-compare-selected')].map((e) => [e.style.left, e.style.top, e.style.width, e.style.height].map(parseFloat))`
      );
      // In whole pixels, as the canvas draws it.
      const left = Math.round(10 * scale);
      const top = Math.round(20 * scale);
      expect(at).toEqual([[left, top, Math.round(210 * scale) - left, Math.round(60 * scale) - top]]);
    }
    // Nothing selected: the outlines go.
    await share(null);
    await poll(() => page.locator('.size-compare-selected').count()).toBe(0);
    // In Preview the sizes outline nothing, as the canvas draws nothing of the editor's.
    await share(desc);
    await poll(() => page.locator('.size-compare-selected').count()).toBe(2);
    await set({ mode: 'preview' });
    await poll(() => page.locator('.size-compare-selected').count()).toBe(0);
    // Back in Edit, and on a new page: each size's new page is told the selection as it says it is ready.
    await set({ mode: 'edit' });
    await arrive('/next/');
    await poll(async () => (await frames()).map((f) => f.src)).toEqual(Array(3).fill(`${PREVIEW}/next/`));
    await ready(3);
    await poll(async () => (await insides()).map((i) => i.got)).toEqual(Array(3).fill(['mode:preview', `track:${JSON.stringify(desc)}`]));
    await poll(() => page.locator('.size-compare-selected').count()).toBe(3);
  });

  it('shows the canvas’s selection on every size’s page when asked, from the pointer or the keyboard, and says where a width hides it (#5874)', async () => {
    await open();
    const [, , phone] = await frames();
    await page.frame({ name: phone.name })!.evaluate('window.__box = null');
    const button = page.getByTestId('size-compare-show-selection');
    const absent = () => page.locator('.size-compare-absent').allInnerTexts();
    // Nothing selected: nothing to show, and nothing is asked of the pages.
    expect(await button.getAttribute('aria-disabled')).toBe('true');
    await button.click({ force: true });
    const desc = { ctx: 'page', node: 'approach' };
    const tracked = ['mode:preview', `track:${JSON.stringify(desc)}`];
    const shown = `scrollTo:${JSON.stringify({ desc, show: true })}`;
    await share(desc);
    await poll(async () => (await insides()).map((i) => i.got)).toEqual(Array(3).fill(tracked));
    expect(await button.getAttribute('aria-disabled')).toBeNull();
    // Asked from the pointer, focus stays where the author was working (the canvas, a text being edited).
    await page.evaluate(
      `(() => { const keep = document.createElement('input'); keep.id = 'keep'; document.body.append(keep); keep.focus(); })()`
    );
    await button.click();
    expect(await page.evaluate('document.activeElement?.id')).toBe('keep');
    // Every size's page is asked to bring the selection into view, as Layers shows it on the canvas.
    await poll(async () => (await insides()).map((i) => i.got)).toEqual(Array(3).fill([...tracked, shown]));
    // The phone's width hides it: that size says so, and only that one.
    await poll(absent).toEqual([expect.stringMatching(/^Phone:\s*The selection is hidden at this size\.$/)]);
    expect(await page.locator('.size-compare-card[data-size="phone"] .size-compare-absent').count()).toBe(1);
    // From the keyboard: the same action, again, from its button.
    await button.focus();
    await page.keyboard.press('Enter');
    await poll(async () => (await insides()).map((i) => i.got)).toEqual(Array(3).fill([...tracked, shown, shown]));
    // Another selection: the note was about the last one, and nothing scrolls until asked again.
    const other = { ctx: 'page', node: 'services' };
    await share(other);
    await poll(absent).toEqual([]);
    await poll(async () => (await insides()).map((i) => i.got.at(-1))).toEqual(Array(3).fill(`track:${JSON.stringify(other)}`));
    // In Preview there is no selection to show: the action goes.
    await set({ mode: 'preview' });
    expect(await button.count()).toBe(0);
  });

  it('shows the selection on a size asked while its page loads, once that page is ready, however long it takes (#5874)', async () => {
    await open();
    const desc = { ctx: 'page', node: 'approach' };
    await share(desc);
    // The next page answers slowly: past the few seconds a page loading again is given.
    await page.route(`${PREVIEW}/slow/**`, async (route) => {
      await new Promise((done) => setTimeout(done, 3500));
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: PREVIEW_PAGE('/slow/') });
    });
    await arrive('/slow/');
    await poll(async () => (await frames()).map((f) => f.src)).toEqual(Array(3).fill(`${PREVIEW}/slow/`));
    expect(await page.locator('.size-compare-page[data-state="ready"]').count()).toBe(0);
    await page.getByTestId('size-compare-show-selection').click();
    await ready(3);
    await poll(async () => (await insides()).map((i) => i.got)).toEqual(
      Array(3).fill(['mode:preview', `track:${JSON.stringify(desc)}`, `scrollTo:${JSON.stringify({ desc, show: true })}`])
    );
  });

  it('marks the size the canvas shows as the one being edited, one at a time, and as on the canvas in Preview; none at a width of the author’s own', async () => {
    await open();
    // The sizes marked, by their look and by what they tell assistive technology, each on its own.
    const active = () =>
      page.evaluate(
        `({ look: [...document.querySelectorAll('.size-compare-card.active')].map((c) => c.dataset.size), current: [...document.querySelectorAll('.size-compare-card[aria-current]')].map((c) => [c.dataset.size, c.getAttribute('aria-current')]) })`
      );
    const marked = (size: string | null, editing = true) => ({
      look: size && editing ? [size] : [],
      current: size ? [[size, 'true']] : []
    });
    expect(await active()).toEqual(marked('desktop'));
    await set({ viewport: 390 });
    expect(await active()).toEqual(marked('phone'));
    await set({ viewport: 1000 });
    expect(await active()).toEqual(marked(null));
    // Preview: the size on the canvas is still the current one, not one being edited.
    await set({ viewport: 834, mode: 'preview' });
    expect(await active()).toEqual(marked('tablet', false));
    expect(await page.locator('.size-compare-card[data-size="tablet"] .size-compare-show').innerText()).toBe('On the canvas');
    await set({ mode: 'edit' });
    expect(await active()).toEqual(marked('tablet'));
    // Site styles change every size, so none is marked as the one edited while their panel shows (#5909).
    await set({ dockOpen: true, rightTab: 'styles' });
    expect(await active()).toEqual(marked('tablet', false));
    expect(await page.locator('.size-compare-card[data-size="tablet"] .size-compare-show').innerText()).toBe('On the canvas');
    await set({ rightTab: 'inspect' });
    expect(await active()).toEqual(marked('tablet'));
  });

  it('says when a size’s page did not load, and only that size', async () => {
    await open();
    const [, tablet] = await frames();
    await emit('preview:load-failed', { url: '', frame: tablet.name });
    await poll(() => page.locator('.size-compare-card[data-size="tablet"] [role="status"]').count()).toBe(1);
    expect(await page.locator('.size-compare-card[data-size="tablet"] [role="status"]').innerText()).toMatch(
      /Tablet:\s*The page did not load/
    );
    expect(await page.locator('.size-compare [role="status"]').count()).toBe(1);
    // A failure of a frame that is no size's is not the pane's.
    await emit('preview:load-failed', { url: '', frame: 'canvas' });
    expect(await page.locator('.size-compare [role="status"]').count()).toBe(1);
  });

  it('retries one size that did not load and leaves the other pages where they are (#6984)', async () => {
    await open();
    await ready(3);
    const [desktop, tablet] = await frames();
    await page.frame({ name: desktop.name })!.evaluate('window.__kept = 1');
    await emit('preview:load-failed', { url: '', frame: tablet.name });
    const retry = page.locator('.size-compare-card[data-size="tablet"] .size-compare-retry');
    await poll(() => retry.count()).toBe(1);
    expect(await page.locator('.size-compare-retry').count()).toBe(1);
    await retry.focus();
    await page.keyboard.press('Enter');
    // The retried size loads again and clears its warning; the others were never reloaded.
    await ready(3);
    expect(await page.locator('.size-compare [role="status"]').count()).toBe(0);
    expect(await page.frame({ name: desktop.name })!.evaluate('window.__kept')).toBe(1);
    // A second failure offers another try.
    await emit('preview:load-failed', { url: '', frame: tablet.name });
    await poll(() => page.locator('.size-compare-card[data-size="tablet"] .size-compare-retry').count()).toBe(1);
    expect(await page.evaluate('document.activeElement?.className')).toBe('size-compare-retry');
  });
});

/**
 * Compare sizes (#5380) from the canvas's side, with the real Canvas and store in a real browser over a frame that
 * speaks the bridge's protocol: the canvas notes the page its own frame arrives at (State.canvasAt), which the pane's
 * frames follow, and never one that answered an error; and a passive frame of the same preview, even one that speaks
 * for the canvas's session, is never heard by the canvas, so its frame alone selects, edits and reports. A press in a
 * size (#5506, lib/compare-pick) is the canvas's own pick at that size: its width, its scope, its selection, and a
 * double-click's edit begun on the canvas's page once it is laid out at that width.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Frame, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { descOf } from '@shared/model';
import type { ElementRef } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://size-compare-canvas.test';
const PREVIEW = 'http://preview.size-compare-canvas.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Canvas } from ${src('renderer/src/panels/Canvas')};`,
  `import { useStore, setState } from ${src('renderer/src/store')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  `import { comparePick, compareSelection } from ${src('renderer/src/lib/compare-pick')};`,
  'window.comparePick = comparePick;',
  'window.compareSelection = compareSelection;',
  'window.mount = (state, packs) => {',
  '  registerPacks(packs);',
  '  flushSync(() => useStore.setState({',
  `    screen: 'editor', mode: 'edit', zoom: 1, viewport: 900, compareSizes: true, runtime: { state: 'ready', url: ${JSON.stringify(PREVIEW)} }, pageId: state.site.homePageId,`,
  "    snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], conflicts: [], diagnostics: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(Canvas)));",
  '};',
  'window.so = {',
  '  update: (patch) => flushSync(() => setState(patch)),',
  '  set: (patch) => flushSync(() => useStore.setState(patch)),',
  '  get: (key) => useStore.getState()[key]',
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

/** A page of the preview: sends reports as the preview's bridge does, for the session it is given (its own by default). */
const PAGE = `<!doctype html><meta charset="utf-8"><title>Home</title><body><script>
  window.send = (type, payload, session = window.name) =>
    parent.postMessage({ protocolVersion: 1, sessionId: session, navigationId: 'nav-1', revision: 1, type, payload }, '*');
  // What the editor sends this page.
  window.__got = [];
  addEventListener('message', (e) => {
    if (e.data && e.data.sessionId === window.name) window.__got.push({ type: e.data.type, payload: e.data.payload });
  });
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
        name: 'size-compare-canvas',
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

describe.skipIf(!browserInstalled)('the canvas’s side of Compare sizes (#5380)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let frame: Frame;
  let errors: string[];
  let state: ReturnType<typeof createStarterState>;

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
    state = createStarterState('business', 'Compare', false);
    await page.evaluate(([s, packs]) => (globalThis as unknown as { mount(s: unknown, p: unknown): void }).mount(s, packs), [
      state,
      listThemes()
    ] as unknown[]);
    await page.locator('iframe[title="Website preview"]').waitFor({ state: 'attached' });
    await expect.poll(() => page.frames().some((f) => f.url().startsWith(PREVIEW + '/'))).toBe(true);
    frame = page.frames().find((f) => f.url().startsWith(PREVIEW + '/'))!;
    await frame.waitForFunction("typeof window.send === 'function'");
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const send = (on: Frame, type: string, payload: Record<string, unknown>, session?: string) =>
    on.evaluate(
      ([t, p, s]) => (globalThis as unknown as { send(t: string, p: unknown, s?: string): void }).send(t as string, p, s ?? undefined),
      [type, payload, session ?? null] as const
    );
  const get = (key: string) => page.evaluate((k) => (globalThis as unknown as { so: { get(k: string): unknown } }).so.get(k), key);
  const set = (patch: Record<string, unknown>) =>
    page.evaluate((p) => (globalThis as unknown as { so: { set(p: unknown): void } }).so.set(p), patch);
  const home = () => state.pages[state.site.homePageId].route;
  const settle = () => page.evaluate('new Promise((r) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 50))');

  it('notes the page its frame arrives at, with its query, on the preview server and in the opening it is in', async () => {
    expect(await get('canvasAt')).toBeNull();
    await send(frame, 'ready', { path: home(), title: 'Home' });
    await page.locator('main.canvas[data-frame="ready"]').waitFor();
    expect(await get('canvasAt')).toEqual({ opening: 'w', url: PREVIEW, path: home(), error: false });
    // In Preview, a visitor's link moves the canvas on, and the pane with it, to the same query a loader reads.
    const other = Object.values(state.pages).find((p) => p.id !== state.site.homePageId)!;
    await set({ mode: 'preview' });
    await send(frame, 'navigated', { path: other.route, address: `${other.route}?q=chairs` });
    await expect.poll(() => get('canvasAt')).toEqual({ opening: 'w', url: PREVIEW, path: `${other.route}?q=chairs`, error: false });
    // A full load at an address too.
    await send(frame, 'ready', { path: '/item/%2F/', address: '/item/%252F/', title: 'Item' });
    await expect.poll(() => get('canvasAt')).toEqual({ opening: 'w', url: PREVIEW, path: '/item/%252F/', error: false });
  });

  it('notes a page that answered an error where the canvas stays on it, and that page again once it works', async () => {
    await send(frame, 'ready', { path: home(), title: 'Home' });
    await page.locator('main.canvas[data-frame="ready"]').waitFor();
    const at = { opening: 'w', url: PREVIEW, path: home(), error: false };
    // The page the editor shows, loaded in full as an error page (not served yet, or broken): the canvas stays on it
    // while it tries again, and so do the sizes; the page working later is a new arrival.
    await send(frame, 'ready', { path: home(), title: 'Error 500', status: 500, address: `${home()}?v=1` });
    await expect.poll(() => get('canvasAt')).toEqual({ ...at, path: `${home()}?v=1`, error: true });
    await send(frame, 'ready', { path: home(), title: 'Home' });
    await expect.poll(() => get('canvasAt')).toEqual(at);
    // Left for another page while it answers an error: forgotten at once, so no size loads it on the canvas's way out.
    await send(frame, 'ready', { path: home(), title: 'Error 500', status: 500 });
    await expect.poll(() => get('canvasAt')).toEqual({ ...at, error: true });
    const other = Object.values(state.pages).find((p) => p.id !== state.site.homePageId)!;
    await set({ pageId: other.id });
    await expect.poll(() => get('canvasAt')).toBeNull();
    await set({ pageId: state.site.homePageId });
    await send(frame, 'ready', { path: home(), title: 'Home' });
    // A visitor's link to a page the site doesn't have: that is where the canvas is, so the sizes show it too.
    await set({ mode: 'preview' });
    await send(frame, 'navigated', { path: '/gone/', error: true });
    await expect.poll(() => get('canvasAt')).toEqual({ ...at, path: '/gone/', error: true });
    // The same address working (the page made since): a new arrival, so the sizes load it again.
    await send(frame, 'navigated', { path: '/gone/' });
    await expect.poll(() => get('canvasAt')).toEqual({ ...at, path: '/gone/' });
    // A link to the editor's own page with a query its loader answers with an error.
    await send(frame, 'navigated', { path: home(), address: `${home()}?id=missing`, error: true });
    await expect.poll(() => get('canvasAt')).toEqual({ ...at, path: `${home()}?id=missing`, error: true });
  });

  it('never notes a page the canvas is sending its frame on from', async () => {
    await send(frame, 'ready', { path: home(), title: 'Home' });
    await page.locator('main.canvas[data-frame="ready"]').waitFor();
    // A document a visitor opened in full that loads after Edit began: the canvas sends it back to the editor's page.
    await send(frame, 'ready', { path: '/elsewhere/', title: 'Elsewhere' });
    await settle();
    expect(await get('canvasAt')).toEqual({ opening: 'w', url: PREVIEW, path: home(), error: false });
    // And one it opened in place: the canvas follows it, and sends it back.
    await send(frame, 'navigated', { path: '/archive/' });
    await settle();
    expect(await get('canvasAt')).toEqual({ opening: 'w', url: PREVIEW, path: home(), error: false });
  });

  it('forgets where its last frame was as a new frame replaces it', async () => {
    await send(frame, 'ready', { path: home(), title: 'Home' });
    await page.locator('main.canvas[data-frame="ready"]').waitFor();
    expect(await get('canvasAt')).not.toBeNull();
    // The preview server restarted at another address: nothing is known of its page until the new frame says.
    await set({ runtime: { state: 'ready', url: `${PREVIEW}/restarted` } });
    await expect.poll(() => get('canvasAt')).toBeNull();
  });

  it('hears nothing from a passive frame of the same preview, even one speaking for the canvas’s session', async () => {
    await send(frame, 'ready', { path: home(), title: 'Home' });
    await page.locator('main.canvas[data-frame="ready"]').waitFor();
    const session = (await page.locator('iframe[title="Website preview"]').getAttribute('name'))!;
    // A size's frame beside the canvas, named as a measuring frame, as Compare sizes names its own.
    await page.evaluate(
      `(() => { const el = document.createElement('iframe'); el.name = 'so-measure-passive'; el.src = ${JSON.stringify(`${PREVIEW}/passive/`)}; document.body.append(el); })()`
    );
    await expect.poll(() => page.frames().some((f) => f.name() === 'so-measure-passive')).toBe(true);
    const passive = page.frames().find((f) => f.name() === 'so-measure-passive')!;
    await passive.waitForFunction("typeof window.send === 'function'");
    const before = { at: await get('canvasAt'), ready: await get('frameReady'), motion: await get('canvasReducedMotion') };
    for (const as of [undefined, session]) {
      await send(passive, 'ready', { path: '/passive/', title: 'Passive' }, as);
      await send(passive, 'navigated', { path: '/passive/' }, as);
      await send(passive, 'motion', { reduce: !before.motion }, as);
    }
    await settle();
    expect({ at: await get('canvasAt'), ready: await get('frameReady'), motion: await get('canvasReducedMotion') }).toEqual(before);
    // The same report from the canvas's own frame is heard: the check above is not passing for want of a handler.
    await send(frame, 'motion', { reduce: !before.motion });
    await expect.poll(() => get('canvasReducedMotion')).toBe(!before.motion);
  });

  it('says above the page that Site styles change every size, and which size is styled alone without them (#5909)', async () => {
    await send(frame, 'ready', { path: home(), title: 'Home' });
    await page.locator('main.canvas[data-frame="ready"]').waitFor();
    const label = page.locator('.frame-width-label:not(.measure)');
    const says = (text: string) => expect.poll(async () => (await label.textContent())?.trim()).toBe(text);
    for (const [viewport, styleScope, words] of [
      [390, 'phone', 'Styling phones only'],
      [834, 'tablet', 'Styling tablets only'],
      [1920, 'wide', 'Styling wide screens only']
    ] as const) {
      await set({ viewport, styleScope, dockOpen: false, rightTab: 'inspect' });
      await says(words);
      await set({ dockOpen: true, rightTab: 'styles' });
      await says('Site styles change every size');
      // The Inspector says the size itself, and still styles the one chosen before.
      await set({ rightTab: 'inspect' });
      await says('');
      expect(await get('styleScope')).toBe(styleScope);
      await set({ dockOpen: false });
      await says(words);
    }
    // All sizes on a phone's preview says it too; the desktop, where a page is designed, needs no label.
    await set({ viewport: 390, styleScope: 'base', dockOpen: true, rightTab: 'styles' });
    await says('Site styles change every size');
    // Enter Preview through the editor's store action. A raw state patch can
    // leave the dock open until an unrelated update puts the panels away.
    const update = (patch: Record<string, unknown>) =>
      page.evaluate((p) => (globalThis as unknown as { so: { update(p: unknown): void } }).so.update(p), patch);
    // Preview puts the panels away. Wait for that change, then open Site styles in
    // Preview. Otherwise we can read the last label from Edit as the panel closes.
    await update({ mode: 'preview' });
    expect(await get('dockOpen')).toBe(false);
    await says('');
    await update({ dockOpen: true, rightTab: 'styles' });
    expect(await get('dockOpen')).toBe(true);
    await says('Site styles change every size');
    await label.hover();
    await expect
      .poll(() => page.locator('.tip').textContent())
      .toContain('Changes in Site styles reach every screen size, not only the one previewed');
    await update({ mode: 'edit', viewport: 1280 });
    await says('');
    // Desktop styled alone is one size as well.
    await set({ styleScope: 'desktop' });
    await says('Site styles change every size');
    await set({ dockOpen: false });
    await says('Styling desktops only');
  });

  /** The home page's hero, as a reference and as the page names it. */
  const hero = (): { ref: ElementRef; desc: ReturnType<typeof descOf> } => {
    const nodeId = state.pages[state.site.homePageId].rootIds[0];
    const ref: ElementRef = { owner: { kind: 'page', id: state.site.homePageId }, instancePath: [], nodeId };
    return { ref, desc: descOf(state, ref) };
  };
  const pickIn = (pick: Record<string, unknown>) =>
    page.evaluate((p) => (globalThis as unknown as { comparePick(p: unknown): boolean }).comparePick(p), pick);
  /** What the canvas's page was sent, of one kind. */
  const sent = (type: string) =>
    frame.evaluate(
      (t) => (globalThis as unknown as { __got: Array<{ type: string; payload: unknown }> }).__got.filter((m) => m.type === t),
      type
    ) as Promise<Array<{ type: string; payload: Record<string, unknown> }>>;
  const ready = async () => {
    await send(frame, 'ready', { path: home(), title: 'Home' });
    await page.locator('main.canvas[data-frame="ready"]').waitFor();
  };

  it('takes a press in a size as its own pick there: that size on the canvas, styled, and what was pressed selected (#5506)', async () => {
    await ready();
    const { ref, desc } = hero();
    expect(desc).not.toBeNull();
    const shown = (await get('showSelection')) as number;
    // Phone, Tablet, then Desktop: each puts its width on the canvas and styles it as choosing the size does (Desktop
    // styles All sizes, #4139), and selects what was pressed, shown on the canvas.
    const steps: Array<[string, number, string]> = [
      ['phone', 390, 'phone'],
      ['tablet', 834, 'tablet'],
      ['desktop', 1280, 'base']
    ];
    for (const [i, [size, width, scope]] of steps.entries()) {
      expect(await pickIn({ size, double: false, deep: false, chain: [desc] })).toBe(true);
      expect([await get('viewport'), await get('styleScope')]).toEqual([width, scope]);
      expect(await get('selection')).toEqual(ref);
      expect(await get('showSelection')).toBe(shown + i + 1);
    }
    // The canvas says what it selected as the page names it, for every size to outline.
    await expect.poll(() => page.evaluate('window.compareSelection()')).toEqual(desc);
    // All sizes chosen meanwhile at the phone's width: a press in Phone styles Phone again, as choosing the size does.
    expect(await pickIn({ size: 'phone', double: false, deep: false, chain: [desc] })).toBe(true);
    await set({ styleScope: 'base' });
    expect(await pickIn({ size: 'phone', double: false, deep: false, chain: [desc] })).toBe(true);
    expect(await get('styleScope')).toBe('phone');
    // A press on none of the project's elements selects nothing, as one on the canvas does.
    expect(await pickIn({ size: 'phone', double: false, deep: false, chain: [] })).toBe(true);
    expect(await get('selection')).toBeNull();
    await expect.poll(() => page.evaluate('window.compareSelection()')).toBeNull();
  });

  it('takes no press from a size in Preview, while a comment pin is placed, or of an element gone from the project', async () => {
    await ready();
    const { desc } = hero();
    const before = { viewport: await get('viewport'), scope: await get('styleScope'), selection: await get('selection') };
    const now = async () => ({ viewport: await get('viewport'), scope: await get('styleScope'), selection: await get('selection') });
    await set({ mode: 'preview' });
    expect(await pickIn({ size: 'phone', double: false, deep: false, chain: [desc] })).toBe(false);
    expect(await now()).toEqual(before);
    await set({ mode: 'edit', commentMode: { workspaceKey: 'w' } });
    expect(await pickIn({ size: 'phone', double: false, deep: false, chain: [desc] })).toBe(false);
    expect(await now()).toEqual(before);
    await set({ commentMode: null });
    expect(await pickIn({ size: 'phone', double: false, deep: false, chain: [{ ...desc, node: 'n_gone' }] })).toBe(false);
    expect(await now()).toEqual(before);
  });

  it('begins a double-click’s edit on the canvas once its page is laid out at that size, on the copy and word pressed', async () => {
    await ready();
    const { ref, desc } = hero();
    const bind = { ...desc, bind: 'heading' };
    const words = { text: 'Calm, considered spaces for everyday life', caret: 7, char: 7 };
    // The words are in the third of the marked text's text nodes that hold them (`withinBind`); `within` counts them in
    // the chain's elements, which this text, marked by its code, is not edited in.
    const place = { ...words, within: [5], withinBind: 2 };
    expect(await pickIn({ size: 'phone', double: true, deep: false, chain: [desc], bind, bindNth: 1, place })).toBe(true);
    expect(await get('viewport')).toBe(390);
    expect(await get('selection')).toEqual(ref);
    // Still laid out at the canvas's last width: the edit waits, so it begins on the copy that shows at the phone's.
    await send(frame, 'rects', { viewport: { width: 900, height: 700, scrollY: 0 } });
    await settle();
    expect(await sent('beginTextEdit')).toEqual([]);
    await send(frame, 'rects', { viewport: { width: 390, height: 700, scrollY: 0 } });
    await expect.poll(() => sent('beginTextEdit')).toHaveLength(1);
    const [begun] = await sent('beginTextEdit');
    expect(begun.payload).toMatchObject({ desc: bind });
    expect(begun.payload.from).toEqual({ nth: 1, place: { ...words, nth: 2 } });
    expect(begun.payload.hit).toBeUndefined();
    // At that width already: a double-click there begins at once. Named with no word, it names none.
    expect(await pickIn({ size: 'phone', double: true, deep: false, chain: [desc], bind, bindNth: 0 })).toBe(true);
    await expect.poll(() => sent('beginTextEdit')).toHaveLength(2);
    expect((await sent('beginTextEdit'))[1].payload).toMatchObject({ desc: bind, from: { nth: 0 } });
    expect((await sent('beginTextEdit'))[1].payload.from).toEqual({ nth: 0 });
  });

  it('begins no edit when the keyboard has moved on since the double-click was made', async () => {
    await ready();
    const { desc } = hero();
    const bind = { ...desc, bind: 'heading' };
    await send(frame, 'rects', { viewport: { width: 390, height: 700, scrollY: 0 } });
    // A field took the keyboard after the double-click was made with it on the page: the edit leaves it there.
    const pick = JSON.stringify({ size: 'phone', double: true, deep: false, chain: [desc], bind });
    const moved = await page.evaluate(
      `(() => { const field = document.createElement('input'); field.id = 'moved-on'; document.body.append(field); field.focus(); const taken = window.comparePick({ ...${pick}, focus: document.body }); return { taken, still: document.activeElement === field }; })()`
    );
    expect(moved).toEqual({ taken: true, still: true });
    await settle();
    expect(await sent('beginTextEdit')).toEqual([]);
    // Made with the keyboard where it still is: the edit begins.
    const kept = await page.evaluate(`window.comparePick({ ...${pick}, focus: document.activeElement })`);
    expect(kept).toBe(true);
    await expect.poll(() => sent('beginTextEdit')).toHaveLength(1);
    await page.evaluate("document.getElementById('moved-on')?.remove()");
  });

  it('lets a double-click’s waiting edit go once another press comes, or the canvas never gets to that width', async () => {
    await ready();
    const { desc } = hero();
    const bind = { ...desc, bind: 'heading' };
    expect(await pickIn({ size: 'tablet', double: true, deep: false, chain: [desc], bind })).toBe(true);
    // Another press in a size meanwhile: the edit is not the one wanted now.
    expect(await pickIn({ size: 'phone', double: false, deep: false, chain: [desc] })).toBe(true);
    await send(frame, 'rects', { viewport: { width: 834, height: 700, scrollY: 0 } });
    await send(frame, 'rects', { viewport: { width: 390, height: 700, scrollY: 0 } });
    await settle();
    expect(await sent('beginTextEdit')).toEqual([]);
    // The selection changed elsewhere (Layers) while it waited: nothing is edited when the width comes.
    expect(await pickIn({ size: 'tablet', double: true, deep: false, chain: [desc], bind })).toBe(true);
    await set({ selection: null });
    await send(frame, 'rects', { viewport: { width: 834, height: 700, scrollY: 0 } });
    await settle();
    expect(await sent('beginTextEdit')).toEqual([]);
  });
});

/**
 * The editor's top bar clears macOS's traffic lights by its 12px wherever the window says they end (#3384). On macOS 26
 * the buttons are larger and more widely spaced, ending about 10px further right than the 68px the bar used to assume,
 * so SiteOrigin Studio mark sat about 2px from the zoom button. The window controls overlay (Electron's, on macOS) reports
 * where they end; the toolbar, the loading outline and the toolbar's tiers all follow it. The real toolbar and
 * outline, with the app's own styles, run in a real browser with a stand-in for the overlay.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://mac-traffic-lights.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Toolbar } from ${renderer('panels/Toolbar')};`,
  `import { EditorSkeleton } from ${renderer('components/EditorSkeleton')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { markWindowChrome } from ${renderer('lib/window-chrome')};`,
  'markWindowChrome();',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'layers', pageId: state.site.homePageId, remote: { phase: 'idle', ended: null }, live: { phase: 'idle', lastError: null }, liveClock: null, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], publishStatus: null, diagnostics: [], history: { canUndo: false, canRedo: false } }, notes: { notes: [], guestNotes: true, opening: 'w1' }, selection: null }));",
  "flushSync(() => createRoot(document.getElementById('toolbar')).render(h(Toolbar)));",
  "flushSync(() => createRoot(document.getElementById('skeleton')).render(h(EditorSkeleton, { name: 'Test Studio' })));"
].join('\n');

/**
 * The preload bridge on macOS, every other call answering nothing, and Electron's window controls overlay there, as it
 * reports itself: the title bar area starts at `overlay.x` (CSS pixels, the lights' 16px inset past the last button)
 * and runs to the window's right edge; `x` 0 is a window that has not reported it yet. `__zoom` is the window's zoom.
 */
const bridge = (x: number, visible: boolean) => `
  const overlay = new EventTarget();
  overlay.visible = ${visible};
  overlay.x = ${x};
  overlay.getTitlebarAreaRect = () => (overlay.visible && overlay.x ? { x: overlay.x, y: 0, width: innerWidth - overlay.x, height: 48 } : { x: 0, y: 0, width: 0, height: 0 });
  Object.defineProperty(navigator, 'windowControlsOverlay', { value: overlay, configurable: true });
  window.__zoom = 1;
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : key === 'zoomFactor' ? () => window.__zoom : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.builder = any('');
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
        name: 'mac-traffic-lights',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('The toolbar did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

describe.skipIf(!browserInstalled)('the top bar clears macOS’s traffic lights (#3384)', { timeout: 120_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page | null = null;
  let errors: string[] = [];
  const project = JSON.stringify(createStarterState('business', 'Test Studio', false)).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    page = null;
    expect(errors).toEqual([]);
  });

  /**
   * The editor at `width`, with the window reporting its traffic lights ending at `end` at 100% zoom (null: not
   * reported yet, the overlay hidden as a window that has not shown says it is).
   */
  async function open(width: number, end: number | null): Promise<Page> {
    errors = [];
    const context = await browser.newContext({ viewport: { width, height: 800 }, reducedMotion: 'reduce' });
    const p = await context.newPage();
    page = p;
    p.on('pageerror', (e) => errors.push(e.message));
    await p.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="toolbar"></div><div id="skeleton"></div><script>${bridge(end === null ? 0 : end + 16, end !== null)}window.__project = ${project};</script><script src="/app.js"></script>`
      });
    });
    await p.goto(`${SITE}/`);
    await p.locator('.toolbar-mark').waitFor();
    await p.locator('.sk-toolbar').waitFor();
    return p;
  }

  /** Where SiteOrigin Studio mark starts in the toolbar and in the loading outline, each one's tier, and the room `--chrome-start` keeps. */
  const bar = (p: Page) =>
    p.evaluate(`(() => ({
      mark: Math.round(document.querySelector('.toolbar-mark').getBoundingClientRect().left),
      outline: Math.round(document.querySelector('.sk-toolbar-start .sk-icon').getBoundingClientRect().left),
      tier: document.querySelector('.toolbar').getAttribute('data-tier'),
      outlineTier: document.querySelector('.sk-toolbar').getAttribute('data-tier'),
      room: getComputedStyle(document.documentElement).getPropertyValue('--chrome-start')
    }))()`);
  /** What each bar's start column asks for (--start-need), and its floor when the bar wraps (overflow). */
  const sizing = (p: Page) =>
    p.evaluate(`(() => {
      const need = (sel) => getComputedStyle(document.querySelector(sel)).getPropertyValue('--start-need').trim();
      const floor = (sel) => getComputedStyle(document.querySelector(sel)).minWidth;
      return { need: [need('.toolbar'), need('.sk-toolbar')], floor: [floor('.toolbar-start'), floor('.sk-toolbar-start')] };
    })()`);
  const report = (p: Page, js: string) => p.evaluate(`${js}; navigator.windowControlsOverlay.dispatchEvent(new Event('geometrychange'))`);
  /** A start column's --start-need with the lights ending at `end`: the identity's 476px and the lights' room. */
  const need = (end: number) => expect.stringMatching(new RegExp(`^(${476 + end}px|calc\\(476px \\+ ${end}px\\))$`));
  const at = (mark: number, tier: string) => ({ mark, outline: mark, tier, outlineTier: tier, room: `${mark - 12}px` });

  it('keeps 12px from macOS 26’s wider lights, and moves the tiers with them', async () => {
    // 1165px: full with the lights ending at 68px (from 1160px), compact with lights 10px wider (from 1170px).
    const p = await open(1165, 78);
    expect(await bar(p)).toEqual(at(90, 'compact'));
    // Each bar's start column asks for the wider lights' room, wrapped too.
    await p.setViewportSize({ width: 1089, height: 800 });
    await expect.poll(() => bar(p)).toEqual(at(90, 'overflow'));
    expect(await sizing(p)).toEqual({ need: [need(78), need(78)], floor: ['min(100%, 340px)', 'min(100%, 340px)'] });
    await p.setViewportSize({ width: 1090, height: 800 });
    await expect.poll(() => bar(p)).toEqual(at(90, 'compact'));
  });

  it('measures the lights as macOS 26 reports them, at the window’s zoom', async () => {
    // Electron on macOS 26.3.1: the title bar area from 92px at 100%, so the lights end at 76px.
    const p = await open(1280, 76);
    expect(await bar(p)).toEqual(at(88, 'full'));
    // At 125% it reports 73 CSS pixels, of which the lights' inset is 12.8: they end at 61.
    await report(p, 'window.__zoom = 1.25; navigator.windowControlsOverlay.x = 73');
    expect(await bar(p)).toEqual(at(73, 'full'));
    // Back at 100%, and a window resize (not a geometry event) is enough to measure again.
    await p.evaluate('window.__zoom = 1; navigator.windowControlsOverlay.x = 92');
    await p.setViewportSize({ width: 1279, height: 800 });
    await expect.poll(() => bar(p)).toEqual(at(88, 'full'));
  });

  it('keeps the lights’ usual room until the window reports them, then follows them', async () => {
    const p = await open(1165, null);
    expect(await bar(p)).toEqual(at(80, 'full'));
    await report(p, 'navigator.windowControlsOverlay.visible = true; navigator.windowControlsOverlay.x = 94');
    expect(await bar(p)).toEqual(at(90, 'compact'));
    // Full screen hides the overlay: the bar holds still.
    await report(p, 'navigator.windowControlsOverlay.visible = false');
    expect(await bar(p)).toEqual(at(90, 'compact'));
    // And follows whatever the window reports when it comes back.
    await report(p, 'navigator.windowControlsOverlay.visible = true; navigator.windowControlsOverlay.x = 84');
    expect(await bar(p)).toEqual(at(80, 'full'));
  });

  it('keeps the lights’ earlier room on macOS before 26', async () => {
    const p = await open(1165, 68);
    expect(await bar(p)).toEqual(at(80, 'full'));
    expect(await sizing(p)).toEqual({ need: [need(68), need(68)], floor: ['0px', '0px'] });
  });
});

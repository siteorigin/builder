/**
 * The editor's top bar clears macOS's traffic lights by its 12px wherever the window says they end (#3384). On macOS 26
 * the buttons are larger and more widely spaced, ending about 10px further right than the 68px the bar used to assume,
 * so the Builder mark sat about 2px from the zoom button. The window controls overlay (Electron's, on macOS) reports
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
 * The preload bridge on macOS, every other call answering nothing, and Electron's window controls overlay there: the
 * title bar area starts the lights' 16px inset past the last button (`overlay.end`), at the window's zoom.
 */
const bridge = (end: number | null) => `
  const overlay = new EventTarget();
  overlay.visible = ${end !== null};
  overlay.end = ${end ?? 0};
  overlay.getTitlebarAreaRect = () => {
    if (!overlay.visible || !overlay.end) return { x: 0, y: 0, width: 0, height: 0 };
    const x = (overlay.end + 16) / window.__zoom;
    return { x, y: 0, width: innerWidth - x, height: 48 / window.__zoom };
  };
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
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [{ name: 'mac-traffic-lights', enforce: 'pre', resolveId: (id) => (id === '\0entry' ? id : null), load: (id) => (id === '\0entry' ? ENTRY : null) }],
    build: { write: false, minify: false, cssCodeSplit: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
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

  /** The editor at `width`, with the window reporting its traffic lights ending at `end` (null: no overlay yet). */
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
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="toolbar"></div><div id="skeleton"></div><script>${bridge(end)}window.__project = ${project};</script><script src="/app.js"></script>`
      });
    });
    await p.goto(`${SITE}/`);
    await p.locator('.toolbar-mark').waitFor();
    await p.locator('.sk-toolbar').waitFor();
    return p;
  }

  /** Where the Builder mark starts in the toolbar and in the loading outline, and each one's tier. */
  const bar = (p: Page) =>
    p.evaluate(`(() => ({
      mark: Math.round(document.querySelector('.toolbar-mark').getBoundingClientRect().left),
      outline: Math.round(document.querySelector('.sk-toolbar-start .sk-icon').getBoundingClientRect().left),
      tier: document.querySelector('.toolbar').getAttribute('data-tier'),
      outlineTier: document.querySelector('.sk-toolbar').getAttribute('data-tier')
    }))()`);
  const report = (p: Page, js: string) => p.evaluate(`${js}; navigator.windowControlsOverlay.dispatchEvent(new Event('geometrychange'))`);

  it('keeps 12px from macOS 26’s wider lights, and moves the tiers with them', async () => {
    // 1165px: full with the lights ending at 68px (from 1160px), compact with macOS 26's (from 1170px).
    const p = await open(1165, 78);
    expect(await bar(p)).toEqual({ mark: 90, outline: 90, tier: 'compact', outlineTier: 'compact' });
  });

  it('keeps the lights’ usual room until the window reports them, then follows them', async () => {
    const p = await open(1165, null);
    expect(await bar(p)).toEqual({ mark: 80, outline: 80, tier: 'full', outlineTier: 'full' });
    await report(p, 'navigator.windowControlsOverlay.visible = true; navigator.windowControlsOverlay.end = 78');
    expect(await bar(p)).toEqual({ mark: 90, outline: 90, tier: 'compact', outlineTier: 'compact' });
    // Full screen hides the overlay: the bar holds still, and stays where it was when the window comes back.
    await report(p, 'navigator.windowControlsOverlay.visible = false');
    expect(await bar(p)).toEqual({ mark: 90, outline: 90, tier: 'compact', outlineTier: 'compact' });
    await report(p, 'navigator.windowControlsOverlay.visible = true');
    expect(await bar(p)).toEqual({ mark: 90, outline: 90, tier: 'compact', outlineTier: 'compact' });
  });

  it('keeps the lights’ earlier room on macOS before 26', async () => {
    const p = await open(1165, 68);
    expect(await bar(p)).toEqual({ mark: 80, outline: 80, tier: 'full', outlineTier: 'full' });
  });
});

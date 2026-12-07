/**
 * The Inspector's Replay (#3500): beside the Entrance field of a section or container that gets an entrance, it asks
 * the canvas to play it once, naming the entrance only when the site's motion style gives it (the page knows its own).
 * It is not offered without an entrance, and is off, saying why, while the canvas shows reduced motion. The real
 * Inspector and store run in a real browser, over a project the engine made.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { withoutThemeMotion } from './fixtures/packs';

// What these tests check stands apart from the motion style Foundation gives a site without its own (#3510).
withoutThemeMotion();

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://inspector-entrance-replay.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  // As the editor does before it first renders.
  'window.packs = (list) => registerPacks(list);',
  "const root = createRoot(document.getElementById('root'));",
  'window.show = (state, patch) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', state }, pageId: state.site.homePageId, selection: null, leftTab: 'posts', postView: 'write', mode: 'edit', post: null, postPreviewAt: null, seoSubject: null, ...patch }));",
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-inspect' }, h(Inspector))));",
  '};',
  // What the canvas would hear from Replay.
  "window.heard = []; window.addEventListener('canvas-replay-entrance', (e) => window.heard.push(e.detail));"
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.builder = any('');
`;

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
        name: 'inspector-entrance-replay',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The Inspector did not bundle');
  return chunk.code;
}

/** The business starter with a Section on top: with a lift of its own, with none (the site's style reaches it), and off. */
function project() {
  const s0 = createStarterState('business', 'Test Studio', false);
  const home = s0.site.homePageId;
  const owner = { kind: 'page' as const, id: home };
  const r = applyOperations(s0, [{ type: 'node.insert', owner, parentId: null, index: 0, componentId: 'layout.section' }]);
  const section = r.results[0].nodeId as string;
  const own: ProjectState = applyOperations(r.state, [
    { type: 'node.setContent', owner, nodeId: section, field: 'appear', value: 'lift' }
  ]).state;
  const site: ProjectState = applyOperations(r.state, [{ type: 'token.setMotion', motion: { entrance: 'fade', speed: 'standard' } }]).state;
  const off: ProjectState = applyOperations(site, [
    { type: 'node.setContent', owner, nodeId: section, field: 'appear', value: 'none' }
  ]).state;
  return { bare: r.state as ProjectState, own, site, off, home, section };
}

describe.skipIf(!browserInstalled)('Replay beside the Entrance field (#3500)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { bare, own, site, off, home, section } = project();

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 800, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    // Advanced starts closed; open it as a person who opened it before would find it.
    await page.evaluate(() => localStorage.setItem('section:advanced', '1'));
    await page.evaluate((list) => (globalThis as unknown as { packs: (l: unknown) => void }).packs(list), listThemes() as unknown);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  /** The section selected in the Inspector over `state`; `reduced` says how the canvas shows reduced motion, if it does. */
  const show = async (state: ProjectState, reduced?: 'page' | 'preview') => {
    const selection = { owner: { kind: 'page', id: home }, instancePath: [], nodeId: section };
    const patch = { leftTab: null, selection, canvasReducedMotion: reduced === 'page', previewReducedMotion: reduced === 'preview' };
    await page.evaluate(([st, p]) => (globalThis as unknown as { show: (a: unknown, b: unknown) => void }).show(st, p), [
      state,
      patch
    ] as const);
    await page.getByLabel('Layer name').waitFor();
    await page.getByLabel('Entrance', { exact: true }).waitFor();
  };
  const replay = () => page.getByRole('button', { name: 'Replay', exact: true });
  const heard = () => page.evaluate(() => (globalThis as unknown as { heard: unknown[] }).heard);

  it('asks the canvas to play the section’s own entrance, which the page knows', async () => {
    await show(own);
    await replay().click();
    expect(await heard()).toEqual([{}]);
  });

  it('names the entrance the site’s motion style gives a section with none of its own', async () => {
    await show(site);
    await replay().click();
    expect(await heard()).toEqual([{ preset: 'fade' }]);
  });

  it('is not offered for a section whose entrance is turned off, or that has none from anywhere', async () => {
    await show(off);
    expect(await replay().count()).toBe(0);
    await show(bare);
    expect(await replay().count()).toBe(0);
  });

  it('is off while the canvas shows reduced motion, as its page says or as the author previews it, and says why', async () => {
    for (const reduced of ['page', 'preview'] as const) {
      await show(own, reduced);
      await expect.poll(() => replay().isDisabled()).toBe(true);
      // Still reachable, saying why it is off.
      expect(await replay().getAttribute('aria-disabled')).toBe('true');
      expect(await replay().getAttribute('aria-description')).toBe('Replay is off while the canvas shows reduced motion.');
      expect(await page.locator('#dock-panel-inspect').innerText()).toContain('Replay is off while the canvas shows reduced motion.');
      await replay().click({ force: true });
      expect(await heard()).toEqual([]);
    }
    await show(own);
    await expect.poll(() => replay().isDisabled()).toBe(false);
    expect(await page.locator('#dock-panel-inspect').innerText()).not.toContain('Replay is off');
  });
});

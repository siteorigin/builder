/**
 * The status bar's controls are named by the app's tooltip (#2961), not a native `title` (#2967): Project health says
 * what it opens, and the read-only badge says why the project is read-only. The preview's line says the preview is on
 * its way while the first page is outlined (#3767). A brand-new site's placeholders read as a calm "Review before
 * publishing", never as warnings (#3763). The real status bar and store run in a real browser.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { validateState } from '@pipeline/validate';
import { hoverTip, hoverTipOpen } from './app-tip';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://status-bar-tooltips.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { StatusBar } from ${renderer('panels/StatusBar')};`,
  `import { setState, useStore } from ${renderer('store')};`,
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'layers', pageId: state.site.homePageId, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], history: { canUndo: false, canRedo: false } }, selection: null }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(StatusBar)));",
  'window.__store = useStore;',
  // As the editor's own panels change it, so the panel before the SEO view is remembered.
  'window.storeSet = (patch) => flushSync(() => setState(patch));',
  'window.set = (patch) => flushSync(() => useStore.setState(patch));',
  'window.current = () => useStore.getState().snapshot;'
].join('\n');

/** The preload bridge: every call answers nothing, and is recorded. */
const BRIDGE = `
  window.calls = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (window.calls.push([path, ...args]), any(''))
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
        name: 'status-bar-tooltips',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The toolbar did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('Status bar tooltips (#2967)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Test Studio', false);
  const project = JSON.stringify(state).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    page = await (await browser.newContext({ viewport: { width: 1200, height: 600 } })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('.status-bar .problems').waitFor();
  });
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const set = (patch: Record<string, unknown>) =>
    page.evaluate((p) => (globalThis as unknown as { set: (p: unknown) => void }).set(p), patch);
  const snapshot = (extra: Record<string, unknown>) =>
    page.evaluate(
      (e) =>
        (globalThis as unknown as { set: (p: unknown) => void; current: () => Record<string, unknown> }).set({
          snapshot: { ...(globalThis as unknown as { current: () => Record<string, unknown> }).current(), ...e }
        }),
      extra
    );

  it('names Project health by what it opens, above the bar, with no native title', async () => {
    const health = page.locator('.status-bar .problems');
    expect(await page.locator('.status-bar [title]').count()).toBe(0);
    expect(await hoverTip(page, health)).toEqual({
      name: 'Project health',
      keys: [],
      state: 'Open Project health to check this project for problems'
    });
    expect(await health.getAttribute('aria-description')).toBe('Open Project health to check this project for problems');
    // Room on both sides: the tooltip opens above the bar because it asks to, not because it has nowhere else to go.
    await page.addStyleTag({ content: '.status-bar { position: fixed; top: 300px; left: 0; right: 0; }' });
    await hoverTipOpen(page, health, async () => expect(await page.locator('.tip').getAttribute('data-side')).toBe('top'));
  });

  it('says why a project is read-only, and where to go', async () => {
    await snapshot({ readOnly: { reason: 'This project is open in another window.' } });
    const badge = page.locator('.status-bar button.read-only');
    expect(await hoverTip(page, badge)).toEqual({
      name: null,
      keys: [],
      state: 'This project is open in another window. Open Project health for what you can do.'
    });
    expect(await page.locator('.status-bar [title]').count()).toBe(0);
  });

  it('names the design branch on the canvas with the chat closed, with a way back to the main design (#5406)', async () => {
    const lineage = {
      rootId: 'c_root',
      parentId: 'c_root',
      parentTitle: 'Homepage',
      throughMessageId: 'm1',
      turnNumber: 1,
      ancestorIds: []
    };
    const badge = page.locator('.status-bar button.design-branch');
    // The main design on the canvas: nothing said.
    await set({ aiOpen: false, conversation: { id: 'c_root', title: 'Homepage', createdAt: '', messages: [] } });
    await snapshot({ designOwner: 'c_root' });
    expect(await badge.count()).toBe(0);
    // A fork's design, its conversation the one open: said with its name, whether the chat shows it or not.
    await set({ conversation: { id: 'c_fork', title: 'Coastal', createdAt: '', messages: [], lineage } });
    await snapshot({ designOwner: 'c_fork' });
    expect(await badge.innerText()).toContain('Coastal');
    expect(await badge.getAttribute('data-design-branch')).toBe('c_fork');
    expect((await hoverTip(page, badge)).name).toBe('Design branch “Coastal”');
    await badge.click();
    const rows = page.locator('[role="menu"] [role="menuitem"]');
    await rows.first().waitFor();
    const labels = await rows.allInnerTexts();
    expect(labels.some((l) => l.includes('Switch to “Homepage”'))).toBe(true);
    expect(labels.some((l) => l.includes('Open “Coastal” in chat'))).toBe(true);
    expect(labels.some((l) => l.includes('Design Variations'))).toBe(true);
    await rows.filter({ hasText: 'Switch to “Homepage”' }).click();
    await page.waitForFunction(() =>
      (globalThis as unknown as { calls: unknown[][] }).calls.some((c) => c[0] === 'ai.openConversation' && c[1] === 'c_root')
    );
    // The site handed back to the main design: nothing said.
    await snapshot({ designOwner: 'c_root' });
    expect(await badge.count()).toBe(0);
  });

  it('says the preview is starting, then the page opening, while the canvas outlines the first page (#3767)', async () => {
    const status = page.locator('.status-bar .preview-status');
    await set({ openingPage: true, runtime: { state: 'starting' }, frameReady: false });
    expect(await status.count()).toBe(1);
    expect(await status.innerText()).toBe('Starting preview');
    expect(await status.locator('.status-dot.busy').count()).toBe(1);
    // A starting preview is only reported: nothing to open.
    expect(await page.locator('.status-bar button.preview-status').count()).toBe(0);
    await set({ runtime: { state: 'ready', url: 'http://127.0.0.1:5173/' } });
    expect(await status.innerText()).toBe('Opening page');
    // With the page as it last rendered standing in, the preview is starting until the page takes over (#1766).
    await set({ keptPageShown: true });
    expect(await status.innerText()).toBe('Starting preview');
    await set({ keptPageShown: false });
    // Before the website tools begin, the opening is a start, never a pause: reported, with nothing to open.
    await set({ runtime: { state: 'idle' } });
    expect(await status.innerText()).toBe('Starting preview');
    expect(await page.locator('.status-bar button.preview-status').count()).toBe(0);
    await set({ openingPage: false, runtime: { state: 'ready', url: 'http://127.0.0.1:5173/' }, frameReady: true });
    expect(await status.innerText()).toBe('Preview ready');
  });

  it('opens a brand-new site with its placeholders to review before publishing, never as warnings (#3763)', async () => {
    const health = page.locator('.status-bar .problems');
    const open = async (state: ReturnType<typeof createStarterState>, extra: Record<string, unknown> = {}) => {
      await snapshot({ state: JSON.parse(JSON.stringify(state)), diagnostics: validateState(state), ...extra });
      return (await health.textContent())?.trim();
    };
    // Business: the starter's sample copy and photos, and its three sample contact details.
    expect(await open(createStarterState('business', 'Test Studio', true))).toBe('Review before publishing');
    expect(await page.locator('.status-bar .problems .tally.warn').count()).toBe(0);
    expect(await health.getAttribute('class')).toBe('problems');
    // Blank: its one empty Home page.
    const blank = createStarterState('blank', 'Test Studio', false);
    expect(await open(blank)).toBe('Review before publishing');
    expect(await page.locator('.status-bar .problems .tally.warn').count()).toBe(0);
    // The same empty page on a website that has gone out is a warning, and said as one.
    const live = { state: 'live', by: 'host', host: 'Netlify', site: 'example', address: 'https://example.netlify.app' };
    // Project health's own announcement, the live region after its button (the posts import's read has one too).
    const said = page.locator('.status-bar .problems ~ [role="status"]');
    expect(await open(blank, { publishStatus: live })).toBe('1 warning');
    expect(await health.getAttribute('class')).toBe('problems warn');
    await expect.poll(async () => (await said.textContent())?.trim()).toBe('1 warning in this project');
    // Back to a site that has never gone out: the review is said, never "No problems".
    expect(await open(blank, { publishStatus: null })).toBe('Review before publishing');
    await expect.poll(async () => (await said.textContent())?.trim()).toBe('Review before publishing');
    // Out, the Business starter's sample contact details are warnings beside its sample content to review.
    expect(await open(createStarterState('business', 'Test Studio', true), { publishStatus: live })).toBe(
      '3 warnings, Review before publishing'
    );
    expect(await page.locator('.status-bar .problems .tally.warn').count()).toBe(1);
    expect(await page.locator('.status-bar .problems .tally.sample').count()).toBe(1);
  });
});

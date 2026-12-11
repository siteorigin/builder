/**
 * First-run Welcome (#3754): focus starts on the hero New project button, so Tab does not walk the sidebar and App
 * settings first, and Cmd+N opens the New project dialog (⇧⌘N stays the File menu's). The real App and Welcome run in
 * a real browser over a stand-in for the preload with no recent projects.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// Imported only so a change to Welcome or its styles reaches this test through the import graph (test:changed runs the tests a
// branch's changes reach). Vitest imports a stylesheet as nothing, so the page reads them from disk below.
import '../../src/renderer/src/Welcome.css?raw';
import '../../src/renderer/src/Welcome.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://welcome-first-run.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { App } from ${renderer('App')};`,
  "createRoot(document.getElementById('root')).render(h(App));"
].join('\n');

/** The preload: no recent projects. */
const BRIDGE = `
  const never = () => new Promise(() => {});
  const ns = (impl) => new Proxy(impl, { get: (t, k) => (k in t ? t[k] : typeof k === 'symbol' || k === 'then' ? undefined : () => never()) });
  window.builder = new Proxy(
    {
      platform: 'darwin',
      on: () => () => {},
      menuReady() {},
      menuReceived() {},
      menuDialogState() {},
      leaveResult() {},
      setPreviewScheme() {},
      project: ns({ feed: async () => null }),
      // Settings load only where a test gives them (window.__settings); otherwise they never answer.
      app: ns({ getSettings: () => (window.__settings ? Promise.resolve(window.__settings) : never()) }),
      projects: ns({ recents: async () => [], warm: async () => {} })
    },
    { get: (t, k) => (k in t ? t[k] : typeof k === 'symbol' || k === 'then' ? undefined : ns({})) }
  );
`;

const css = [...['tokens', 'reset', 'primitives', 'layout'].map((n) => `styles/${n}.css`), 'Welcome.css']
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
        name: 'welcome-first-run',
        enforce: 'pre',
        resolveId: (id, importer) => {
          if (id === '\0entry') return id;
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
    build: {
      write: false,
      minify: false,
      rolldownOptions: {
        input: '\0entry',
        output: { format: 'iife', codeSplitting: false }
      }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The app did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('First-run Welcome keyboard', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  /** App settings, for a test that opens the Settings dialog, which shows once they have loaded. */
  const SETTINGS = {
    appearance: 'system',
    developerMode: false,
    externalEditor: { kind: 'system' },
    gitSnapshots: false,
    liveRelayUrl: null,
    shortcuts: { askAi: 'Mod+J' },
    ai: {
      provider: 'openai',
      models: { openai: 'gpt-a', anthropic: 'claude-a', local: '' },
      local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} },
      sendOnEnter: true,
      setupAcknowledged: true
    }
  };

  async function open(settings = false): Promise<{ page: Page; close: () => Promise<void> }> {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>html,body,#root{height:100%;margin:0}</style><style>${css}</style><body><div id="root"></div><script>${settings ? `window.__settings = ${JSON.stringify(SETTINGS)};` : ''}${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.waitForSelector('.welcome-hero', { timeout: 8000 }).catch(async (e: Error) => {
      throw new Error(`${e.message}\n${errors.join('\n')}\n${(await page.locator('body').innerText()).slice(0, 500)}`);
    });
    return { page, close: () => context.close() };
  }

  it('starts focus on the hero’s one action, Browse themes while the catalogue is read', async () => {
    const { page, close } = await open();
    try {
      expect(await page.evaluate(`document.activeElement?.textContent?.trim()`)).toBe('Browse themes');
      // The hero's, not the rail's place of the same name.
      expect(await page.evaluate(`!!document.activeElement?.closest('.welcome-hero')`)).toBe(true);
    } finally {
      await close();
    }
  });

  it('opens the New project dialog on Meta+N (macOS preload) and not on Ctrl+N', async () => {
    const { page, close } = await open();
    try {
      await page.keyboard.press('Control+n');
      await page.waitForTimeout(300);
      expect(await page.locator('[role="dialog"]').count()).toBe(0);
      await page.keyboard.press('Meta+n');
      await page.waitForSelector('[role="dialog"]', { timeout: 8000 });
    } finally {
      await close();
    }
  });

  it('opens Settings at the keyboard shortcuts reference on Meta+/ (macOS preload), as Help names it (#4154)', async () => {
    const { page, close } = await open(true);
    try {
      await page.keyboard.press('Control+/');
      await page.waitForTimeout(300);
      expect(await page.locator('[role="dialog"]').count()).toBe(0);
      await page.keyboard.press('Meta+/');
      await page.waitForSelector('[role="dialog"]', { timeout: 8000 });
      await expect.poll(() => page.evaluate(`document.activeElement?.id`)).toBe('settings-keyboard-shortcuts');
    } finally {
      await close();
    }
  });
});

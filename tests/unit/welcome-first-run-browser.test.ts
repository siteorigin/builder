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
import type { LocalStudent } from '@shared/ai-students';
import type { EditorModelInfo, EditorModelStatus } from '@shared/editor-models';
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
      on: (event, fn) => { if (event === 'app:editorModels') (window.__follow ??= []).push(fn); return () => {}; },
      menuReady() {},
      menuReceived() {},
      menuDialogState() {},
      leaveResult() {},
      setPreviewScheme() {},
      project: ns({ feed: async () => null }),
      // Settings load only where a test gives them (window.__settings); otherwise they never answer.
      app: ns({ getSettings: () => (window.__settings ? Promise.resolve(window.__settings) : never()), editorModels: () => (window.__status && !window.__hold ? Promise.resolve(window.__status) : never()) }),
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

  async function open(
    settings = false,
    status?: EditorModelStatus,
    editorModel?: LocalStudent
  ): Promise<{ page: Page; close: () => Promise<void> }> {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>html,body,#root{height:100%;margin:0}</style><style>${css}</style><body><div id="root"></div><script>${settings ? `window.__settings = ${JSON.stringify({ ...SETTINGS, ai: { ...SETTINGS.ai, enabled: true, routing: 'fixed', editorModel } })};` : ''}${status ? `window.__status = ${JSON.stringify(status)};` : ''}${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.waitForSelector('.welcome-hero', { timeout: 8000 }).catch(async (e: Error) => {
      throw new Error(`${e.message}\n${errors.join('\n')}\n${(await page.locator('body').innerText()).slice(0, 500)}`);
    });
    return { page, close: () => context.close() };
  }

  /**
   * The contrast of the `index`th rail shortcut's keys against what is drawn under them: every background from the page
   * down to them, composed in order, so a translucent hover or press wash counts over the rail it lies on.
   */
  const shortcutContrast = (page: Page, index: number) =>
    page.evaluate(`(() => {
      const kbd = document.querySelectorAll('.welcome-side .welcome-action .kbd')[${index}];
      const g = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
      const paint = (c) => { g.fillStyle = c; g.fillRect(0, 0, 1, 1); return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3); };
      const chain = [];
      for (let at = kbd; at; at = at.parentElement) chain.unshift(getComputedStyle(at).backgroundColor);
      paint('#fff');
      let bg;
      for (const c of chain) bg = paint(c);
      const fg = paint(getComputedStyle(kbd).color);
      const lum = (rgb) => rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i], 0);
      const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
      return (a + 0.05) / (b + 0.05);
    })()`) as Promise<number>;

  it('keeps every rail shortcut 4.5:1 at rest, pointed at and pressed, in light and dark', async () => {
    const { page, close } = await open();
    try {
      const rows = page.locator('.welcome-side .welcome-action:has(.kbd)');
      const count = await rows.count();
      expect(count).toBeGreaterThanOrEqual(3);
      for (const appearance of ['light', 'dark']) {
        await page.evaluate(`document.documentElement.dataset.appearance = ${JSON.stringify(appearance)}`);
        for (let i = 0; i < count; i++) {
          const row = rows.nth(i);
          const label = `${appearance} ${await row.innerText()}`;
          await page.mouse.move(1270, 790);
          await page.waitForTimeout(200);
          expect(await shortcutContrast(page, i), `${label} at rest`).toBeGreaterThanOrEqual(4.5);
          await row.hover();
          // The row's wash fades in over 120ms: measured once it has settled.
          await page.waitForTimeout(200);
          expect(await shortcutContrast(page, i), `${label} pointed at`).toBeGreaterThanOrEqual(4.5);
          await page.mouse.down();
          await page.waitForTimeout(200);
          expect(await shortcutContrast(page, i), `${label} pressed`).toBeGreaterThanOrEqual(4.5);
          // Let go away from the row, so it is never pressed.
          await page.mouse.move(1270, 790);
          await page.mouse.up();
        }
      }
    } finally {
      await close();
    }
  });

  it('starts focus on the hero’s heading while the catalogue is read, so Tab goes on to the designs, not the rail', async () => {
    const { page, close } = await open();
    try {
      expect(await page.evaluate(`document.activeElement?.id`)).toBe('welcome-hero-title');
      // A heading, not a control: it draws no ring. The hero's only controls are the designs' own, at the heading's end:
      // their Sort, kept in place while the catalogue is read, and the way to all of them.
      expect(await page.evaluate(`getComputedStyle(document.activeElement).outlineStyle`)).toBe('none');
      const copy = page.locator('.welcome-hero .hero-copy');
      expect(await copy.locator('button').count()).toBe(2);
      expect(await copy.locator('.welcome-designs-tools button').count()).toBe(2);
      expect(await copy.getByRole('combobox', { name: /^Sort\b/ }).count()).toBe(1);
      expect(await copy.getByRole('button', { name: 'Browse designs', exact: true }).count()).toBe(1);
      // Tab goes on to them, still in the hero, not to the rail.
      await page.keyboard.press('Tab');
      expect(await page.evaluate(`!!document.activeElement?.closest('.welcome-hero .welcome-designs-tools .np-sort-facet')`)).toBe(true);
      expect(await page.evaluate(`document.activeElement?.getAttribute('role')`)).toBe('combobox');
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
      await expect.poll(() => page.evaluate(`document.activeElement?.id`)).toBe('settings-shortcut-search');
    } finally {
      await close();
    }
  });

  const size = (target: LocalStudent, phase: EditorModelInfo['phase'], received = 0): EditorModelInfo => ({
    target,
    phase,
    received,
    bytes: 1000,
    precision: 'q6',
    memoryBytes: 3 * 1024 ** 3,
    version: 'test'
  });
  const models = (sequence: number, active: LocalStudent | null, ...rows: EditorModelInfo[]): EditorModelStatus => ({
    sequence,
    platform: 'darwin-arm64',
    downloads: true,
    memory: { total: 16 * 1024 ** 3, available: 8 * 1024 ** 3 },
    recommended: 'local-2b',
    memoryTarget: 0,
    performance: 'auto',
    resolvedPerformance: 'balanced',
    recommendedPrecision: 'q6',
    activePrecision: active ? 'q6' : null,
    active,
    models: rows
  });
  const send = (page: Page, status: EditorModelStatus) =>
    page.evaluate(`window.__status = ${JSON.stringify(status)}; window.__follow.forEach((fn) => fn(window.__status))`);
  const focusedRow = (page: Page) => page.evaluate(`document.activeElement?.getAttribute('data-editor-model')`);
  const focusedId = (page: Page) => page.evaluate(`document.activeElement?.id`);
  const offlineRow = (page: Page) => page.getByRole('button', { name: /^Offline editor/ });

  it('says a first offline editor download still has to be chosen, and opens Settings at that size (#6979)', async () => {
    const { page, close } = await open(true, models(1, null, size('local-2b', 'available'), size('local-0.8b', 'downloading', 420)));
    try {
      const row = offlineRow(page);
      await expect.poll(() => row.innerText()).toContain('42%');
      expect(await row.innerText()).toContain('Downloading Studio One 0.8B.');
      await send(page, models(2, null, size('local-2b', 'available'), size('local-0.8b', 'installed', 1000)));
      await expect.poll(() => row.innerText()).toContain('choose Use for new chats');
      expect(await row.innerText()).toContain('Downloaded');
      expect(await row.innerText()).not.toContain('Ready');
      // Nothing on the row is a live region, so no refresh reads it out again.
      expect(await row.locator('xpath=ancestor-or-self::*[@aria-live or @role="status" or @role="alert"]').count()).toBe(0);
      expect(await row.locator('[aria-live], [role="status"], [role="alert"]').count()).toBe(0);

      await row.click();
      await expect.poll(() => focusedRow(page)).toBe('local-0.8b');
      await page.keyboard.press('Tab');
      expect(await page.evaluate(`document.activeElement?.getAttribute('aria-label')`)).toBe('Use Studio One 0.8B for new chats');
      // Shown once: later news of the models leaves focus where the author took it.
      await send(page, models(3, null, size('local-2b', 'available'), size('local-0.8b', 'installed', 1000)));
      await page.waitForTimeout(100);
      expect(await page.evaluate(`document.activeElement?.getAttribute('aria-label')`)).toBe('Use Studio One 0.8B for new chats');
    } finally {
      await close();
    }
  });

  it('follows a second size beside the one in use, and stays Ready once it is downloaded (#6979)', async () => {
    const ready = size('local-2b', 'ready', 1000);
    const { page, close } = await open(true, models(1, 'local-2b', ready, size('local-0.8b', 'downloading', 100)), 'local-2b');
    try {
      const row = offlineRow(page);
      await expect.poll(() => row.innerText()).toContain('Downloading Studio One 0.8B. Studio One 2B is ready.');
      expect(await row.innerText()).toContain('10%');
      await send(page, models(2, 'local-2b', ready, size('local-0.8b', 'paused', 100)));
      await expect.poll(() => row.innerText()).toContain('The Studio One 0.8B download is paused.');
      expect(await row.innerText()).toContain('Paused');
      await send(page, models(3, 'local-2b', ready, size('local-0.8b', 'installed', 1000)));
      await expect.poll(() => row.innerText()).toContain('Studio One 2B can edit offline. Studio One 0.8B is downloaded too.');
      expect(await row.innerText()).toContain('Ready');
    } finally {
      await close();
    }
  });

  it('opens a paused size whose download is off, and names no step that cannot be taken (#6979)', async () => {
    const status = { ...models(1, null, size('local-2b', 'paused', 100), size('local-0.8b', 'available')), downloads: false };
    const { page, close } = await open(true, status);
    try {
      const row = offlineRow(page);
      await expect.poll(() => row.innerText()).toContain('The Studio One 2B download is paused.');
      expect(await row.innerText()).not.toContain('Choose');
      await row.click();
      await expect.poll(() => focusedRow(page)).toBe('local-2b');
      expect(await page.getByRole('button', { name: 'Resume Studio One 2B' }).isDisabled()).toBe(true);
    } finally {
      await close();
    }
  });

  it('leaves focus alone when the author moves on before the sizes are read (#6979)', async () => {
    const status = models(1, null, size('local-2b', 'available'), size('local-0.8b', 'installed', 1000));
    for (const moved of ['switch', 'section'] as const) {
      const { page, close } = await open(true, status);
      try {
        await offlineRow(page).waitFor();
        await page.evaluate('window.__hold = true');
        await offlineRow(page).click();
        await expect.poll(() => focusedId(page)).toBe('settings-tab-ai');
        if (moved === 'switch') await page.locator('#settings-ai-features').focus();
        else await page.locator('#settings-tab-general').click();
        await page.evaluate('window.__hold = false');
        if (moved === 'switch') await send(page, status);
        else await page.locator('#settings-tab-ai').click();
        await page.locator('[data-editor-model="local-0.8b"]').waitFor();
        await page.waitForTimeout(100);
        expect(await focusedId(page)).toBe(moved === 'switch' ? 'settings-ai-features' : 'settings-tab-ai');
      } finally {
        await close();
      }
    }
  });
});

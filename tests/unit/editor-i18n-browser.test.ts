/**
 * The editor in another language (#4564), in a real browser over the real Settings dialog: English reads with no fetch,
 * another language's messages load as a chunk of their own only once something on screen shows them, a switch waits for
 * what is on screen and then changes the words, the window's lang and its direction together, and the latest switch
 * wins. The page is built as modules split the way the editor's build splits them, each chunk served by the test, so a
 * chunk can be held back.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://editor-i18n.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SettingsModal } from ${src('renderer/src/panels/SettingsModal')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { editorI18n, followEditorLocale, setEditorLocale } from ${src('renderer/src/lib/i18n')};`,
  `import { CodeArea, DraftInput } from ${src('renderer/src/components/ui')};`,
  'followEditorLocale();',
  "const root = createRoot(document.getElementById('root'));",
  'window.mount = () => {',
  "  const settings = { appearance: 'system', developerMode: false, externalEditor: { kind: 'system' }, gitSnapshots: false, liveRelayUrl: null, shortcuts: { askAi: 'Mod+J' }, ai: { provider: 'openai', models: { openai: 'gpt-a', anthropic: 'claude-a', local: '' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} }, sendOnEnter: true, setupAcknowledged: true } };",
  '  window.bridge.settings = settings;',
  "  flushSync(() => useStore.setState({ settings, providers: [], modal: { kind: 'settings' } }));",
  '  flushSync(() => root.render(h(SettingsModal)));',
  '};',
  'window.mountFields = () => flushSync(() => root.render(h("div", null,',
  '  h(DraftInput, { id: "plain", value: "", onCommit: () => {}, ariaLabel: "plain" }),',
  '  h(DraftInput, { id: "line", value: "", onCommit: () => {}, ariaLabel: "line", code: {} }),',
  '  h(DraftInput, { id: "box", value: "a", onCommit: () => {}, ariaLabel: "box", code: {}, multiline: true, readOnly: true }),',
  '  h(CodeArea, { id: "area", value: "a", onChange: () => {}, "aria-label": "area" })',
  ')));',
  'window.unmount = () => flushSync(() => root.render(null));',
  'window.setLocale = (locale) => setEditorLocale(locale);',
  'window.locale = () => editorI18n.locale;'
].join('\n');

/** The preload bridge: Settings reads and saves through it. */
const BRIDGE = `
  window.bridge = {};
  const b = window.bridge;
  const answers = { 'app.getSettings': () => b.settings, 'ai.providers': () => [], 'app.setSettings': (patch) => (b.settings = { ...b.settings, ...patch }) };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'on' ? () => {} : Promise.resolve(answers[path] ? answers[path](...args) : undefined))
  });
  window.builder = any('');
`;

/** The page as modules: the entry, and a chunk for each import() it reaches, the catalogs named by locale and namespace. */
async function bundle(): Promise<Map<string, string>> {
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
        name: 'editor-i18n',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      modulePreload: false,
      rolldownOptions: {
        input: '\0entry',
        output: {
          format: 'es',
          entryFileNames: 'app.js',
          chunkFileNames: (chunk) => {
            const catalog = /i18n\/catalogs\/([^/]+)\/([^/.]+)\.ts$/.exec(chunk.facadeModuleId ?? '');
            return catalog ? `i18n/${catalog[1]}/${catalog[2]}.js` : 'chunks/[name]-[hash].js';
          }
        }
      }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = new Map<string, string>();
  for (const o of (Array.isArray(out) ? out[0] : out).output) if (o.type === 'chunk') files.set(o.fileName, o.code);
  return files;
}

describe.skipIf(!browserInstalled)('the editor in another language', { timeout: 30_000 }, () => {
  let browser: Browser;
  let files: Map<string, string>;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  /** Every catalog chunk the page asked for, in order. */
  let fetched: string[];
  /** Catalog chunks held back, by path, until the test lets them through. */
  let held: Map<string, Route | null>;

  beforeAll(async () => {
    [files, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(() => {
    errors = [];
    fetched = [];
    held = new Map();
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const open = async () => {
    context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, async (route) => {
      const path = new URL(route.request().url()).pathname.slice(1);
      if (!path) {
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: `<!doctype html><html lang="en" dir="ltr"><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script type="module" src="/app.js"></script>`
        });
      }
      if (path.startsWith('i18n/')) fetched.push(path);
      const body = files.get(path);
      const serve = () =>
        body === undefined ? route.fulfill({ status: 404 }) : route.fulfill({ contentType: 'text/javascript; charset=utf-8', body });
      if (held.has(path)) held.set(path, route);
      else await serve();
    });
    await page.goto(`${SITE}/`);
    await page.waitForFunction(() => typeof (globalThis as unknown as { mount?: unknown }).mount === 'function');
  };
  const hold = (path: string) => held.set(path, null);
  const release = async (path: string) => {
    await expect.poll(() => !!held.get(path)).toBe(true);
    const route = held.get(path)!;
    held.delete(path);
    await route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: files.get(path)! });
  };
  const call = (name: string, ...args: unknown[]) =>
    page.evaluate(([n, a]) => (globalThis as unknown as Record<string, (...x: unknown[]) => unknown>)[n as string](...(a as unknown[])), [
      name,
      args
    ] as const);
  const root = () => page.evaluate(() => ({ lang: document.documentElement.lang, dir: document.documentElement.dir }));
  const title = () => page.getByRole('dialog').locator('h2').first().innerText();

  it('reads English with no fetch at all', async () => {
    await open();
    await call('mount');
    expect(await title()).toBe('App settings');
    expect(await page.getByRole('tab', { name: 'General' }).count()).toBe(1);
    expect(await root()).toEqual({ lang: 'en', dir: 'ltr' });
    expect(fetched).toEqual([]);
  });

  it('switches once what is on screen has loaded: the words, the lang and the direction together', async () => {
    await open();
    await call('mount');
    hold('i18n/ar/settings.js');
    void call('setLocale', 'ar');
    await expect.poll(() => fetched).toEqual(['i18n/ar/settings.js']);
    // Held back: the dialog and the window stay as they were, all English and left to right.
    expect(await title()).toBe('App settings');
    expect(await root()).toEqual({ lang: 'en', dir: 'ltr' });
    await release('i18n/ar/settings.js');
    await expect.poll(title).toBe('إعدادات التطبيق');
    expect(await root()).toEqual({ lang: 'ar', dir: 'rtl' });
    expect(await page.getByRole('dialog', { name: 'إعدادات التطبيق' }).count()).toBe(1);
    expect(await page.getByRole('tab', { name: 'عام' }).getAttribute('aria-selected')).toBe('true');
    expect(await page.getByRole('switch', { name: 'وضع المطوّر' }).count()).toBe(1);
    // Strings the slice doesn't cover yet stay English rather than show a key.
    expect(await page.getByRole('dialog').innerText()).not.toMatch(/\b(?:general|foot|tabs)\.[a-z]/);
    // Only the namespace on screen came.
    expect(fetched).toEqual(['i18n/ar/settings.js']);
  });

  it('loads nothing for a language until something shows it, then shows English until it lands', async () => {
    await open();
    await call('setLocale', 'ar');
    expect(await root()).toEqual({ lang: 'ar', dir: 'rtl' });
    expect(fetched).toEqual([]);
    hold('i18n/ar/settings.js');
    await call('mount');
    expect(await title()).toBe('App settings');
    await release('i18n/ar/settings.js');
    await expect.poll(title).toBe('إعدادات التطبيق');
    // Back to English, and back to Arabic: its messages are already here.
    await call('setLocale', 'en');
    expect(await title()).toBe('App settings');
    expect(await root()).toEqual({ lang: 'en', dir: 'ltr' });
    await call('setLocale', 'ar');
    expect(await title()).toBe('إعدادات التطبيق');
    expect(fetched).toEqual(['i18n/ar/settings.js']);
  });

  it('lets the latest switch win, however the loads land', async () => {
    await open();
    await call('mount');
    hold('i18n/ar/settings.js');
    hold('i18n/zh-TW/settings.js');
    void call('setLocale', 'ar');
    void call('setLocale', 'zh-TW');
    await expect.poll(() => [...fetched].sort()).toEqual(['i18n/ar/settings.js', 'i18n/zh-TW/settings.js']);
    await release('i18n/zh-TW/settings.js');
    await expect.poll(title).toBe('應用程式設定');
    await release('i18n/ar/settings.js');
    // The late Arabic load changes nothing on screen.
    await page.evaluate(() => new Promise((r) => setTimeout(r, 50)));
    expect(await title()).toBe('應用程式設定');
    expect(await root()).toEqual({ lang: 'zh-TW', dir: 'ltr' });
    expect(await call('locale')).toBe('zh-TW');
  });

  it('keeps code reading left to right in a right-to-left editor, and only code', async () => {
    await open();
    await call('setLocale', 'ar');
    await call('mountFields');
    const direction = (selector: string) => page.evaluate((s) => getComputedStyle(document.querySelector(s)!).direction, selector);
    expect(await direction('#plain')).toBe('rtl');
    expect(await direction('#line')).toBe('ltr');
    expect(await direction('#box')).toBe('ltr');
    expect(await direction('#area')).toBe('ltr');
    // The numbers sit at the code's left; the frame's foot is the editor's.
    const gutter = await page.locator('.code-gutter').first().boundingBox();
    const input = await page.locator('#box').boundingBox();
    expect(gutter!.x).toBeLessThan(input!.x);
    expect(await direction('.code-foot')).toBe('rtl');
  });

  it('steps through a row of choices the way it is drawn: right to left, Left goes on', async () => {
    await open();
    await call('setLocale', 'ar');
    await call('mount');
    await expect.poll(title).toBe('إعدادات التطبيق');
    const focused = () => page.evaluate(() => document.activeElement?.textContent ?? '');
    await page.getByRole('radio', { name: 'النظام' }).focus();
    await page.keyboard.press('ArrowLeft');
    await expect.poll(focused).toBe('فاتح');
    await page.keyboard.press('ArrowRight');
    await expect.poll(focused).toBe('النظام');
    // Left to right, Right goes on.
    await call('setLocale', 'en');
    await page.getByRole('radio', { name: 'System' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(focused).toBe('Light');
  });
});

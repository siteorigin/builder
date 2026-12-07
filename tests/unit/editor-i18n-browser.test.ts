/**
 * The editor in another language (#4564), in a real browser over the real Settings dialog and the editor's real
 * stylesheets: English reads with no fetch, another language's messages load as a chunk of their own only once something
 * on screen shows them, a switch waits for what is on screen and then changes the words, the window's lang and its
 * direction together, and the latest switch wins. Rows of choices step the way they are drawn, code stays left to right,
 * and a field's count keeps its room on its own side. The page is built as modules split the way the editor's build
 * splits them, each chunk served by the test, so a chunk can be held back.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://editor-i18n.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import ${src('renderer/src/styles/index.css')};`,
  `import ${src('renderer/src/panels/PropEditors.css')};`,
  `import ${src('renderer/src/panels/SiteStyles.css')};`,
  `import { SettingsModal } from ${src('renderer/src/panels/SettingsModal')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { editorI18n, followEditorLocale, setEditorLocale, useI18n } from ${src('renderer/src/lib/i18n')};`,
  `import { CodeArea, DraftInput, Tabs } from ${src('renderer/src/components/ui')};`,
  'followEditorLocale();',
  "const root = createRoot(document.getElementById('root'));",
  'window.mount = () => {',
  "  const settings = { appearance: 'light', developerMode: false, externalEditor: { kind: 'system' }, gitSnapshots: false, liveRelayUrl: null, shortcuts: { askAi: 'Mod+J' }, ai: { provider: 'openai', models: { openai: 'gpt-a', anthropic: 'claude-a', local: '' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} }, sendOnEnter: true, setupAcknowledged: true } };",
  '  window.bridge.settings = settings;',
  "  flushSync(() => useStore.setState({ settings, providers: [], modal: { kind: 'settings' } }));",
  '  flushSync(() => root.render(h(SettingsModal)));',
  '};',
  'const noop = () => {};',
  'window.mountFields = () => flushSync(() => root.render(h("div", { style: { width: "420px", padding: "16px" } },',
  '  h(DraftInput, { id: "plain", value: "", onCommit: noop, ariaLabel: "plain" }),',
  '  h(DraftInput, { id: "line", value: "", onCommit: noop, ariaLabel: "line", code: {} }),',
  '  h(DraftInput, { id: "box", value: "a", onCommit: noop, ariaLabel: "box", code: {}, multiline: true, readOnly: true }),',
  '  h(CodeArea, { id: "area", value: "a", onChange: noop, "aria-label": "area" }),',
  '  h(DraftInput, { id: "rtl-title", value: "عنوان الصفحة", onCommit: noop, ariaLabel: "rtl title", limit: 60, dir: "rtl" }),',
  '  h(DraftInput, { id: "ltr-title", value: "Page title", onCommit: noop, ariaLabel: "ltr title", limit: 60, dir: "ltr" }),',
  '  h(DraftInput, { id: "rtl-wrap", value: "عنوان", onCommit: noop, ariaLabel: "rtl wrap", limit: 60, dir: "rtl", wrap: true, className: "input input-wrap", quietCount: true }),',
  '  h(DraftInput, { id: "rtl-wrap-near", value: "عنوان طويل", onCommit: noop, ariaLabel: "rtl wrap near", limit: 12, dir: "rtl", wrap: true, className: "input input-wrap", quietCount: true }),',
  '  h("div", { className: "vt-field" }, h(DraftInput, { id: "rtl-vt", value: "عنوان", onCommit: noop, ariaLabel: "rtl vt", limit: 60, dir: "rtl", wrap: true, className: "textarea vt-input", quietCount: true }))',
  ')));',
  'function TabRow() {',
  '  const [value, setValue] = useState("one");',
  '  return h(Tabs, { value, onChange: setValue, label: "Row", idBase: "row", options: ["one", "two", "three"].map((v) => ({ value: v, label: v, panel: () => h("p", { id: "panel-" + v }, v) })) });',
  '}',
  'window.mountTabs = () => flushSync(() => root.render(h(TabRow)));',
  'function NoMatch({ query }) {',
  '  const { rich } = useI18n("welcome");',
  '  return h("p", { id: "no-match" }, rich("recents.noMatches", { query }, { query: (c) => h("q", null, c) }));',
  '}',
  'window.mountNoMatch = (query) => flushSync(() => root.render(h(NoMatch, { query })));',
  'window.switches = [];',
  'window.setLocale = (locale) => { const s = setEditorLocale(locale); window.switches.push(s); return s; };',
  'window.settled = () => Promise.all(window.switches);',
  'window.locale = () => editorI18n.locale;',
  'window.follow = (el) => followEditorLocale(el);'
].join('\n');

/** The preload bridge: Settings reads and saves through it. */
const BRIDGE = `
  window.bridge = {};
  const b = window.bridge;
  const answers = { 'app.getSettings': () => b.settings, 'ai.providers': () => [], 'app.setSettings': (patch) => (b.saved = (b.saved || []).concat([patch]), b.settings = { ...b.settings, ...patch }) };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'on' ? () => {} : Promise.resolve(answers[path] ? answers[path](...args) : undefined))
  });
  window.builder = any('');
`;

/**
 * The page as modules, with the editor's stylesheets: the entry, and a chunk for each import() it reaches, the catalogs
 * named by locale and namespace.
 */
async function bundle(): Promise<Map<string, string | Uint8Array>> {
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
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      modulePreload: false,
      cssCodeSplit: false,
      rolldownOptions: {
        input: '\0entry',
        output: {
          format: 'es',
          entryFileNames: 'app.js',
          assetFileNames: 'assets/[name][extname]',
          chunkFileNames: (chunk) => {
            const catalog = /i18n\/catalogs\/([^/]+)\/([^/.]+)\.ts$/.exec(chunk.facadeModuleId ?? '');
            return catalog ? `i18n/${catalog[1]}/${catalog[2]}.js` : 'chunks/[name]-[hash].js';
          }
        }
      }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = new Map<string, string | Uint8Array>();
  for (const o of (Array.isArray(out) ? out[0] : out).output) files.set(o.fileName, o.type === 'chunk' ? o.code : o.source);
  return files;
}

const TYPES: Record<string, string> = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8' };

describe.skipIf(!browserInstalled)('the editor in another language', { timeout: 30_000 }, () => {
  let browser: Browser;
  let files: Map<string, string | Uint8Array>;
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

  const serve = (route: Route, path: string) => {
    const body = files.get(path);
    return body === undefined
      ? route.fulfill({ status: 404 })
      : route.fulfill({ contentType: TYPES[path.split('.').pop()!] ?? 'application/octet-stream', body: Buffer.from(body) });
  };
  const open = async () => {
    context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    const sheets = [...files.keys()].filter((f) => f.endsWith('.css'));
    await page.route(`${SITE}/**`, async (route) => {
      const path = new URL(route.request().url()).pathname.slice(1);
      if (!path) {
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: `<!doctype html><html lang="en" dir="ltr"><meta charset="utf-8">${sheets.map((s) => `<link rel="stylesheet" href="/${s}">`).join('')}<body><div id="root"></div><script>${BRIDGE}</script><script type="module" src="/app.js"></script>`
        });
      }
      if (path.startsWith('i18n/')) fetched.push(path);
      if (held.has(path)) held.set(path, route);
      else await serve(route, path);
    });
    await page.goto(`${SITE}/`);
    await page.waitForFunction('typeof window.mount === "function"');
  };
  const hold = (path: string) => held.set(path, null);
  const release = async (path: string) => {
    await expect.poll(() => !!held.get(path)).toBe(true);
    const route = held.get(path)!;
    held.delete(path);
    await serve(route, path);
  };
  const call = (name: string, ...args: unknown[]) =>
    page.evaluate(([n, a]) => (globalThis as unknown as Record<string, (...x: unknown[]) => unknown>)[n as string](...(a as unknown[])), [
      name,
      args
    ] as const);
  const root = () =>
    page.evaluate<{ lang: string; dir: string }>('({ lang: document.documentElement.lang, dir: document.documentElement.dir })');
  const direction = (selector: string) =>
    page.evaluate<string>(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).direction`);
  const title = () => page.getByRole('dialog').locator('h2').first().innerText();
  const focusedId = () => page.evaluate<string>('document.activeElement?.id ?? ""');

  it('reads English with no fetch at all', async () => {
    await open();
    await call('mount');
    expect(await title()).toBe('App settings');
    expect(await page.getByRole('tab', { name: 'General' }).count()).toBe(1);
    expect(await root()).toEqual({ lang: 'en', dir: 'ltr' });
    await page.waitForTimeout(100);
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
    expect(await direction('[role="dialog"]')).toBe('ltr');
    await release('i18n/ar/settings.js');
    await expect.poll(title).toBe('إعدادات التطبيق');
    expect(await root()).toEqual({ lang: 'ar', dir: 'rtl' });
    expect(await direction('[role="dialog"]')).toBe('rtl');
    expect(await page.getByRole('dialog', { name: 'إعدادات التطبيق' }).count()).toBe(1);
    expect(await page.getByRole('tab', { name: 'عام' }).getAttribute('aria-selected')).toBe('true');
    expect(await page.getByRole('switch', { name: 'وضع المطوّر' }).count()).toBe(1);
    // Both ways to close say so in Arabic: the header's button and the footer's.
    expect(await page.getByRole('dialog').getByRole('button', { name: 'إغلاق', exact: true }).count()).toBe(2);
    // Strings the slice doesn't cover yet stay English rather than show a key.
    expect(await page.getByRole('dialog').innerText()).not.toMatch(/\b(?:general|foot|tabs)\.[a-z]/);
    // Only the namespace on screen came.
    expect(fetched).toEqual(['i18n/ar/settings.js']);
  });

  it('loads nothing for a language until something shows it, then shows English until it lands', async () => {
    await open();
    await call('setLocale', 'ar');
    expect(await root()).toEqual({ lang: 'ar', dir: 'rtl' });
    await page.waitForTimeout(100);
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

  it.each([
    ['the latest lands first', ['i18n/zh-TW/settings.js', 'i18n/ar/settings.js']],
    ['the overtaken one lands first', ['i18n/ar/settings.js', 'i18n/zh-TW/settings.js']]
  ])('lets the latest switch win when %s', async (_, order) => {
    await open();
    await call('mount');
    hold('i18n/ar/settings.js');
    hold('i18n/zh-TW/settings.js');
    void call('setLocale', 'ar');
    void call('setLocale', 'zh-TW');
    await expect.poll(() => [...fetched].sort()).toEqual(['i18n/ar/settings.js', 'i18n/zh-TW/settings.js']);
    await release(order[0]);
    if (order[0] === 'i18n/ar/settings.js') {
      // The overtaken switch's messages land, and nothing on screen changes: still English, left to right.
      await page.evaluate('new Promise((r) => setTimeout(r, 50))');
      expect(await title()).toBe('App settings');
      expect(await root()).toEqual({ lang: 'en', dir: 'ltr' });
    } else await expect.poll(title).toBe('應用程式設定');
    await release(order[1]);
    await call('settled');
    expect(await title()).toBe('應用程式設定');
    expect(await root()).toEqual({ lang: 'zh-TW', dir: 'ltr' });
    expect(await call('locale')).toBe('zh-TW');
  });

  it('steps through a row of choices the way it is drawn, choosing as it goes', async () => {
    await open();
    await call('setLocale', 'ar');
    await call('mount');
    await expect.poll(title).toBe('إعدادات التطبيق');
    const focused = () => page.evaluate<string>('document.activeElement?.textContent ?? ""');
    const system = page.getByRole('radio', { name: 'النظام' });
    const light = page.getByRole('radio', { name: 'فاتح' });
    // Right to left, the next choice is drawn to the left: Left goes on to it, and chooses it.
    expect((await light.boundingBox())!.x).toBeLessThan((await system.boundingBox())!.x);
    await light.focus();
    await page.keyboard.press('ArrowLeft');
    await expect.poll(focused).toBe('داكن');
    expect(await page.getByRole('radio', { name: 'داكن' }).getAttribute('aria-checked')).toBe('true');
    await page.keyboard.press('ArrowRight');
    await expect.poll(focused).toBe('فاتح');
    expect(await light.getAttribute('aria-checked')).toBe('true');
    // Left to right, Right goes on.
    await call('setLocale', 'en');
    await page.getByRole('radio', { name: 'Light' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(focused).toBe('Dark');
    expect(await page.getByRole('radio', { name: 'Dark' }).getAttribute('aria-checked')).toBe('true');
    await expect.poll(() => page.evaluate('JSON.stringify(window.bridge.saved?.at(-1))')).toBe('{"appearance":"dark"}');
  });

  it('moves along tabs the way they are drawn, showing the tab it lands on', async () => {
    await open();
    await call('setLocale', 'ar');
    await call('mountTabs');
    const one = page.getByRole('tab', { name: 'one' });
    const two = page.getByRole('tab', { name: 'two' });
    expect((await two.boundingBox())!.x).toBeLessThan((await one.boundingBox())!.x);
    await one.focus();
    await page.keyboard.press('ArrowLeft');
    await expect.poll(focusedId).toBe('row-tab-two');
    expect(await two.getAttribute('aria-selected')).toBe('true');
    expect(await page.locator('#panel-two').isVisible()).toBe(true);
    await page.keyboard.press('ArrowRight');
    await expect.poll(focusedId).toBe('row-tab-one');
    await call('setLocale', 'en');
    await one.focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(focusedId).toBe('row-tab-two');
    expect(await page.locator('#panel-two').isVisible()).toBe(true);
  });

  it('keeps code reading left to right in a right-to-left editor, and only code', async () => {
    await open();
    await call('setLocale', 'ar');
    await call('mountFields');
    expect(await direction('#plain')).toBe('rtl');
    expect(await direction('#line')).toBe('ltr');
    expect(await direction('#box')).toBe('ltr');
    expect(await direction('#area')).toBe('ltr');
    // The numbers sit at the code's left, beside it; the frame's foot is the editor's.
    expect(await page.evaluate('getComputedStyle(document.querySelector(".code-body")).display')).toBe('flex');
    const gutter = (await page.locator('.code-gutter').first().boundingBox())!;
    const input = (await page.locator('#box').boundingBox())!;
    expect(gutter.x + gutter.width).toBeLessThanOrEqual(input.x + 1);
    expect(await direction('.code-foot')).toBe('rtl');
  });

  it.each([
    ['en', '#rtl-title', 'right'],
    ['ar', '#ltr-title', 'left'],
    // The Inspector's one-line text (PropEditors.css): its count quiet until the field is being typed in.
    ['en', '#rtl-wrap', 'right'],
    // Near its limit the count shows whether or not the field is being typed in.
    ['en', '#rtl-wrap-near', 'right'],
    // Visitor text's (SiteStyles.css).
    ['en', '#rtl-vt', 'right']
  ])('keeps a counted field’s room on its count’s side when its text runs the other way (%s editor, %s)', async (locale, field, side) => {
    await open();
    await call('setLocale', locale);
    await call('mountFields');
    await page.locator(field).focus();
    const box = (await page.locator(field).boundingBox())!;
    const count = (await page.locator(`${field} + .field-count`).boundingBox())!;
    const room = await page.evaluate<number>(
      `parseFloat(getComputedStyle(document.querySelector(${JSON.stringify(field)}))[${JSON.stringify(side === 'right' ? 'paddingRight' : 'paddingLeft')}])`
    );
    // The count is at that side of the field, inside the room kept for it.
    if (side === 'right') expect(count.x).toBeGreaterThanOrEqual(box.x + box.width - room);
    else expect(count.x + count.width).toBeLessThanOrEqual(box.x + room);
    expect(room).toBeGreaterThan(count.width);
  });

  it('draws a message’s tagged run with the caller’s element, the value inside it as text', async () => {
    await open();
    await call('mountNoMatch', '<b>{name}</b>');
    expect(await page.locator('#no-match').innerText()).toBe('No recent projects match <b>{name}</b>.');
    expect(await page.locator('#no-match q').textContent()).toBe('<b>{name}</b>');
    hold('i18n/ar/welcome.js');
    void call('setLocale', 'ar');
    await release('i18n/ar/welcome.js');
    await expect.poll(() => page.locator('#no-match').innerText()).not.toContain('No recent projects');
    expect(await page.locator('#no-match q').textContent()).toBe('<b>{name}</b>');
    expect(await page.locator('#no-match b').count()).toBe(0);
  });

  it('keeps a root in the editor’s language from the start, and lets it go when told', async () => {
    await open();
    await page.evaluate(
      `(() => { const el = document.createElement('div'); el.id = 'other'; el.lang = 'fr'; el.dir = 'rtl'; document.body.append(el); window.stopOther = window.follow(el); })()`
    );
    const other = () =>
      page.evaluate<{ lang: string; dir: string }>(
        `({ lang: document.getElementById('other').lang, dir: document.getElementById('other').dir })`
      );
    expect(await other()).toEqual({ lang: 'en', dir: 'ltr' });
    await call('setLocale', 'ar');
    expect(await other()).toEqual({ lang: 'ar', dir: 'rtl' });
    await call('stopOther');
    await call('setLocale', 'zh-CN');
    expect(await other()).toEqual({ lang: 'ar', dir: 'rtl' });
    expect(await root()).toEqual({ lang: 'zh-CN', dir: 'ltr' });
  });
});

/**
 * An element's Typography -> Font in a real browser (#2328): beside the site's font styles, a font is chosen from the
 * project's imported fonts, the theme's, the font library and system fonts, or typed as a stack. Escape in the font
 * library it opens closes the library only. The editor's bridge is faked.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import type { AssetRecord } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://style-font.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { StyleControls } from ${renderer('panels/StyleControls')};`,
  `import { useStore } from ${renderer('store')};`,
  "import { registerPacks } from '@catalogue/index';",
  'registerPacks([window.__theme]);',
  'const state = window.__project;',
  "useStore.setState({ snapshot: { workspaceKey: 'opening-1', revision: 1, state } });",
  'window.sets = [];',
  'function Host() {',
  '  const [styles, setStyles] = useState({});',
  '  const onSet = (prop, value) => {',
  '    window.sets.push([prop, value]);',
  '    setStyles((s) => { const base = { ...(s.base ?? {}) }; if (value === null) delete base[prop]; else base[prop] = value; return { base }; });',
  '  };',
  "  return h(StyleControls, { styles, inherited: undefined, allowed: ['fontFamily'], tokens: window.__theme.tokens, onSet });",
  '}',
  "createRoot(document.getElementById('root')).render(h(Host));"
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.builder = new Proxy({}, {
    get: (_, key) => key === 'project' ? new Proxy({}, {
      get: (_, k) => k === 'addLibraryFont'
        ? async (ref) => ({ ok: true, family: 'Library ' + ref.id, stack: "'Library " + ref.id + "', system-ui, sans-serif", assetIds: ['a_lib'] })
        : k === 'fontLibraryPreview' ? async () => ({ ok: false, message: 'offline' })
        : any('project.' + String(k))
    }) : any(String(key))
  });
`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'style-font',
        enforce: 'pre',
        resolveId: (id, importer) => (id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null),
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('StyleControls did not bundle');
  return chunk.code;
}

const face = (id: string, family: string, category?: 'serif'): AssetRecord => ({
  id,
  name: family,
  file: `static/assets/${id}-1a2b3c4d.woff2`,
  mime: 'font/woff2',
  bytes: 1000,
  hash: `hash-${id}`,
  kind: 'font',
  createdAt: '2026-01-01T00:00:00.000Z',
  font: { family, weight: '400', style: 'normal', ...(category ? { category } : {}) }
});

describe.skipIf(!browserInstalled)("An element's Font control (#2328)", { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Fonts', false);
  for (const a of [face('serif4', 'Source Serif 4', 'serif')]) state.assets.assets[a.id] = a;
  const project = JSON.stringify(state).replace(/</g, '\\u003c');
  const theme = JSON.stringify(findTheme(state.site.themeId)).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  const open = async () => {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__theme = ${theme}; window.__project = ${project};</script><script src="/app.js"></script>` })
    );
    await page.goto(`${SITE}/`);
    await page.getByLabel('Font', { exact: true }).waitFor();
  };
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  const sets = () => page.evaluate<[string, unknown][]>('window.sets');
  const picker = () => page.getByLabel('Font', { exact: true });
  const fonts = () => page.getByLabel('Font: choose a font');

  it("offers the project's, the theme's, the library's and system fonts beside the site's font styles", async () => {
    await open();
    // The site's font styles stay in the main list.
    expect(await picker().locator('optgroup[label="Site styles"] option').count()).toBeGreaterThan(0);
    await picker().selectOption({ label: 'Another font…' });
    // Choosing another font opens the font list, focused, with nothing chosen yet.
    await expect.poll(() => page.evaluate('document.activeElement?.getAttribute("aria-label")')).toBe('Font: choose a font');
    expect(await fonts().locator('optgroup[label="Imported fonts"] option').allTextContents()).toEqual(['Source Serif 4']);
    expect(await fonts().locator('optgroup[label="Built-in fonts"] option').count()).toBeGreaterThan(0);
    expect(await fonts().locator('optgroup[label="Font library (added when chosen)"] option').count()).toBeGreaterThan(0);
    expect(await page.getByLabel('Browse the font library for this element').count()).toBe(1);
    expect(await page.getByLabel('Add a font file for this element').count()).toBe(1);
    expect(await sets()).toEqual([]);
    // An imported font is written as its stack.
    await fonts().selectOption({ label: 'Source Serif 4' });
    expect(await sets()).toEqual([['fontFamily', "'Source Serif 4', Georgia, 'Times New Roman', serif"]]);
    expect(await fonts().inputValue()).toBe("'Source Serif 4', Georgia, 'Times New Roman', serif");
    // A system font, and a stack typed by hand.
    await fonts().selectOption({ label: 'Monospace' });
    expect((await sets()).at(-1)).toEqual(['fontFamily', "ui-monospace, 'SF Mono', Menlo, Consolas, monospace"]);
    await page.getByLabel('Font stack').fill('Avenir, Arial, sans-serif');
    await page.getByLabel('Font stack').press('Enter');
    expect((await sets()).at(-1)).toEqual(['fontFamily', 'Avenir, Arial, sans-serif']);
    // A font from the library is added, then used.
    const library = await fonts().locator('optgroup[label="Font library (added when chosen)"] option').first().getAttribute('value');
    await fonts().selectOption(library!);
    await expect.poll(async () => (await sets()).at(-1)?.[1]).toMatch(/^'Library /);
    // A site style is still a link.
    const token = await picker().locator('optgroup[label="Site styles"] option').first().getAttribute('value');
    await picker().selectOption(token!);
    expect((await sets()).at(-1)).toEqual(['fontFamily', { token: token!.slice('token:'.length) }]);
  });

  it('closes only the font library on Escape, keeping the font being chosen', async () => {
    await open();
    await picker().selectOption({ label: 'Another font…' });
    await page.getByLabel('Browse the font library for this element').click();
    await page.getByRole('dialog').waitFor();
    await page.keyboard.press('Escape');
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0);
    expect(await fonts().count()).toBe(1);
    // Escape in the draft itself still discards it.
    await fonts().focus();
    await page.keyboard.press('Escape');
    await expect.poll(() => fonts().count()).toBe(0);
    expect(await sets()).toEqual([]);
  });
});

/**
 * An element's Typography -> Font in a real browser (#2328): beside the site's font styles, a font is chosen from the
 * project's imported fonts, the theme's, the font library and system fonts, or typed as a stack. Escape in the font
 * library it opens closes the library only. Add style offers the font library too. The editor's bridge is faked.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import { installedFonts } from '@catalogue/fonts';
import type { AssetRecord } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://style-font.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { StyleControls } from ${renderer('panels/StyleControls')};`,
  `import { CustomTokens } from ${renderer('panels/CustomTokens')};`,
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
  "  if (window.__view === 'custom') return h(CustomTokens, { state, onEditText: () => {} });",
  "  return h(StyleControls, { styles, inherited: undefined, allowed: ['fontFamily'], tokens: window.__theme.tokens, onSet });",
  '}',
  "createRoot(document.getElementById('root')).render(h(Host));"
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.calls = [];
  let held = null;
  window.hold = () => { let r; held = new Promise((x) => (r = x)); window.release = r; };
  const project = {
    addLibraryFont: async (ref, opening) => {
      window.calls.push([ref, opening]);
      if (held) await held;
      return { ok: true, family: 'Library ' + ref.id, stack: "'Library " + ref.id + "', system-ui, sans-serif", assetIds: ['a_lib'] };
    },
    fontLibraryPreview: async () => ({ ok: false, message: 'offline' })
  };
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? new Proxy(project, { get: (t, k) => (k in t ? t[k] : any('project.' + String(k))) }) : any(String(key))) });
  // Escape the editor itself would read, as leaving the selection.
  window.escapes = 0;
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.escapes++; });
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
        name: 'style-font',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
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
  const themeFont = installedFonts(state)[0]!;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  const open = async (view = 'styles') => {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__theme = ${theme}; window.__project = ${project}; window.__view = ${JSON.stringify(view)};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    // Yours opens its new-style form on demand, from Add style.
    if (view === 'custom') await page.locator('.ss-custom-add').click();
    await page.getByLabel(view === 'custom' ? 'Kind' : 'Font', { exact: true }).waitFor();
  };
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  const sets = () => page.evaluate<[string, unknown][]>('window.sets');
  const picker = () => page.getByLabel('Font', { exact: true });
  const fonts = () => page.getByLabel('Font: choose a font');
  const calls = () => page.evaluate<Array<[{ source: string; id: string }, string]>>('window.calls');

  it("offers the project's, the theme's, the library's and system fonts beside the site's font styles", async () => {
    await open();
    // The site's font styles stay in the main list.
    expect(await picker().locator('optgroup[label="Site styles"] option').count()).toBeGreaterThan(0);
    await picker().selectOption({ label: 'Another font…' });
    // Choosing another font opens the font list, focused, with nothing chosen yet.
    await expect.poll(() => page.evaluate('document.activeElement?.getAttribute("aria-label")')).toBe('Font: choose a font');
    expect(await fonts().locator('option:checked').textContent()).toBe('Choose a font…');
    expect(await fonts().getAttribute('aria-describedby')).toBeTruthy();
    expect(await fonts().locator('optgroup[label="Imported fonts"] option').allTextContents()).toEqual(['Source Serif 4']);
    expect(await fonts().locator('optgroup[label="Font library (added when chosen)"] option').count()).toBeGreaterThan(0);
    expect(await page.getByLabel('Browse the font library for this element').count()).toBe(1);
    expect(await page.getByLabel('Add a font file for this element').count()).toBe(1);
    expect(await sets()).toEqual([]);
    // An imported font is written as its stack.
    await fonts().selectOption({ label: 'Source Serif 4' });
    expect(await sets()).toEqual([['fontFamily', "'Source Serif 4', Georgia, 'Times New Roman', serif"]]);
    expect(await fonts().inputValue()).toBe("'Source Serif 4', Georgia, 'Times New Roman', serif");
    // The theme's own font, a system font, and a stack typed by hand.
    await fonts().selectOption({ label: `${themeFont.name} (${themeFont.category})` });
    expect((await sets()).at(-1)).toEqual(['fontFamily', themeFont.stack]);
    await fonts().selectOption({ label: 'Monospace' });
    expect((await sets()).at(-1)).toEqual(['fontFamily', "ui-monospace, 'SF Mono', Menlo, Consolas, monospace"]);
    await page.getByLabel('Font stack').fill('Avenir, Arial, sans-serif');
    await page.getByLabel('Font stack').press('Enter');
    expect((await sets()).at(-1)).toEqual(['fontFamily', 'Avenir, Arial, sans-serif']);
    // A font from the library is added, then used.
    await fonts().selectOption({ label: 'Fira Code (monospace)' });
    await expect.poll(async () => (await sets()).at(-1)).toEqual(['fontFamily', "'Library fira-code', system-ui, sans-serif"]);
    expect(await calls()).toEqual([[{ source: 'bundled', id: 'fira-code' }, 'opening-1']]);
    // A site style is still a link.
    const token = await picker().locator('optgroup[label="Site styles"] option').first().getAttribute('value');
    await picker().selectOption(token!);
    expect((await sets()).at(-1)).toEqual(['fontFamily', { token: token!.slice('token:'.length) }]);
  });

  it('closes only the font library on Escape, keeping the font being chosen', async () => {
    await open();
    await picker().selectOption({ label: 'Another font…' });
    await page.getByLabel('Browse the font library for this element').click();
    const dialog = page.getByRole('dialog', { name: 'Font library' });
    // A control in the library that takes Escape itself leaves the dialog bubbling it, through React, to the draft.
    const search = dialog.getByRole('searchbox');
    await search.evaluate((el) =>
      (
        el as unknown as { addEventListener(type: string, fn: (e: { preventDefault(): void }) => void, opts?: { once?: boolean }): void }
      ).addEventListener('keydown', (e) => e.preventDefault(), { once: true })
    );
    await search.press('Escape');
    expect(await dialog.count()).toBe(1);
    expect(await fonts().count()).toBe(1);
    await search.press('Escape');
    await expect.poll(() => dialog.count()).toBe(0);
    expect(await fonts().count()).toBe(1);
    // Escape on the draft's own buttons discards it, and never reaches the editor too.
    const before = await page.evaluate<number>('window.escapes');
    await page.getByLabel('Browse the font library for this element').focus();
    // The keyboard's focus shows the button's tooltip, and the first Escape closes only that (WCAG 1.4.13).
    await expect.poll(() => page.locator('.tip').count()).toBe(1);
    await page.keyboard.press('Escape');
    await expect.poll(() => page.locator('.tip').count()).toBe(0);
    expect(await fonts().count()).toBe(1);
    expect(await page.evaluate<number>('window.escapes')).toBe(before);
    await page.keyboard.press('Escape');
    await expect.poll(() => fonts().count()).toBe(0);
    expect(await page.evaluate<number>('window.escapes')).toBe(before);
    expect(await sets()).toEqual([]);
  });

  it('never lets a font added from the library replace a stack typed while it was being added', async () => {
    await open();
    await picker().selectOption({ label: 'Another font…' });
    await page.evaluate('window.hold()');
    await fonts().selectOption({ label: 'Fira Code (monospace)' });
    await expect.poll(calls).toHaveLength(1);
    await page.getByLabel('Font stack').fill('Avenir, Arial, sans-serif');
    await page.getByLabel('Font stack').press('Enter');
    expect(await sets()).toEqual([['fontFamily', 'Avenir, Arial, sans-serif']]);
    await page.evaluate('window.release()');
    // The add's answer lands (the list comes back), choosing nothing.
    await expect.poll(() => fonts().isEnabled()).toBe(true);
    expect(await sets()).toEqual([['fontFamily', 'Avenir, Arial, sans-serif']]);
  });

  it('offers the font library and font files in Add style, named for the style being added', async () => {
    await open('custom');
    await page.getByLabel('Kind', { exact: true }).selectOption({ label: 'Font' });
    expect(await page.getByLabel('Browse the font library for the new style').count()).toBe(1);
    await page.getByLabel('Name', { exact: true }).fill('  Display  ');
    expect(await page.getByLabel('Browse the font library for Display').count()).toBe(1);
    expect(await page.getByLabel('Add a font file for Display').count()).toBe(1);
    const font = page.getByLabel('Font', { exact: true });
    await font.selectOption({ label: 'Fira Code (monospace)' });
    await expect.poll(() => font.locator('option:checked').textContent()).toBe('Custom: Library fira-code');
    expect(await calls()).toEqual([[{ source: 'bundled', id: 'fira-code' }, 'opening-1']]);
  });
});

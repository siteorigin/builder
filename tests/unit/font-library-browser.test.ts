/**
 * The font library in the font select, in a real browser (#1916): the families the app ships are offered where a font
 * can be added, and choosing one adds it to the project and uses it; the library dialog adds a family the same way.
 * An answer for a project that has closed since chooses nothing. The editor's bridge is faked.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import { FONT_LIBRARY } from '@catalogue/font-library';
import { installedFonts } from '@catalogue/fonts';
import type { AssetRecord } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://font-library.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { FontSelect } from ${renderer('panels/FontSelect')};`,
  `import { useStore } from ${renderer('store')};`,
  "import { registerPacks } from '@catalogue/index';",
  'registerPacks([window.__theme]);',
  'const state = window.__project;',
  "useStore.setState({ snapshot: { workspaceKey: 'opening-1', state } });",
  'window.reopen = () => useStore.setState({ snapshot: { workspaceKey: "opening-2", state } });',
  'window.chosen = [];',
  'function Host() {',
  "  const [stack, setStack] = useState(\"system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif\");",
  "  return h(FontSelect, { id: 'font', label: 'Display font', importable: 'Display font', state, stack, onChoose: (next) => { window.chosen.push(next); setStack(next); } });",
  '}',
  "createRoot(document.getElementById('root')).render(h(Host));"
].join('\n');

/** The bridge: the font library's calls answered by the test (held until `release()`), everything else inert. */
/** A real font file, so the dialog's previews draw. */
const PREVIEW_FONT = readFileSync(resolve('resources/font-library/fira-code/fira-code-latin-wght-normal.woff2')).toString('base64');
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.calls = [];
  window.previews = [];
  let held = null;
  window.hold = () => { let r; held = new Promise((x) => (r = x)); window.release = r; };
  const project = {
    addLibraryFont: async (ref, opening) => {
      window.calls.push([ref, opening]);
      if (held) await held;
      const family = ref.id.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
      return { ok: true, family, stack: "'" + family + "', system-ui, sans-serif", assetIds: ['a_1'] };
    },
    fontLibraryPreview: async (ref, text) => {
      window.previews.push([ref.id, text ?? null]);
      return { ok: true, sample: 'The quick brown fox', files: [{ file: 'a.woff2', bytes: Uint8Array.from(atob('${PREVIEW_FONT}'), (c) => c.charCodeAt(0)) }] };
    },
    fontsourceFamilies: async () => ({ ok: true, families: [
      { id: 'alpha-serif', family: 'Alpha Serif', category: 'serif', subsets: ['latin'], italic: true },
      { id: 'zeta-sans', family: 'Zeta Sans', category: 'sans-serif', subsets: ['latin'], italic: false },
      { id: 'noto-sans-jp', family: 'Noto Sans JP', category: 'sans-serif', subsets: ['japanese', 'latin'], italic: false },
      { id: 'source-code-pro', family: 'Source Code Pro', category: 'monospace', subsets: ['latin', 'greek'], italic: true },
      { id: 'fira-code', family: 'Fira Code', category: 'monospace', subsets: ['latin', 'latin-ext'], italic: false },
      { id: 'hand-script', family: 'Hand Script', category: 'handwriting', subsets: ['latin'], italic: false },
      { id: 'inter', family: 'Inter', category: 'sans-serif', subsets: ['latin', 'cyrillic'], italic: true }
    ] })
  };
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? new Proxy(project, { get: (t, k) => (k in t ? t[k] : any('project.' + String(k))) }) : any(String(key))) });
`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'font-library',
        enforce: 'pre',
        resolveId: (id, importer) => (id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null),
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('FontSelect did not bundle');
  return chunk.code;
}

const face = (id: string, family: string): AssetRecord => ({
  id,
  name: family,
  file: `static/assets/${id}-1a2b3c4d.woff2`,
  mime: 'font/woff2',
  bytes: 1000,
  hash: `hash-${id}`,
  kind: 'font',
  createdAt: '2026-01-01T00:00:00.000Z',
  font: { family, weight: '100 800', style: 'normal', category: 'monospace' }
});

describe.skipIf(!browserInstalled)('the font library in the font select (#1916)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  // The project already has JetBrains Mono: the library offers it no more.
  const state = createStarterState('business', 'Fonts', false);
  state.assets.assets.jbm = face('jbm', 'JetBrains Mono');
  const project = JSON.stringify(state).replace(/</g, '\\u003c');
  const theme = JSON.stringify(findTheme(state.site.themeId)).replace(/</g, '\\u003c');
  const inter = installedFonts(state).find((f) => f.name === 'Inter')!;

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
    await page.locator('#font').waitFor();
  };
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });
  const chosen = () => page.evaluate<string[]>('window.chosen');
  const calls = () => page.evaluate<Array<[{ source: string; id: string }, string]>>('window.calls');

  it('offers the library’s families the project lacks, monospace among them, and adds and uses the one chosen', async () => {
    await open();
    const offered = await page.evaluate<string[]>(`[...document.querySelectorAll('#font optgroup[label="Font library (added when chosen)"] option')].map((o) => o.textContent)`);
    expect(offered).toEqual(FONT_LIBRARY.filter((f) => f.name !== 'JetBrains Mono').map((f) => `${f.name} (${f.category})`));
    expect(offered).toContain('Fira Code (monospace)');
    await page.locator('#font').selectOption({ label: 'Outfit (sans-serif)' });
    await expect.poll(chosen).toEqual(["'Outfit', system-ui, sans-serif"]);
    expect(await calls()).toEqual([[{ source: 'bundled', id: 'outfit' }, 'opening-1']]);
  });

  it('chooses nothing when the project closed before the family was added', async () => {
    await open();
    await page.evaluate('window.hold()');
    await page.locator('#font').selectOption({ label: 'Sora (sans-serif)' });
    await expect.poll(calls).toHaveLength(1);
    await expect.poll(() => page.getByRole('status').textContent()).toBe('Adding Sora…');
    await page.evaluate('window.reopen(); window.release()');
    await expect.poll(() => page.locator('#font').isEnabled()).toBe(true);
    expect(await chosen()).toEqual([]);
  });

  it('adds a family from the library dialog, from the app’s own families or Fontsource’s, and uses it', async () => {
    await open();
    await page.getByRole('button', { name: 'Browse the font library for Display font' }).click();
    const dialog = page.getByRole('dialog', { name: 'Font library' });
    await dialog.getByRole('button', { name: /^Fira Code/ }).click();
    await dialog.getByRole('button', { name: 'Add and use for Display font' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await expect.poll(chosen).toEqual(["'Fira Code', system-ui, sans-serif"]);
    // Fontsource's families, searched by name.
    await page.getByRole('button', { name: 'Browse the font library for Display font' }).click();
    await dialog.getByRole('radio', { name: 'All of Fontsource' }).click();
    await dialog.getByRole('searchbox', { name: 'Search fonts' }).fill('zeta');
    await expect.poll(() => dialog.locator('[data-font-library]').allTextContents()).toEqual([expect.stringContaining('Zeta Sans')]);
    await dialog.getByRole('button', { name: 'Add and use for Display font' }).click();
    await expect.poll(chosen).toEqual(["'Fira Code', system-ui, sans-serif", "'Zeta Sans', system-ui, sans-serif"]);
    // Noto Sans JP from the app's own files, Japanese and all; Source Code Pro from Fontsource, with every subset it has.
    for (const name of ['noto', 'source code']) {
      await page.getByRole('button', { name: 'Browse the font library for Display font' }).click();
      await dialog.getByRole('radio', { name: 'All of Fontsource' }).click();
      await dialog.getByRole('searchbox', { name: 'Search fonts' }).fill(name);
      await dialog.getByRole('button', { name: 'Add and use for Display font' }).click();
      await dialog.waitFor({ state: 'hidden' });
    }
    expect((await calls()).map(([ref]) => ref)).toEqual([
      { source: 'bundled', id: 'fira-code' },
      { source: 'fontsource', id: 'zeta-sans' },
      { source: 'bundled', id: 'noto-sans-jp' },
      { source: 'fontsource', id: 'source-code-pro' }
    ]);
  });

  it('narrows the list by kind of font, previews the author’s own words, and knows the shipped and theme families (#2329)', async () => {
    await open();
    await page.getByRole('button', { name: 'Browse the font library for Display font' }).click();
    const dialog = page.getByRole('dialog', { name: 'Font library' });
    const ids = () => dialog.locator('[data-font-library]').evaluateAll((rows) => rows.map((r) => (r as unknown as { getAttribute(name: string): string | null }).getAttribute('data-font-library')));
    await dialog.getByRole('group', { name: 'Kind of font' }).getByRole('button', { name: 'Monospace' }).click();
    expect(await ids()).toEqual(FONT_LIBRARY.filter((f) => f.category === 'monospace').map((f) => f.id));
    // The sample is the family's own until the author types theirs, and again once it is cleared.
    const sample = dialog.locator('[data-font-library-sample]');
    await expect.poll(() => sample.textContent()).toBe('The quick brown fox');
    await dialog.getByRole('textbox', { name: 'Sample text' }).fill('Acme & Co. 2026');
    await expect.poll(() => sample.textContent()).toBe('Acme & Co. 2026');
    // The files those words need are asked for once typing stops, and the family stays drawn meanwhile.
    await expect.poll(() => page.evaluate<Array<[string, string | null]>>('window.previews')).toContainEqual(['jetbrains-mono', 'Acme & Co. 2026']);
    expect(await sample.evaluate((el) => {
      const { document } = globalThis as unknown as { document: { fonts: Iterable<{ family: string; status: string }> } };
      const family = (el as unknown as { style: { fontFamily: string } }).style.fontFamily.replace(/"/g, '');
      return [...document.fonts].some((f) => f.family.replace(/"/g, '') === family && f.status === 'loaded');
    })).toBe(true);
    await dialog.getByRole('textbox', { name: 'Sample text' }).fill('');
    await expect.poll(() => sample.textContent()).toBe('The quick brown fox');
    // Fontsource's handwriting families; a filter and a search together.
    await dialog.getByRole('radio', { name: 'All of Fontsource' }).click();
    await dialog.getByRole('group', { name: 'Kind of font' }).getByRole('button', { name: 'Handwriting' }).click();
    await expect.poll(ids).toEqual(['hand-script']);
    await dialog.getByRole('searchbox', { name: 'Search fonts' }).fill('zeta');
    await expect.poll(() => dialog.locator('.font-library-state').textContent()).toBe('No handwriting families match “zeta”.');
    await dialog.getByRole('searchbox', { name: 'Search fonts' }).fill('');
    await dialog.getByRole('group', { name: 'Kind of font' }).getByRole('button', { name: 'All' }).click();
    // A shipped family whose included copy has every script Fontsource lists is the app's own, offline.
    await expect.poll(() => dialog.locator('[data-font-library="fira-code"] .font-library-detail').textContent()).toContain('included, works offline');
    expect(await dialog.locator('[data-font-library="source-code-pro"] .font-library-detail').textContent()).toContain('more scripts than the included copy');
    // The theme's own Inter is in the project's fonts already: choosing it uses the theme's stack and adds nothing.
    await expect.poll(() => dialog.locator('[data-font-library="inter"] .badge').textContent()).toBe('In your fonts');
    await dialog.locator('[data-font-library="inter"]').click();
    await dialog.getByRole('button', { name: 'Use for Display font' }).click();
    await dialog.waitFor({ state: 'hidden' });
    expect(await chosen()).toEqual([inter.stack]);
    expect(await calls()).toEqual([]);
  });
});

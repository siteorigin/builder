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
import { appCss, controlHeights } from './control-heights';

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
  '  const [stack, setStack] = useState("system-ui, -apple-system, \'Segoe UI\', Roboto, sans-serif");',
  "  return h(FontSelect, { id: 'font', label: 'Display font', importable: 'Display font', exclude: window.__exclude, state, stack, onChoose: (next) => { window.chosen.push(next); setStack(next); } });",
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
      return { ok: true, sample: 'The quick brown fox', files: [{ file: 'a.woff2', bytes: Uint8Array.from(atob('${PREVIEW_FONT}'), (c) => c.charCodeAt(0)), weight: '400' }], facts: window.previewFacts?.[ref.id] ?? { weights: '400', italic: false, license: 'OFL-1.1' }, missing: '', partial: false };
    },
    fontsourceFamilies: async () => ({ ok: true, families: [
      { id: 'alpha-serif', family: 'Alpha Serif', category: 'serif', subsets: ['latin'], italic: true, weights: [400], variable: true },
      { id: 'zeta-sans', family: 'Zeta Sans', category: 'sans-serif', subsets: ['latin'], italic: false, weights: [400], variable: true },
      { id: 'noto-sans-jp', family: 'Noto Sans JP', category: 'sans-serif', subsets: ['japanese', 'latin'], italic: false, weights: [400], variable: true },
      { id: 'source-code-pro', family: 'Source Code Pro', category: 'monospace', subsets: ['latin', 'greek'], italic: true, weights: [400], variable: true },
      { id: 'fira-code', family: 'Fira Code', category: 'monospace', subsets: ['latin', 'latin-ext'], italic: false, weights: [400], variable: true },
      { id: 'hand-script', family: 'Hand Script', category: 'handwriting', subsets: ['latin'], italic: false, weights: [400], variable: true },
      { id: 'inter', family: 'Inter', category: 'sans-serif', subsets: ['latin', 'cyrillic'], italic: true, weights: [400], variable: true },
      { id: 'lora', family: 'Lora', category: 'serif', subsets: ['latin'], italic: true, weights: [400], variable: true },
      ...(window.extraFamilies ?? [])
    ] })
  };
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? new Proxy(project, { get: (t, k) => (k in t ? t[k] : any('project.' + String(k))) }) : any(String(key))) });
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
        name: 'font-library',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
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
  const open = async (exclude?: string) => {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__theme = ${theme}; window.__project = ${project}; window.__exclude = ${JSON.stringify(exclude ?? null) ?? 'null'} ?? undefined;</script><script src="/app.js"></script>`
          })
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
    const offered = await page.evaluate<string[]>(
      `[...document.querySelectorAll('#font optgroup[label="Font library (added when chosen)"] option')].map((o) => o.textContent)`
    );
    expect(offered).toEqual(FONT_LIBRARY.filter((f) => f.name !== 'JetBrains Mono').map((f) => `${f.name} (${f.category})`));
    expect(offered).toContain('Fira Code (monospace)');
    await page.locator('#font').selectOption({ label: 'Outfit (sans-serif)' });
    await expect.poll(chosen).toEqual(["'Outfit', system-ui, sans-serif"]);
    expect(await calls()).toEqual([[{ source: 'bundled', id: 'outfit' }, 'opening-1']]);
  });

  it('draws its buttons as tall as the font select (#3389)', async () => {
    await open();
    await page.addStyleTag({ content: appCss('panels/AssetsPanel.css') });
    expect(await controlHeights(page.locator('.font-select'))).toEqual([26, 26, 26]);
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

  it('never offers the family being replaced, in the list or the library dialog, under its own name or a theme font’s (#2328)', async () => {
    await open('Fira Code');
    expect(await page.locator('#font optgroup[label^="Font library"] option').allTextContents()).not.toContainEqual(
      expect.stringContaining('Fira Code')
    );
    await page.getByRole('button', { name: 'Browse the font library for Display font' }).click();
    const dialog = () => page.getByRole('dialog', { name: 'Font library' });
    await dialog().waitFor();
    const rows = () => dialog().locator('[data-font-library]').allTextContents();
    expect(await rows()).not.toContainEqual(expect.stringContaining('Fira Code'));
    expect(await rows()).toContainEqual(expect.stringContaining('Source Code Pro'));
    await dialog().getByRole('radio', { name: 'All of Fontsource' }).click();
    await expect.poll(rows).toContainEqual(expect.stringContaining('Zeta Sans'));
    expect(await rows()).not.toContainEqual(expect.stringContaining('Fira Code'));
    await page.context().close();
    // The theme's Inter is left out by the family it declares.
    await open(inter.family);
    await page.getByRole('button', { name: 'Browse the font library for Display font' }).click();
    await dialog().getByRole('radio', { name: 'All of Fontsource' }).click();
    await expect.poll(rows).toContainEqual(expect.stringContaining('Zeta Sans'));
    expect(await rows()).not.toContainEqual(expect.stringMatching(/^Inter\b/));
    expect(await calls()).toEqual([]);
  });

  it('narrows the list by kind of font, previews the author’s own words, and knows the shipped and theme families (#2329)', async () => {
    await open();
    await page.getByRole('button', { name: 'Browse the font library for Display font' }).click();
    const dialog = page.getByRole('dialog', { name: 'Font library' });
    const ids = () =>
      dialog
        .locator('[data-font-library]')
        .evaluateAll((rows) =>
          rows.map((r) => (r as unknown as { getAttribute(name: string): string | null }).getAttribute('data-font-library'))
        );
    await dialog.getByRole('radiogroup', { name: 'Kind of font' }).getByRole('radio', { name: 'Monospace' }).click();
    expect(await ids()).toEqual(FONT_LIBRARY.filter((f) => f.category === 'monospace').map((f) => f.id));
    // The sample is the family's own until the author types theirs, and again once it is cleared.
    const sample = dialog.locator('[data-font-library-sample]');
    await expect.poll(() => sample.textContent()).toBe('The quick brown fox');
    await dialog.getByRole('textbox', { name: 'Preview text' }).fill('Acme & Co. 2026');
    await expect.poll(() => sample.textContent()).toBe('Acme & Co. 2026');
    // The files those words need are asked for once typing stops, and the family stays drawn meanwhile.
    await expect
      .poll(() => page.evaluate<Array<[string, string | null]>>('window.previews'))
      .toContainEqual(['jetbrains-mono', 'Acme & Co. 2026']);
    expect(
      await sample.evaluate((el) => {
        const { document } = globalThis as unknown as { document: { fonts: Iterable<{ family: string; status: string }> } };
        // The family's own face, first in its stack (the app's font follows for characters it lacks).
        const family = (el as unknown as { style: { fontFamily: string } }).style.fontFamily.split(',')[0].trim().replace(/"/g, '');
        return [...document.fonts].some((f) => f.family.replace(/"/g, '') === family && f.status === 'loaded');
      })
    ).toBe(true);
    await dialog.getByRole('textbox', { name: 'Preview text' }).fill('');
    await expect.poll(() => sample.textContent()).toBe('The quick brown fox');
    // Fontsource's handwriting families; a filter and a search together.
    await dialog.getByRole('radio', { name: 'All of Fontsource' }).click();
    await dialog.getByRole('radiogroup', { name: 'Kind of font' }).getByRole('radio', { name: 'Handwriting' }).click();
    await expect.poll(ids).toEqual(['hand-script']);
    await dialog.getByRole('searchbox', { name: 'Search fonts' }).fill('zeta');
    await expect.poll(() => dialog.locator('.font-library-none strong').textContent()).toBe('No handwriting families match “zeta”');
    await dialog.getByRole('searchbox', { name: 'Search fonts' }).fill('');
    await dialog.getByRole('radiogroup', { name: 'Kind of font' }).getByRole('radio', { name: 'All', exact: true }).click();
    // A shipped family whose included copy has every script Fontsource lists is the app's own, offline.
    await expect
      .poll(() => dialog.locator('[data-font-library="fira-code"] .font-library-detail').textContent())
      .toContain('works offline');
    expect(await dialog.locator('[data-font-library="source-code-pro"] .font-library-detail').textContent()).toContain(
      'more scripts online'
    );
    // The theme's own Inter is served already, and says so: choosing it uses the theme's stack and adds nothing.
    await expect.poll(() => dialog.locator('[data-font-library="inter"] .badge').textContent()).toBe('In your theme');
    await dialog.locator('[data-font-library="inter"]').click();
    await dialog.getByRole('button', { name: 'Use for Display font' }).click();
    await dialog.waitFor({ state: 'hidden' });
    expect(await chosen()).toEqual([inter.stack]);
    expect(await calls()).toEqual([]);
  });

  it('finds serif families without the sans-serif ones, offers Fontsource when nothing included matches, and moves through the rows by keyboard (#2285)', async () => {
    await open();
    await page.getByRole('button', { name: 'Browse the font library for Display font' }).click();
    const dialog = page.getByRole('dialog', { name: 'Font library' });
    const ids = () =>
      dialog
        .locator('[data-font-library]')
        .evaluateAll((rows) =>
          rows.map((r) => (r as unknown as { getAttribute(name: string): string | null }).getAttribute('data-font-library'))
        );
    const search = dialog.getByRole('searchbox', { name: 'Search fonts' });
    const kinds = dialog.getByRole('radiogroup', { name: 'Kind of font' });
    const serifs = FONT_LIBRARY.filter((f) => f.category === 'serif').map((f) => f.id);
    const sans = FONT_LIBRARY.filter((f) => f.category === 'sans-serif').map((f) => f.id);
    // `serif` is a kind of its own, not the end of `Sans-serif`; `sans` and `sans serif` still find the sans-serif families.
    await search.fill('serif');
    await expect.poll(ids).toEqual(serifs);
    for (const q of ['sans', 'sans serif', 'Sans-serif']) {
      await search.fill(q);
      await expect.poll(ids).toEqual(sans);
    }
    // A search across the name and the kind, part of a name, and a phrase of a description find their family; a
    // name with the wrong kind finds nothing.
    await search.fill('ewsrea');
    await expect.poll(ids).toEqual(['newsreader']);
    await search.fill('newsreader serif');
    await expect.poll(ids).toEqual(['newsreader']);
    await search.fill('newsreader monospace');
    await expect.poll(ids).toEqual([]);
    await search.fill('code, specs');
    await expect.poll(ids).toEqual(['jetbrains-mono']);
    // A family the app does not ship is one click from Fontsource, still searched for, whatever kind was chosen.
    await kinds.getByRole('radio', { name: 'Serif', exact: true }).click();
    await search.fill('zeta');
    await expect.poll(() => dialog.locator('.font-library-none strong').textContent()).toContain('No serif families match “zeta”');
    await dialog.getByRole('button', { name: 'Search Fontsource for “zeta”' }).click();
    await expect.poll(ids).toEqual(['zeta-sans']);
    expect(await dialog.getByRole('radio', { name: 'All of Fontsource' }).isChecked()).toBe(true);
    expect(await kinds.getByRole('radio', { name: 'All', exact: true }).isChecked()).toBe(true);
    expect(
      await search.evaluate((el) => (el as unknown as { ownerDocument: { activeElement: unknown } }).ownerDocument.activeElement === el)
    ).toBe(true);
    // Listed by name rather than by popularity, so the rows below are in the listing's own order.
    await dialog.getByRole('combobox', { name: 'Order' }).selectOption('name');
    await search.focus();
    // Lora is a serif by its kind alone.
    await search.fill('serif');
    await expect.poll(ids).toEqual(['alpha-serif', 'lora']);
    await search.fill('works offline');
    await expect.poll(ids).toEqual(['noto-sans-jp', 'fira-code']);
    await search.fill('');
    const all = ['alpha-serif', 'zeta-sans', 'noto-sans-jp', 'source-code-pro', 'fira-code', 'hand-script', 'inter', 'lora'];
    await expect.poll(ids).toEqual(all);
    const pressed = () => dialog.locator('[aria-pressed="true"][data-font-library]').getAttribute('data-font-library');
    const stops = () =>
      dialog
        .locator('[data-font-library]')
        .evaluateAll((rows) =>
          rows
            .filter((r) => (r as unknown as { tabIndex: number }).tabIndex >= 0)
            .map((r) => (r as unknown as { getAttribute(name: string): string | null }).getAttribute('data-font-library'))
        );
    const focused = () =>
      page.evaluate<string | null>(
        'document.activeElement?.getAttribute("data-font-library") ?? document.activeElement?.textContent ?? null'
      );
    // From the search box the arrows move the choice and the typing goes on there.
    expect(await pressed()).toBe('alpha-serif');
    await search.press('ArrowDown');
    await expect.poll(pressed).toBe('zeta-sans');
    await search.press('ArrowDown');
    await expect.poll(pressed).toBe('noto-sans-jp');
    await search.press('ArrowUp');
    await expect.poll(pressed).toBe('zeta-sans');
    expect(
      await search.evaluate((el) => (el as unknown as { ownerDocument: { activeElement: unknown } }).ownerDocument.activeElement === el)
    ).toBe(true);
    // The list is one Tab stop, the row chosen; in it the arrows, Home and End move the choice and focus together.
    expect(await stops()).toEqual(['zeta-sans']);
    await dialog.locator('[data-font-library="zeta-sans"]').focus();
    await page.keyboard.press('ArrowDown');
    await expect.poll(pressed).toBe('noto-sans-jp');
    expect(await focused()).toBe('noto-sans-jp');
    await page.keyboard.press('End');
    await expect.poll(pressed).toBe('lora');
    expect(await focused()).toBe('lora');
    await page.keyboard.press('ArrowUp');
    await expect.poll(pressed).toBe('inter');
    expect(await focused()).toBe('inter');
    await page.keyboard.press('Home');
    await expect.poll(pressed).toBe('alpha-serif');
    expect(await focused()).toBe('alpha-serif');
    await page.keyboard.press('ArrowUp');
    expect(await pressed()).toBe('alpha-serif');
    expect(await stops()).toEqual(['alpha-serif']);
    // One Tab leaves the list for the family's Preview text, then the dialog's buttons.
    await page.keyboard.press('Tab');
    expect(await page.evaluate<string | null>('document.activeElement?.getAttribute("placeholder") ?? null')).toBe('Type your own words');
    await page.keyboard.press('Tab');
    expect(await focused()).toBe('Cancel');
    await page.keyboard.press('Tab');
    expect(await focused()).toBe('Add and use for Display font');
    // Enter in the search box adds the family chosen.
    await search.focus();
    await search.press('ArrowDown');
    await expect.poll(pressed).toBe('zeta-sans');
    await search.press('Enter');
    await dialog.waitFor({ state: 'hidden' });
    expect(await calls()).toEqual([[{ source: 'fontsource', id: 'zeta-sans' }, 'opening-1']]);
    expect(await chosen()).toEqual(["'Zeta Sans', system-ui, sans-serif"]);
  });

  it('lists the weights a static Fontsource family has, by name, never a range it does not draw (#5568)', async () => {
    await open();
    await page.evaluate(`
      window.extraFamilies = [
        { id: 'lato', family: 'Lato', category: 'sans-serif', subsets: ['latin', 'latin-ext'], italic: true, weights: [100, 300, 400, 700, 900], variable: false },
        { id: 'bebas-neue', family: 'Bebas Neue', category: 'display', subsets: ['latin'], italic: false, weights: [400], variable: false },
        { id: 'odd-static', family: 'Odd Static', category: 'serif', subsets: ['latin'], italic: false, weights: [350, 700], variable: false },
        { id: 'oswald', family: 'Oswald', category: 'sans-serif', subsets: ['latin'], italic: false, weights: [200, 700], variable: true }
      ];
      window.previewFacts = { lato: { weights: '100 900', steps: [100, 300, 400, 700, 900], italic: true, license: 'OFL-1.1' } };
    `);
    await page.getByRole('button', { name: 'Browse the font library for Display font' }).click();
    const dialog = page.getByRole('dialog', { name: 'Font library' });
    await dialog.getByRole('radio', { name: 'All of Fontsource' }).click();
    const detail = (id: string) => dialog.locator(`[data-font-library="${id}"] .font-library-detail`).textContent();
    await expect.poll(() => detail('lato')).toBe('Sans-serif, thin, light, regular, bold and black with italics');
    expect(await detail('bebas-neue')).toBe('Display, weight 400');
    expect(await detail('odd-static')).toBe('Serif, weights 350 and 700');
    // A variable family draws every weight between its ends.
    expect(await detail('oswald')).toBe('Sans-serif, weights 200–700');
    // Display and handwriting are kinds to search by.
    await dialog.getByRole('radiogroup', { name: 'Kind of font' }).getByRole('radio', { name: 'Display' }).click();
    await expect
      .poll(() =>
        dialog
          .locator('[data-font-library]')
          .evaluateAll((rows) =>
            rows.map((r) => (r as unknown as { getAttribute(n: string): string | null }).getAttribute('data-font-library'))
          )
      )
      .toEqual(['bebas-neue']);
    await dialog.getByRole('radiogroup', { name: 'Kind of font' }).getByRole('radio', { name: 'All', exact: true }).click();
    // Its preview names the same weights.
    await dialog.getByRole('searchbox', { name: 'Search fonts' }).fill('lato');
    await dialog.locator('[data-font-library="lato"]').click();
    await expect.poll(() => dialog.locator('.font-library-facts').textContent()).toContain('Thin, Light, Regular, Bold and Black');
    expect(await dialog.locator('.font-library-facts').textContent()).not.toContain('100–900');
  });

  it('chooses and focuses the first family Show more lists (#2285)', async () => {
    await open();
    await page.evaluate(
      "window.extraFamilies = Array.from({ length: 130 }, (_, i) => ({ id: 'bulk-' + (i + 100), family: 'Bulk ' + (i + 100), category: 'display', subsets: ['latin'], italic: false, weights: [400], variable: true }))"
    );
    await page.getByRole('button', { name: 'Browse the font library for Display font' }).click();
    const dialog = page.getByRole('dialog', { name: 'Font library' });
    await dialog.getByRole('radio', { name: 'All of Fontsource' }).click();
    const more = dialog.getByRole('button', { name: /^Show 18 more$/ });
    await more.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => dialog.locator('[data-font-library]').count()).toBe(138);
    const next = await dialog.locator('[data-font-library]').nth(120).getAttribute('data-font-library');
    await expect.poll(() => page.evaluate<string | null>('document.activeElement?.getAttribute("data-font-library") ?? null')).toBe(next);
    expect(await dialog.locator('[aria-pressed="true"][data-font-library]').getAttribute('data-font-library')).toBe(next);
  });
});

/**
 * The Background image overlay in the panel, in a real browser with the app's own stylesheet (#2330): the overlay's
 * swatch sits clear of the picker's text (None, a preset, Custom), and a custom overlay has a colour swatch whose
 * picker saves a colour the overlay takes. The stylesheet is bundled with a panel's rules ahead of the app's own, as a
 * build may order them, so only the layer order the app's page declares first keeps the picker's inset.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AssetRecord, BackgroundImageValue, ElementNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { effectiveTokens } from '@engine/effective-tokens';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://overlay.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

function studio(): ProjectState {
  const s = createStarterState('blank', 'Overlays', false);
  const asset: AssetRecord = {
    id: 'a_hero',
    name: 'hero',
    file: 'static/assets/hero.png',
    mime: 'image/png',
    bytes: 200,
    width: 8,
    height: 8,
    hash: 'a_hero',
    kind: 'image',
    createdAt: '2026-01-01T00:00:00.000Z'
  };
  s.assets.assets = { a_hero: asset };
  // A background colour no default has, so the panel's paint of it is told from any other.
  s.tokens.overrides['color.background'] = '#336699';
  const page = s.pages[s.site.homePageId];
  page.nodes.n_band = { id: 'n_band', kind: 'element', tag: 'div', children: [] } as ElementNode;
  page.rootIds.push('n_band');
  return s;
}

/** The layer order the app's page declares ahead of every stylesheet (src/renderer/index.html). */
const LAYERS = /<style>(@layer [^<]*)<\/style>/.exec(readFileSync(resolve('src/renderer/index.html'), 'utf8'))?.[1] ?? '';

const ENTRY = [
  `import ${renderer('panels/StyleControls.css')};`,
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { BackgroundImageControl } from ${renderer('panels/BackgroundImageControl')};`,
  `import { useStore } from ${renderer('store')};`,
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [], missingAssets: [] } }));",
  'window.__saved = [];',
  'function Host() {',
  '  const [value, setValue] = useState(window.__start);',
  "  return h('div', { className: 'style-controls', style: { width: 300, padding: 12 } }, h('div', { className: 'style-row' }, h('div', { className: 'style-control' }, h(BackgroundImageControl, { label: 'Background image', value, tokens: window.__tokens, underText: '', scope: 'base', size: 'desktop', previewed: false, onSet: (v) => { window.__saved.push(v); return new Promise((done) => setTimeout(() => { setValue(v ?? undefined); done({ ok: true, revision: 1 }); }, window.__delay ?? 0)); } }))));",
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Host)));"
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.builder = any('');
`;

async function bundle(): Promise<{ script: string; styles: string }> {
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
        name: 'overlay-panel',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the background image control did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

describe.skipIf(!browserInstalled)('the background image overlay in the panel (#2330)', { timeout: 120_000 }, () => {
  let browser: Browser;
  let bundled: { script: string; styles: string };
  const project = JSON.stringify(studio()).replace(/</g, '\\u003c');
  const tokens = JSON.stringify(effectiveTokens(studio())).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [bundled, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  async function open(start: BackgroundImageValue): Promise<{ page: Page; errors: string[] }> {
    const page = await (await browser.newContext({ viewport: { width: 400, height: 700 }, deviceScaleFactor: 2 })).newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: bundled.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: bundled.styles });
      if (path.endsWith('.png')) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><style>${LAYERS}</style><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project}; window.__tokens = ${tokens}; window.__start = ${JSON.stringify(start)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.getByLabel('Overlay', { exact: true }).waitFor();
    return { page, errors };
  }

  const overlay = (page: Page) => page.getByLabel('Overlay', { exact: true });
  const saved = (page: Page) => page.evaluate<BackgroundImageValue[]>('window.__saved');
  const last = async (page: Page) => (await saved(page)).at(-1);

  /** Where the overlay's swatch ends and where the picker's text starts, in CSS pixels; null for no swatch. */
  const clearance = (page: Page) =>
    page.evaluate<number | null>(`(() => {
      const select = [...document.querySelectorAll('.style-media-options select')].at(-1);
      const swatch = select.parentElement.querySelector('.style-overlay-swatch');
      if (!swatch) return null;
      const cs = getComputedStyle(select);
      return select.getBoundingClientRect().left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft) - swatch.getBoundingClientRect().right;
    })()`);

  it('keeps the swatch clear of the picker’s text, for a preset and a custom overlay, and shows none without one', async () => {
    for (const scrim of ['rgba(0, 0, 0, 0.45)', 'linear-gradient(105deg, rgba(16, 15, 19, 0.92) 0%, rgba(16, 15, 19, 0.52) 100%)']) {
      const { page, errors } = await open({ assetId: 'a_hero', scrim });
      expect(
        await page.evaluate<string>("[...document.querySelectorAll('.style-media-options select')].at(-1).selectedOptions[0].text"),
        scrim
      ).toBe(scrim.startsWith('rgba') ? 'Darken' : 'Custom');
      expect(await clearance(page), scrim).toBeGreaterThanOrEqual(4);
      expect(errors).toEqual([]);
      await page.context().close();
    }
    const { page } = await open({ assetId: 'a_hero' });
    expect(await clearance(page)).toBeNull();
    await page.context().close();
  });

  it('offers the fade that follows the page background, painted with the site’s colour in the panel', async () => {
    const { page, errors } = await open({ assetId: 'a_hero' });
    await overlay(page).selectOption({ label: 'Fade to the page background' });
    expect(await last(page)).toEqual({ assetId: 'a_hero', scrim: 'color-mix(in srgb, var(--so-color-background) 75%, transparent)' });
    // The editor has no site variables: the swatch and the thumbnail paint the site's background colour written out.
    const fade = 'linear-gradient(color(srgb 0.2 0.4 0.6 / 0.75), color(srgb 0.2 0.4 0.6 / 0.75))';
    expect(await page.evaluate<string>("getComputedStyle(document.querySelector('.style-overlay-swatch')).backgroundImage")).toBe(
      `${fade}, linear-gradient(rgb(128, 128, 128), rgb(128, 128, 128))`
    );
    expect(
      await page.evaluate<string>("getComputedStyle(document.querySelector('.style-media .insp-image-thumb'), '::after').backgroundImage")
    ).toBe(fade);
    expect(await clearance(page)).toBeGreaterThanOrEqual(4);
    expect(errors).toEqual([]);
    await page.context().close();
  });

  it('gives a custom overlay a colour swatch whose picker saves what the overlay takes', async () => {
    const { page, errors } = await open({ assetId: 'a_hero', position: '30% 20%', scrim: 'linear-gradient(#000, #fff)' });
    const text = page.getByRole('textbox', { name: 'Background image: overlay color or gradient' });
    expect(await text.inputValue()).toBe('linear-gradient(#000, #fff)');
    const swatch = page.getByRole('button', { name: /^Background image overlay, / });
    await swatch.click();
    const picker = page.getByRole('dialog');
    await picker.waitFor();
    // A gradient opens the picker in Gradient mode (#4520): its colours are copied from Color mode.
    await picker.getByRole('radio', { name: 'Color', exact: true }).click();
    // A site colour copied into the overlay: the very one clicked.
    const background = picker
      .getByRole('toolbar', { name: 'Copy a site color' })
      .getByRole('button')
      .filter({ hasText: /background/i })
      .first();
    // Named by its words and its value, hidden text for a screen reader and the app's tooltip, never a native title.
    expect(await background.getAttribute('title')).toBeNull();
    const copied = (await background.textContent())!.replace(/^[^,]*, /, '');
    expect(copied).toBe('#336699');
    await background.click();
    await expect.poll(async () => (await last(page))?.scrim).toBe('#336699');
    expect(await last(page)).toMatchObject({ assetId: 'a_hero', position: '30% 20%' });
    // The picker's own field takes what the overlay takes, and refuses the rest.
    const field = picker.getByRole('textbox', { name: 'Background image overlay value' });
    await field.fill('oklch(0.2 0.02 260 / 0.6)');
    await field.press('Enter');
    await expect.poll(async () => (await last(page))?.scrim).toBe('oklch(0.2 0.02 260 / 0.6)');
    const count = (await saved(page)).length;
    await field.fill('var(--so-space-lg)');
    await field.press('Enter');
    await picker.getByRole('alert').filter({ hasText: 'An overlay is a color' }).waitFor();
    expect((await saved(page)).length).toBe(count);
    await field.press('Escape');
    await page.keyboard.press('Escape');
    // Typed in the panel: a translucent mix of a site colour, the issue's own example.
    await text.fill('color-mix(in srgb, var(--so-color-background) 80%, transparent)');
    await text.press('Enter');
    await expect.poll(async () => (await last(page))?.scrim).toBe('color-mix(in srgb, var(--so-color-background) 80%, transparent)');
    // The picker's field shows it as written, so an edit there keeps following the site colour.
    await swatch.click();
    await picker.waitFor();
    expect(await field.inputValue()).toBe('color-mix(in srgb, var(--so-color-background) 80%, transparent)');
    await field.fill('color-mix(in srgb, var(--so-color-background) 60%, transparent)');
    await field.press('Enter');
    await expect.poll(async () => (await last(page))?.scrim).toBe('color-mix(in srgb, var(--so-color-background) 60%, transparent)');
    expect(errors).toEqual([]);
    await page.context().close();
  });

  it('keeps the picker open from Custom… through a pick whose save is still on its way', async () => {
    const { page, errors } = await open({ assetId: 'a_hero', scrim: 'rgba(0, 0, 0, 0.45)' });
    await page.evaluate('window.__delay = 400');
    await overlay(page).selectOption('custom');
    await page.getByRole('button', { name: /^Background image overlay, / }).click();
    const picker = page.getByRole('dialog');
    await picker.waitFor();
    await picker
      .getByRole('toolbar', { name: 'Copy a site color' })
      .getByRole('button')
      .filter({ hasText: /background/i })
      .first()
      .click();
    // The save is on its way and the Darken preset still stands: the picker stays, so a drag would carry on.
    expect((await saved(page)).at(-1)?.scrim).toBe('#336699');
    expect(await picker.isVisible()).toBe(true);
    await expect
      .poll(() => page.evaluate<string>("[...document.querySelectorAll('.style-media-options select')].at(-1).selectedOptions[0].text"))
      .toBe('Custom');
    expect(await picker.isVisible()).toBe(true);
    // A colour a preset also has (Darken strongly) still lands as Custom while the picker is open.
    const field = picker.getByRole('textbox', { name: 'Background image overlay value' });
    await field.fill('rgba(0, 0, 0, 0.65)');
    await field.press('Enter');
    await expect.poll(async () => (await last(page))?.scrim).toBe('rgba(0, 0, 0, 0.65)');
    await page.waitForTimeout(600);
    expect(await picker.isVisible()).toBe(true);
    expect(
      await page.evaluate<string>("[...document.querySelectorAll('.style-media-options select')].at(-1).selectedOptions[0].text")
    ).toBe('Custom');
    // Choosing in the picker ends it: a preset is named again.
    await page.keyboard.press('Escape');
    await overlay(page).selectOption({ label: 'Darken' });
    await expect.poll(async () => (await last(page))?.scrim).toBe('rgba(0, 0, 0, 0.45)');
    await page.waitForTimeout(600);
    expect(await page.getByRole('textbox', { name: 'Background image: overlay color or gradient' }).count()).toBe(0);
    expect(errors).toEqual([]);
    await page.context().close();
  });
});

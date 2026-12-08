/**
 * Colour and gradient layers over a picture in the panel's Background layers control, in a real browser with the
 * app's own stylesheet (#2330, #4602): each layer's thumbnail sits clear of its kind picker's text, the presets name
 * what a layer holds (None, a preset, Custom), the fade that follows the page background is painted with the site's
 * colour, and a colour layer has a swatch whose picker saves a colour the layer takes, staying open through a save
 * still on its way. The stylesheet is bundled with a panel's rules ahead of the app's own, as a build may order them,
 * so only the layer order the app's page declares first keeps the pickers' inset.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AssetRecord, BackgroundImageLayer, BackgroundImageValue, BackgroundLayer, ElementNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { effectiveTokens } from '@engine/effective-tokens';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://overlay.test';
/** The hero's thumbnail, as the panel paints it from the preview's copy of the library. */
const HERO_THUMB = `url("${SITE}/dev/assets/hero.png")`;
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
  // The preview serves the library, so a picture's thumbnail names its file there.
  `flushSync(() => useStore.setState({ screen: 'editor', runtime: { state: 'ready', url: ${JSON.stringify(`${SITE}/dev`)} }, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [], missingAssets: [] } }));`,
  'window.__saved = [];',
  'function Host() {',
  '  const [value, setValue] = useState(window.__start);',
  "  return h('div', { className: 'style-controls', style: { width: 300, padding: 12 } }, h('div', { className: 'style-row' }, h('div', { className: 'style-control' }, h(BackgroundImageControl, { label: 'Background layers', value, tokens: window.__tokens, underText: '', clears: true, scope: 'base', size: 'desktop', previewed: false, onSet: (v) => { window.__saved.push(v); return new Promise((done) => setTimeout(() => { setValue(v ?? undefined); done({ ok: true, revision: 1 }); }, window.__delay ?? 0)); } }))));",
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

/** The picture the stacks show, at the bottom. */
const HERO: BackgroundImageLayer = { type: 'image', assetId: 'a_hero' };
/** A colour or gradient layer, as its text says. */
const paintLayer = (paint: string): BackgroundLayer =>
  /gradient\(/i.test(paint) ? { type: 'gradient', gradient: paint } : { type: 'color', color: paint };
const DARKEN = 'rgba(0, 0, 0, 0.45)';
/** A select, as read in the page (this file is checked without the DOM's types). */
type Picker = { selectedOptions: ArrayLike<{ text: string }>; options: ArrayLike<{ text: string }> };

describe.skipIf(!browserInstalled)('colour and gradient layers over a picture in the panel (#2330, #4602)', { timeout: 120_000 }, () => {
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
    await page.getByRole('group', { name: 'Background layers', exact: true }).waitFor();
    return { page, errors };
  }

  /** The top layer's preset picker ("Start from", named for its layer), and what it names. */
  const preset = (page: Page) => page.getByLabel(/: start from$/).first();
  const presetText = (page: Page) => preset(page).evaluate((el) => (el as unknown as Picker).selectedOptions[0].text);
  const swatch = (page: Page) => page.getByRole('button', { name: /^Background layers: Color, / });
  const saved = (page: Page) => page.evaluate<BackgroundImageValue[]>('window.__saved');
  const last = async (page: Page) => (await saved(page)).at(-1);
  /** The colour or gradient the last save put on top. */
  const topPaint = async (page: Page) => {
    const top = (await last(page))?.layers[0];
    return top?.type === 'color' ? top.color : top?.type === 'gradient' ? top.gradient : undefined;
  };
  /** The computed background image of the `n`th layer's thumbnail, top first. */
  const thumb = (page: Page, n: number) =>
    page.evaluate<string>(
      `getComputedStyle(document.querySelectorAll('.style-layer')[${n}].querySelector('.style-layer-thumb')).backgroundImage`
    );

  /** Where a layer's thumbnail ends and where its kind picker's text starts, in CSS pixels. */
  const clearance = (page: Page, n: number) =>
    page.evaluate<number>(`(() => {
      const layer = document.querySelectorAll('.style-layer')[${n}];
      const select = layer.querySelector('select[data-type]');
      const cs = getComputedStyle(select);
      return select.getBoundingClientRect().left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft) - layer.querySelector('.style-layer-thumb').getBoundingClientRect().right;
    })()`);

  it('keeps each thumbnail clear of its kind picker’s text, names a preset or Custom, and shows no overlay fields without one', async () => {
    for (const paint of [DARKEN, 'linear-gradient(105deg, rgba(16, 15, 19, 0.92) 0%, rgba(16, 15, 19, 0.52) 100%)']) {
      const { page, errors } = await open({ layers: [paintLayer(paint), HERO] });
      expect(await presetText(page), paint).toBe(paint === DARKEN ? 'Darken' : 'Custom');
      // The overlay's thumbnail paints it over a mid tone; only a colour layer has a swatch to pick with.
      expect(await thumb(page, 0), paint).toContain('linear-gradient(');
      expect(await swatch(page).count(), paint).toBe(paint === DARKEN ? 1 : 0);
      expect(await clearance(page, 0), paint).toBeGreaterThanOrEqual(4);
      expect(await clearance(page, 1), paint).toBeGreaterThanOrEqual(4);
      expect(errors).toEqual([]);
      await page.context().close();
    }
    const { page } = await open({ layers: [HERO] });
    expect(await page.getByLabel(/: start from$/).count()).toBe(0);
    expect(await swatch(page).count()).toBe(0);
    // The picture alone, from where the preview serves it: nothing painted over it.
    expect(await thumb(page, 0)).toBe(HERO_THUMB);
    expect(await clearance(page, 0)).toBeGreaterThanOrEqual(4);
    await page.context().close();
  });

  it('offers the fade that follows the page background, painted with the site’s colour in the panel', async () => {
    const { page, errors } = await open({ layers: [HERO] });
    // A new colour layer goes on top of the picture.
    await page.getByRole('combobox', { name: 'Add to background layers' }).selectOption('color');
    await expect.poll(() => last(page)).toEqual({ layers: [{ type: 'color', color: DARKEN }, HERO] });
    // A colour layer's presets are colours; a gradient's are gradients.
    const labels = await preset(page).evaluate((el) => Array.from((el as unknown as Picker).options).map((o) => o.text));
    expect(labels).toContain('Fade to the page background');
    expect(labels).not.toContain('Darken toward the bottom');
    await preset(page).selectOption({ label: 'Fade to the page background' });
    expect(await last(page)).toEqual({
      layers: [{ type: 'color', color: 'color-mix(in srgb, var(--so-color-background) 75%, transparent)' }, HERO]
    });
    // The editor has no site variables: the layer's thumbnail, and the picture's under it, paint the site's background
    // colour written out, as does the swatch.
    const fade = 'linear-gradient(color(srgb 0.2 0.4 0.6 / 0.75), color(srgb 0.2 0.4 0.6 / 0.75))';
    await expect.poll(() => thumb(page, 0)).toBe(`${fade}, linear-gradient(rgb(128, 128, 128), rgb(128, 128, 128))`);
    expect(await thumb(page, 1)).toBe(`${fade}, ${HERO_THUMB}`);
    expect(await swatch(page).getAttribute('aria-label')).toMatch(
      /^Background layers: Color, color-mix\(in srgb, #336699 75%, transparent\)/
    );
    expect(await clearance(page, 0)).toBeGreaterThanOrEqual(4);
    expect(errors).toEqual([]);
    await page.context().close();
  });

  it('gives a colour layer a swatch whose picker saves what the layer takes, and refuses the rest', async () => {
    const picture: BackgroundImageLayer = { ...HERO, position: '30% 20%' };
    const { page, errors } = await open({ layers: [paintLayer('linear-gradient(#000, #fff)'), picture] });
    // A gradient layer's swatch opens the Gradient editor, and is named for it, not as a Color swatch.
    const gradient = page.getByRole('textbox', { name: 'Background layers: Gradient: gradient' });
    expect(await gradient.inputValue()).toBe('linear-gradient(#000, #fff)');
    expect(await swatch(page).count()).toBe(0);
    // Made a colour, it starts as Darken, and the picture under it stays as it was.
    await page.getByRole('combobox', { name: 'Background layers: Gradient: kind' }).selectOption('color');
    await expect.poll(() => last(page)).toEqual({ layers: [{ type: 'color', color: DARKEN }, picture] });
    const text = page.getByRole('textbox', { name: 'Background layers: Color: color' });
    expect(await text.inputValue()).toBe(DARKEN);
    await swatch(page).click();
    const picker = page.getByRole('dialog');
    await picker.waitFor();
    // A site colour copied into the layer: the very one clicked.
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
    await expect.poll(() => topPaint(page)).toBe('#336699');
    expect((await last(page))?.layers).toEqual([{ type: 'color', color: '#336699' }, picture]);
    // The picker's own field takes what the layer takes, and refuses the rest.
    const field = picker.getByRole('textbox', { name: 'Background layers: Color value' });
    await field.fill('oklch(0.2 0.02 260 / 0.6)');
    await field.press('Enter');
    await expect.poll(() => topPaint(page)).toBe('oklch(0.2 0.02 260 / 0.6)');
    const count = (await saved(page)).length;
    await field.fill('var(--so-space-lg)');
    await field.press('Enter');
    await picker.getByRole('alert').filter({ hasText: 'A color layer is one color' }).waitFor();
    expect((await saved(page)).length).toBe(count);
    await field.press('Escape');
    await page.keyboard.press('Escape');
    // Typed in the panel: a translucent mix of a site colour, the issue's own example.
    await text.fill('color-mix(in srgb, var(--so-color-background) 80%, transparent)');
    await text.press('Enter');
    await expect.poll(() => topPaint(page)).toBe('color-mix(in srgb, var(--so-color-background) 80%, transparent)');
    // The picker's field shows it as written, so an edit there keeps following the site colour.
    await swatch(page).click();
    await picker.waitFor();
    expect(await field.inputValue()).toBe('color-mix(in srgb, var(--so-color-background) 80%, transparent)');
    await field.fill('color-mix(in srgb, var(--so-color-background) 60%, transparent)');
    await field.press('Enter');
    await expect.poll(() => topPaint(page)).toBe('color-mix(in srgb, var(--so-color-background) 60%, transparent)');
    await field.press('Escape');
    await page.keyboard.press('Escape');
    // A colour layer refuses a gradient typed in the panel: the text stays with the reason, and nothing is saved.
    const before = (await saved(page)).length;
    await text.fill('linear-gradient(#000, #fff)');
    await text.press('Enter');
    await page.getByRole('alert').filter({ hasText: 'A color layer is one color' }).waitFor();
    expect(await page.getByRole('alert').textContent()).toContain('Not saved.');
    expect((await saved(page)).length).toBe(before);
    expect(errors).toEqual([]);
    await page.context().close();
  });

  it('keeps the picker open through a pick whose save is still on its way, the preset following what lands', async () => {
    const { page, errors } = await open({ layers: [paintLayer(DARKEN), HERO] });
    await page.evaluate('window.__delay = 400');
    expect(await presetText(page)).toBe('Darken');
    await swatch(page).click();
    const picker = page.getByRole('dialog');
    await picker.waitFor();
    await picker
      .getByRole('toolbar', { name: 'Copy a site color' })
      .getByRole('button')
      .filter({ hasText: /background/i })
      .first()
      .click();
    // The save is on its way and the Darken preset still stands: the picker stays, so a drag would carry on.
    expect(await topPaint(page)).toBe('#336699');
    expect(await picker.isVisible()).toBe(true);
    await expect.poll(() => presetText(page)).toBe('Custom');
    expect(await picker.isVisible()).toBe(true);
    // A colour a preset also has (Darken strongly) lands as that preset, the picker still open.
    const field = picker.getByRole('textbox', { name: 'Background layers: Color value' });
    await field.fill('rgba(0, 0, 0, 0.65)');
    await field.press('Enter');
    await expect.poll(() => topPaint(page)).toBe('rgba(0, 0, 0, 0.65)');
    await page.waitForTimeout(600);
    expect(await picker.isVisible()).toBe(true);
    expect(await presetText(page)).toBe('Darken strongly');
    // Choosing a preset in the panel sets the layer to it, its field and swatch following.
    await page.keyboard.press('Escape');
    await preset(page).selectOption({ label: 'Darken' });
    await expect.poll(() => topPaint(page)).toBe(DARKEN);
    await page.waitForTimeout(600);
    expect(await page.getByRole('textbox', { name: 'Background layers: Color: color' }).inputValue()).toBe(DARKEN);
    expect(await swatch(page).getAttribute('aria-label')).toMatch(/^Background layers: Color, rgba\(0, 0, 0, 0\.45\)/);
    expect(errors).toEqual([]);
    await page.context().close();
  });
});

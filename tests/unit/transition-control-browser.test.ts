/**
 * The transition list in the Style panel (#4601), in a real browser with the editor's stylesheets: layers are added,
 * reordered by dragging a grip or pressing Up and Down on it, hidden and removed; a property is found by searching
 * the picker; a time keeps the unit it was typed in, and the slider moves it in that unit; a preset shows as its one
 * layer and its first change saves a list.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://transitions.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  `import ${renderer('panels/StyleControls.css')};`,
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { TransitionControl } from ${renderer('panels/TransitionControl')};`,
  'window.sets = [];',
  'window.revs = [];',
  'function Fixture() {',
  '  const [value, setValue] = useState(undefined);',
  '  const [timing, setTiming] = useState({});',
  '  window.setValue = setValue;',
  '  window.setTiming = setTiming;',
  '  return h("div", { style: { width: "260px", padding: "40px" } },',
  '    h(TransitionControl, { label: "Animate changes", value, under: undefined, underText: "", clears: true, presetTiming: timing,',
  '      onSet: (v, rev) => { window.sets.push(v); window.revs.push(rev); setValue(v === null ? undefined : v); } }));',
  '}',
  'createRoot(document.getElementById("root")).render(h(Fixture));'
].join('\n');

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
        name: 'transition-control',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the control did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

let browser: Browser;
let page: Page;
const errors: string[] = [];

type Layer = { property: string; duration: string; delay?: string; easing?: string; hidden?: boolean };
const sets = () => page.evaluate(() => (globalThis as never as { sets: unknown[] }).sets);
const last = async () => (await sets()).at(-1) as { transitions: Layer[] } | null | undefined;
const setValue = (v: unknown) =>
  page.evaluate((x) => {
    const w = globalThis as never as { sets: unknown[]; setValue: (v: unknown) => void };
    w.sets = [];
    w.setValue(x);
  }, v);
const names = () => page.locator('.style-transition-name').allTextContents();
const layer = (i: number) => page.locator('.style-transition-layer').nth(i);

describe.skipIf(!browserInstalled)('the transition list', () => {
  beforeAll(async () => {
    const [{ script, styles }] = await Promise.all([bundle(), chromium.launch().then((b) => (browser = b))]);
    page = await browser.newPage({ viewport: { width: 800, height: 900 } });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html><head><style>${styles}</style></head><body><div id="root"></div></body></html>`
      })
    );
    await page.goto(SITE);
    await page.addScriptTag({ content: script });
    await page.locator('[data-transition-add]').waitFor();
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  });
  beforeEach(async () => {
    await page.keyboard.press('Escape');
    await page.evaluate(() => (globalThis as never as { setTiming: (v: unknown) => void }).setTiming({}));
    await setValue({
      transitions: [
        { property: 'opacity', duration: '200ms' },
        { property: 'box-shadow', duration: '1.2s', delay: '100ms', easing: 'smooth' }
      ]
    });
    await expect.poll(names).toEqual(['Opacity', 'Shadow']);
  });
  afterEach(() => {
    expect(errors).toEqual([]);
  });

  it('keeps a typed time in its own unit, and the slider moves a time in seconds in seconds', async () => {
    const time = layer(0).getByRole('textbox', { name: 'Opacity duration, as a time' });
    await time.fill('1.5s');
    await time.press('Enter');
    await expect.poll(last).toEqual({
      transitions: [
        { property: 'opacity', duration: '1.5s' },
        { property: 'box-shadow', duration: '1.2s', delay: '100ms', easing: 'smooth' }
      ]
    });
    const slider = layer(1).getByRole('slider', { name: 'Shadow duration' });
    await slider.focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await last())?.transitions[1].duration).toBe('1.25s');
  });

  it('reorders by Up and Down on a grip, and by dragging it', async () => {
    await layer(0)
      .getByRole('button', { name: /^Reorder Opacity/ })
      .focus();
    await page.keyboard.press('ArrowDown');
    await expect.poll(names).toEqual(['Shadow', 'Opacity']);
    expect((await last())?.transitions.map((l) => l.property)).toEqual(['box-shadow', 'opacity']);
    // Focus stays on the grip it moved, so it can be moved again.
    await expect.poll(() => page.locator(':focus').getAttribute('aria-label')).toBe('Reorder Opacity, 2 of 2');
    await expect.poll(() => page.locator('.style-transition [aria-live]').textContent()).toBe('Opacity moved to 2 of 2.');
    await page.keyboard.press('ArrowUp');
    await expect.poll(names).toEqual(['Opacity', 'Shadow']);
    await page.keyboard.press('ArrowDown');
    await expect.poll(names).toEqual(['Shadow', 'Opacity']);
    await layer(1)
      .getByRole('button', { name: /^Reorder Opacity/ })
      .dragTo(layer(0), { targetPosition: { x: 20, y: 4 } });
    await expect.poll(names).toEqual(['Opacity', 'Shadow']);
    expect((await last())?.transitions.map((l) => l.property)).toEqual(['opacity', 'box-shadow']);
  });

  it('hides a layer without losing it, and removes one', async () => {
    await page.getByRole('button', { name: 'Hide Opacity' }).click();
    await expect.poll(async () => (await last())?.transitions[0]).toEqual({ property: 'opacity', duration: '200ms', hidden: true });
    await expect.poll(() => page.getByRole('button', { name: 'Hide Opacity' }).getAttribute('aria-pressed')).toBe('true');
    await page.getByRole('button', { name: 'Hide Opacity' }).click();
    await expect.poll(async () => (await last())?.transitions[0]).toEqual({ property: 'opacity', duration: '200ms' });
    await page.getByRole('button', { name: 'Remove Shadow' }).click();
    await expect.poll(names).toEqual(['Opacity']);
  });

  it('finds a property by searching the picker, under its group', async () => {
    await layer(0).locator('[data-property] button').first().click();
    const search = page.getByRole('combobox', { name: 'Search properties for Opacity' });
    await expect.poll(() => search.isVisible()).toBe(true);
    await page.keyboard.type('clip');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await last())?.transitions[0].property).toBe('clip-path');
    await expect.poll(names).toEqual(['Clip shape', 'Shadow']);
  });

  it('adds a layer for everything first, then one not yet listed', async () => {
    await setValue(undefined);
    await page.locator('[data-transition-add]').click();
    await expect.poll(last).toEqual({ transitions: [{ property: 'all', duration: '200ms' }] });
    await page.locator('[data-transition-add]').click();
    await expect.poll(async () => (await last())?.transitions.map((l) => l.property)).toEqual(['all', 'color']);
  });

  it('shows a preset as its one layer, timed as Duration and Easing time it, and saves a list at its first change', async () => {
    await page.evaluate(() =>
      (globalThis as never as { setTiming: (v: unknown) => void }).setTiming({ durationMs: 600, easing: 'linear' })
    );
    await setValue('colors');
    await expect.poll(names).toEqual(['Colors']);
    await expect.poll(() => layer(0).getByRole('textbox', { name: 'Colors duration, as a time' }).inputValue()).toBe('600ms');
    await expect.poll(() => layer(0).getByTestId('style-easing-toggle').getAttribute('aria-label')).toBe('Colors easing: Linear');
    expect(await sets()).toEqual([]);
    const delay = layer(0).getByRole('textbox', { name: 'Colors delay' });
    // A zero delay is no change to what is stored, so the preset stays a preset.
    await delay.fill('0ms');
    await delay.press('Enter');
    expect(await sets()).toEqual([]);
    await delay.fill('100');
    await delay.press('Enter');
    await expect.poll(last).toEqual({ transitions: [{ property: 'colors', duration: '600ms', delay: '100ms', easing: 'linear' }] });
  });

  it("edits a layer's easing in the Easing style's own editor: a curve of its own, a preset, and back to the default", async () => {
    const toggle = layer(1).getByTestId('style-easing-toggle');
    expect(await toggle.getAttribute('aria-label')).toBe('Shadow easing: Smooth');
    await toggle.click();
    const field = page.getByLabel('Shadow easing CSS value', { exact: true });
    await field.fill('cubic-bezier(0.3, 1.5, 0.7, 1)');
    await field.press('Enter');
    await expect.poll(async () => (await last())?.transitions[1].easing).toBe('cubic-bezier(0.3, 1.5, 0.7, 1)');
    await expect.poll(() => toggle.getAttribute('aria-label')).toBe('Shadow easing: cubic-bezier(0.3, 1.5, 0.7, 1)');
    await page.getByRole('group', { name: 'Shadow easing presets' }).getByRole('button', { name: 'Linear' }).click();
    await expect.poll(async () => (await last())?.transitions[1].easing).toBe('linear');
    await page.getByRole('group', { name: 'Shadow easing presets' }).getByRole('button', { name: 'Default' }).click();
    await expect.poll(async () => (await last())?.transitions[1]).toEqual({ property: 'box-shadow', duration: '1.2s', delay: '100ms' });
    await expect.poll(() => toggle.getAttribute('aria-label')).toBe('Shadow easing: Ease');
  });

  it("tunes a layer's spring, saved against the revision its change started from (#5374)", async () => {
    const toggle = layer(1).getByTestId('style-easing-toggle');
    await toggle.click();
    await page.getByRole('group', { name: 'Shadow easing presets' }).getByRole('button', { name: 'Bouncy spring' }).click();
    await expect.poll(async () => (await last())?.transitions[1].easing).toBe('spring-bouncy');
    await page.getByRole('slider', { name: 'Shadow easing spring damping' }).press('ArrowRight');
    await expect.poll(async () => (await last())?.transitions[1].easing).toBe('spring(0.31, 17)');
    // The project's revision where the change started, passed on with the whole list, so a change landing first refuses it.
    expect((await page.evaluate(() => (globalThis as never as { revs: unknown[] }).revs)).at(-1)).toBe(0);
  });
});

/**
 * A style's list in a real browser (#4594): its presets and site styles are a customizable select, so the option the
 * pointer is on, or the keys move to, is told to the canvas before it is chosen (StyleControls' onPoint), and taken off
 * as the pointer leaves it, as the list closes and on Escape. A choice is saved first, and only then is the option
 * pointed at taken off, so the canvas shows the save's own pick before the pointed one goes. Nothing pointed at is saved.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
// The control reaches the page through the bundle alone: imported here too, so a change to it runs this file.
import '../../src/renderer/src/panels/StyleControls.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://style-option-point.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { StyleControls } from ${renderer('panels/StyleControls')};`,
  `import { useStore } from ${renderer('store')};`,
  "import { registerPacks } from '@catalogue/index';",
  'registerPacks([window.__theme]);',
  'const state = window.__project;',
  "useStore.setState({ snapshot: { workspaceKey: 'opening-1', revision: 1, state } });",
  // Saves and options pointed at, in the order the control tells them.
  'window.log = [];',
  'function Host() {',
  '  const [styles, setStyles] = useState({});',
  '  const onSet = (prop, value) => {',
  "    window.log.push(['set', prop, value]);",
  '    setStyles((s) => { const base = { ...(s.base ?? {}) }; if (value === null) delete base[prop]; else base[prop] = value; return { base }; });',
  '  };',
  "  const onPoint = (prop, value) => window.log.push(['point', prop, value]);",
  "  return h('div', { className: 'panel-body', style: { width: '320px' } }, h(StyleControls, { styles, inherited: undefined, allowed: ['fontWeight', 'maxWidth', 'color'], tokens: window.__theme.tokens, onSet, onPoint }));",
  '}',
  "createRoot(document.getElementById('root')).render(h(Host));"
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => Promise.resolve(undefined)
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
        name: 'style-option-point',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('StyleControls did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

describe.skipIf(!browserInstalled)('A style’s options pointed at before one is chosen (#4594)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Options', false);
  const project = JSON.stringify(state).replace(/</g, '\\u003c');
  const theme = JSON.stringify(findTheme(state.site.themeId)).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    page = await (await browser.newContext({ viewport: { width: 480, height: 900 } })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__theme = ${theme}; window.__project = ${project};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.getByLabel('Weight', { exact: true }).waitFor();
  });
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  type Entry = [string, string, unknown];
  const log = () => page.evaluate<Entry[]>('window.log');
  const points = async () => (await log()).filter((e) => e[0] === 'point');
  const sets = async () => (await log()).filter((e) => e[0] === 'set');
  const weight = () => page.getByLabel('Weight', { exact: true });
  const option = (label: string) => weight().locator('option', { hasText: new RegExp(`^${label}$`) });
  const isOpen = () => page.evaluate<boolean>(`document.querySelector('select[aria-label="Weight"]').matches(':open')`);

  it('opens its options on the page, each one the pointer is on told before it is chosen, and none saved', async () => {
    await weight().click();
    await expect.poll(isOpen).toBe(true);
    // The open list is drawn in the app's own list style.
    expect(await option('Bold').isVisible()).toBe(true);
    await option('Bold').hover();
    await expect.poll(points).toContainEqual(['point', 'fontWeight', '700']);
    await option('Light').hover();
    await expect.poll(async () => (await points()).at(-1)).toEqual(['point', 'fontWeight', '300']);
    // Off every option: nothing pointed at.
    await page.mouse.move(470, 890);
    await expect.poll(async () => (await points()).at(-1)).toEqual(['point', 'fontWeight', null]);
    await page.keyboard.press('Escape');
    await expect.poll(isOpen).toBe(false);
    expect(await sets()).toEqual([]);
  });

  it('tells the option the keys move to, and takes it off on Escape, saving nothing', async () => {
    await weight().focus();
    await page.keyboard.press('ArrowDown');
    await expect.poll(isOpen).toBe(true);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await points()).at(-1)?.[2]).toBe('200');
    await page.keyboard.press('Escape');
    await expect.poll(isOpen).toBe(false);
    await expect.poll(async () => (await points()).at(-1)).toEqual(['point', 'fontWeight', null]);
    expect(await sets()).toEqual([]);
    expect(await weight().inputValue()).toBe('');
  });

  it('saves a choice before it takes the option pointed at off, once', async () => {
    await weight().click();
    await option('Bold').hover();
    await expect.poll(points).toContainEqual(['point', 'fontWeight', '700']);
    await option('Bold').click();
    await expect.poll(sets).toEqual([['set', 'fontWeight', '700']]);
    const after = (await log()).slice((await log()).findIndex((e) => e[0] === 'set'));
    expect(after).toEqual([
      ['set', 'fontWeight', '700'],
      ['point', 'fontWeight', null]
    ]);
    expect(await isOpen()).toBe(false);
  });

  it('tells a site style as the link it saves, and nothing for a property or a custom value', async () => {
    const max = page.getByLabel('Max width', { exact: true });
    await max.click();
    const site = max.locator('optgroup[label="Site styles"] option').first();
    const token = (await site.getAttribute('value'))!.slice('token:'.length);
    await site.hover();
    await expect.poll(async () => (await points()).at(-1)).toEqual(['point', 'maxWidth', { token }]);
    await max.locator('option[value="custom"]').hover();
    await expect.poll(async () => (await points()).at(-1)).toEqual(['point', 'maxWidth', null]);
    await page.keyboard.press('Escape');
    expect(await sets()).toEqual([]);
  });

  it('tells a site color pointed at in the picker’s copy list, and takes it off as the color is copied', async () => {
    // The swatch is the custom value's.
    await page.getByLabel('Text color', { exact: true }).selectOption('custom');
    await page.getByRole('button', { name: /^Text color, / }).click();
    const first = page.locator('.color-pop-preset').first();
    const second = page.locator('.color-pop-preset').nth(1);
    await first.hover();
    await expect.poll(async () => (await points()).at(-1)?.slice(0, 2)).toEqual(['point', 'color']);
    const told = (await points()).at(-1)![2];
    expect(typeof told).toBe('string');
    await second.hover();
    await expect.poll(async () => (await points()).at(-1)?.[2]).toEqual(expect.any(String));
    expect((await points()).at(-1)?.[2]).not.toBe(told);
    // Off the list: nothing pointed at.
    await page.mouse.move(470, 890);
    await expect.poll(async () => (await points()).at(-1)).toEqual(['point', 'color', null]);
    expect(await sets()).toEqual([]);
    await first.hover();
    await expect.poll(async () => (await points()).at(-1)?.[2]).toBe(told);
    await first.click();
    await expect.poll(sets).toHaveLength(1);
    // What was pointed at is what the copy saves.
    expect((await sets())[0]).toEqual(['set', 'color', told]);
    // The copy is saved, and the color pointed at comes off after it.
    const entries = await log();
    expect(entries.slice(entries.findIndex((e) => e[0] === 'set')).filter((e) => e[0] === 'point')).toEqual([['point', 'color', null]]);
  });

  it('still saves through selectOption, as tests and assistive tools choose', async () => {
    await weight().selectOption({ label: 'Semibold' });
    await expect.poll(sets).toEqual([['set', 'fontWeight', '600']]);
  });
});

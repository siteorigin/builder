/**
 * A custom border or shadow in a real browser (#4178): fields for its parts, over the field that takes it as CSS. The
 * editor's bridge is faked.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import { tokenVar } from '@shared/styles';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://style-parts.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { StyleControls } from ${renderer('panels/StyleControls')};`,
  `import { useStore } from ${renderer('store')};`,
  "import { registerPacks } from '@catalogue/index';",
  'registerPacks([window.__theme]);',
  "useStore.setState({ snapshot: { workspaceKey: 'opening-1', revision: 1, state: window.__project } });",
  'window.sets = [];',
  'window.useStore = useStore;',
  // With window.holding, a save lands only when the test answers it, as one on its way to the project does.
  'window.held = [];',
  // What the canvas is told to show before a save (StyleControls\' onPreview).
  'window.previews = [];',
  'const onPreview = (prop, value) => window.previews.push([prop, value]);',
  'function Host() {',
  '  const [styles, setStyles] = useState(window.__scoped ?? { base: window.__start ?? {} });',
  '  const apply = (prop, value) =>',
  '    setStyles((s) => { const base = { ...(s.base ?? {}) }; if (value === null) delete base[prop]; else base[prop] = value; return { base }; });',
  '  const onSet = (prop, value) => {',
  '    window.sets.push([prop, value]);',
  '    if (!window.holding) return apply(prop, value);',
  '    return new Promise((done) => window.held.push((ok) => { if (ok) apply(prop, value); done(ok ? {} : null); }));',
  '  };',
  "  const allowed = ['border', 'borderBlockStart', 'borderBlockEnd', 'borderInlineStart', 'borderInlineEnd', 'shadow'];",
  '  return h(StyleControls, { styles, inherited: undefined, allowed, tokens: window.__theme.tokens, onSet, onPreview });',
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
        name: 'style-parts',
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

describe.skipIf(!browserInstalled)('Custom border and shadow fields (#4178)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Parts', false);
  const project = JSON.stringify(state).replace(/</g, '\\u003c');
  const tokens = findTheme(state.site.themeId)!.tokens;
  const theme = JSON.stringify(findTheme(state.site.themeId)).replace(/</g, '\\u003c');
  const color = tokens.find((t) => t.group === 'color')!;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
  });
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  const open = async (start: Record<string, unknown> = {}, scoped: unknown = null) => {
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__theme = ${theme}; window.__project = ${project}; window.__start = ${JSON.stringify(start)}; window.__scoped = ${JSON.stringify(scoped)};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  };
  const choose = (label: string) => page.getByLabel(label, { exact: true }).selectOption({ label: 'Custom value…' });
  const field = (label: string) => page.getByLabel(label, { exact: true });
  /** Lists Border's sides that follow it, where the line under Border tucks them away (#6836). */
  const listSides = async () => {
    const summary = page.locator('button[data-pair="border"][aria-expanded="false"]');
    if (await summary.count()) await summary.click();
  };
  const sets = () => page.evaluate<[string, unknown][]>('window.sets');
  const commit = async (label: string, text: string) => {
    await field(label).fill(text);
    await field(label).press('Enter');
  };

  it('writes nothing on opening, then one whole border per change', async () => {
    await open();
    await choose('Border');
    expect(await field('Border width').inputValue()).toBe('1px');
    expect(await page.locator(':focus').getAttribute('aria-label')).toBe('Border width');
    await field('Border width').blur();
    expect(await sets()).toEqual([]);
    await commit('Border width', '2');
    await field('Border line style').selectOption('dashed');
    await field('Border color').selectOption({ label: color.label });
    expect((await sets()).at(-1)).toEqual(['border', `2px dashed var(${tokenVar(color.id)})`]);
    expect(await sets()).toHaveLength(3);
    // The CSS shows the colour as a chip of its name, never its raw variable (#4530).
    const css = field('Border CSS value');
    expect(await css.textContent()).toBe(`2px dashed ${color.label}`);
    expect(await css.locator('.token-chip').getAttribute('data-token')).toBe(color.id);
  });

  it('gives every side the same fields', async () => {
    await open({
      borderBlockStart: '1px solid red',
      borderBlockEnd: '2px solid red',
      borderInlineStart: '3px solid red',
      borderInlineEnd: '4px solid red'
    });
    const widths = page.locator('input[aria-label$=" width"]');
    await expect.poll(async () => Promise.all((await widths.all()).map((w) => w.inputValue()))).toEqual(['1px', '2px', '3px', '4px']);
    for (const width of await widths.all()) {
      await width.fill('9');
      await width.press('Enter');
    }
    expect(await sets()).toEqual(
      ['borderBlockStart', 'borderBlockEnd', 'borderInlineStart', 'borderInlineEnd'].map((side) => [side, '9px solid red'])
    );
  });

  it('starts a side from the whole Border in effect', async () => {
    await open({ border: '4px dashed red' });
    await listSides();
    await choose('Top border');
    const width = page.getByLabel(/top.* width$/i);
    expect(await width.inputValue()).toBe('4px');
    await width.fill('6');
    await width.press('Enter');
    expect(await sets()).toEqual([['borderBlockStart', '6px dashed red']]);
  });

  it('starts a side from the Border set for the size, over a side value for all sizes', async () => {
    await open({}, { base: { borderBlockStart: '2px dotted blue' }, phone: { border: '4px dashed red' } });
    await page.evaluate("window.useStore.setState({ styleScope: 'phone' })");
    await listSides();
    await choose('Top border');
    expect(await page.getByLabel(/top.* width$/i).inputValue()).toBe('4px');
    expect(await page.getByLabel(/top.* line style$/i).inputValue()).toBe('dashed');
  });

  it('says so before replacing a value in use that the fields cannot show', async () => {
    await open({ border: 'thin solid red' });
    await listSides();
    await choose('Top border');
    expect(await page.getByText('The fields can’t show the border in use.').count()).toBe(1);
    expect(await sets()).toEqual([]);
  });

  it('reads a shadow written as CSS and changes one part of it', async () => {
    await open({ shadow: '0 4px 12px #222222' });
    expect(await field('Shadow y offset').inputValue()).toBe('4px');
    expect(await field('Shadow blur').inputValue()).toBe('12px');
    await commit('Shadow x offset', '-3');
    await commit('Shadow y offset', '5');
    await commit('Shadow blur', '7');
    await commit('Shadow spread', '2');
    await field('Shadow parts').getByLabel('Inside the box').check();
    expect((await sets()).at(-1)).toEqual(['shadow', 'inset -3px 5px 7px 2px #222222']);
  });

  it('keeps a length it cannot take, with the reason, and saves nothing', async () => {
    await open({ shadow: '0 4px 12px #222222' });
    await commit('Shadow blur', '-2');
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('Not saved.');
    expect(await field('Shadow blur').inputValue()).toBe('-2');
    expect(await sets()).toEqual([]);
  });

  it('leaves a value the fields cannot show to the CSS field, which still takes it', async () => {
    const layered = '0 1px 2px red, 0 4px 8px blue';
    await open({ shadow: layered });
    expect(await field('Shadow CSS value').inputValue()).toBe(layered);
    expect(await page.getByLabel('Shadow blur').count()).toBe(0);
    expect(await page.getByText('The fields can’t show this value.').count()).toBe(1);
    await commit('Shadow CSS value', '1px 2px 3px red');
    expect(await sets()).toEqual([['shadow', '1px 2px 3px red']]);
    await expect.poll(() => field('Shadow blur').inputValue()).toBe('3px');
  });

  it('makes a second change to what the first sent, before it lands', async () => {
    await open({ border: '1px solid red' });
    await page.evaluate('window.holding = true');
    await commit('Border width', '5');
    await field('Border line style').selectOption('dotted');
    expect((await sets()).at(-1)).toEqual(['border', '5px dotted red']);
    expect(await field('Border width').inputValue()).toBe('5px');
  });

  it('keeps a color still waiting to save when another part changes', async () => {
    await open({ border: '1px solid #ff0000' });
    await page.evaluate('window.holding = true');
    const swatch = page.getByRole('button', { name: /^Border custom color/ });
    await swatch.click();
    const hue = page.getByRole('slider', { name: 'Hue' });
    // The first pick is sent; the second waits for it.
    await hue.press('PageUp');
    await hue.press('PageUp');
    const waiting = await swatch.getAttribute('aria-label');
    await page.keyboard.press('Escape');
    await field('Border line style').selectOption('dotted');
    const [first, second] = (await sets()).map(([, v]) => String(v));
    const color = second.split(' ').at(-1)!;
    expect(waiting).toContain(color);
    expect(first).not.toContain(color);
    await page.evaluate('window.held.splice(0).forEach((land) => land(true))');
    await page.waitForTimeout(700);
    expect((await sets()).at(-1)).toEqual(['border', `1px dotted ${color}`]);
  });

  it('shows each step of a border color on the canvas as the whole border, before its save', async () => {
    await open({ border: '1px solid #ff0000' });
    await page.evaluate('window.holding = true');
    await page.getByRole('button', { name: /^Border custom color/ }).click();
    const hue = page.getByRole('slider', { name: 'Hue' });
    // The second step waits for the first one's save, and is shown all the same.
    await hue.press('PageUp');
    await hue.press('PageUp');
    const previews = await page.evaluate<Array<[string, string]>>('window.previews');
    expect(previews).toHaveLength(2);
    expect(previews.every(([prop, value]) => prop === 'border' && /^1px solid #[0-9a-f]{6}$/.test(value))).toBe(true);
    expect(await sets()).toEqual([previews[0]]);
  });

  it('saves a color dragged back to the one still saving, so its preview is handed on', async () => {
    await open({ border: '1px solid #ff0000' });
    await page.evaluate('window.holding = true');
    await page.getByRole('button', { name: /^Border custom color/ }).click();
    const hue = page.getByRole('slider', { name: 'Hue' });
    await hue.press('PageUp');
    await hue.press('PageUp');
    await hue.press('PageDown');
    const first = (await sets())[0];
    await page.evaluate('window.held.shift()(true)');
    await expect.poll(sets).toEqual([first, first]);
  });

  it('saves a waiting color taken along by a change that adds nothing, so its preview is handed on', async () => {
    await open({ border: '1px solid #ff0000' });
    await page.evaluate('window.holding = true');
    await page.getByRole('button', { name: /^Border custom color/ }).click();
    const hue = page.getByRole('slider', { name: 'Hue' });
    await hue.press('PageUp');
    await hue.press('PageUp');
    await hue.press('PageDown');
    await page.keyboard.press('Escape');
    const first = (await sets())[0];
    await commit('Border width', '1');
    await expect.poll(sets).toEqual([first, first]);
  });

  it('builds on the saved value again once a save is refused', async () => {
    await open({ border: '1px solid red' });
    await page.evaluate('window.holding = true');
    await commit('Border width', '5');
    await page.evaluate('window.held.shift()(false)');
    await expect.poll(() => field('Border width').inputValue()).toBe('1px');
    await field('Border line style').selectOption('dotted');
    expect((await sets()).at(-1)).toEqual(['border', '1px dotted red']);
  });
});

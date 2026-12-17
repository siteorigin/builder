/**
 * A grid's named areas and a grid item's area in a real browser (#4599): the Named areas list, its Add and Remove, and
 * the area editor, whose name and cells are checked before anything is written; and Grid area's list of the parent
 * grid's areas. The editor's bridge is faked.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://grid-areas.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { StyleControls } from ${renderer('panels/StyleControls')};`,
  `import { useStore } from ${renderer('store')};`,
  "import { registerPacks } from '@catalogue/index';",
  'registerPacks([window.__theme]);',
  'const state = window.__project;',
  "useStore.setState({ snapshot: { workspaceKey: 'opening-1', revision: 1, state }, ...window.__view });",
  'window.sets = [];',
  'function Host() {',
  '  const [styles, setStyles] = useState(window.__styles);',
  '  const onSet = (prop, value) => {',
  '    window.sets.push([prop, value]);',
  '    setStyles((s) => { const base = { ...(s.base ?? {}) }; if (value === null) delete base[prop]; else base[prop] = value; return { base }; });',
  '  };',
  "  return h(StyleControls, { styles, inherited: undefined, allowed: ['layout', 'gridTemplateAreas', 'gridArea'], gridChild: true, gridAreas: ['hero', 'side'], gridParent: window.__gridParent, tokens: window.__theme.tokens, onSet });",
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
        name: 'grid-areas',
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

describe.skipIf(!browserInstalled)('Named grid areas (#4599)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Areas', false);
  const project = JSON.stringify(state).replace(/</g, '\\u003c');
  const theme = JSON.stringify(findTheme(state.site.themeId)).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  const open = async (styles: object, gridParent: object | null = null, view: object = {}) => {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__theme = ${theme}; window.__project = ${project}; window.__styles = ${JSON.stringify(styles)}; window.__gridParent = ${JSON.stringify(gridParent)}; window.__view = ${JSON.stringify(view)};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  };
  beforeEach(() => {
    errors = [];
  });
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  const sets = () => page.evaluate<[string, unknown][]>('window.sets');
  const areas = () => page.getByRole('group', { name: 'Named areas', exact: true });
  const editor = () => page.locator('[data-area-editor]');
  const field = (name: string) => editor().getByLabel(name, { exact: true });

  it('shows grid positions on keyboard focus and dismisses the hint without editing the grid', async () => {
    await open({ base: { layout: 'grid', gridTemplateAreas: '"hero . side"' } });
    const hint = page.locator('.tip');
    for (const name of ['Add an area at column 2, row 1', 'Edit area hero, column 1, row 1']) {
      const cell = page.getByRole('button', { name, exact: true });
      await cell.focus();
      await expect.poll(() => hint.allTextContents()).toEqual([name]);
      await page.keyboard.press('Escape');
      await expect.poll(() => hint.count()).toBe(0);
      expect(await cell.getAttribute('title')).toBeNull();
    }
    expect(await sets()).toEqual([]);
  });

  it('adds an area, opens its editor, and keeps it open through a rename', async () => {
    await open({ base: { layout: 'grid' } });
    expect(await areas().textContent()).toContain('No areas');
    await areas().getByRole('button', { name: 'Add area' }).click();
    await expect.poll(() => sets()).toEqual([['gridTemplateAreas', '"area-1"']]);
    expect(await areas().textContent()).toContain('1 area');
    // Whitespace never goes into a name.
    await field('Name').fill('');
    await field('Name').pressSequentially('he ro');
    expect(await field('Name').inputValue()).toBe('hero');
    await field('Name').press('Enter');
    await expect.poll(() => sets()).toContainEqual(['gridTemplateAreas', '"hero"']);
    expect(await editor().count()).toBe(1);
    expect(await field('Name').inputValue()).toBe('hero');
    // Arrow keys step a cell, kept to 1 to 12.
    await field('Column end').press('ArrowUp');
    await expect.poll(() => sets()).toContainEqual(['gridTemplateAreas', '"hero hero"']);
    await field('Column start').press('ArrowDown');
    expect(await field('Column start').inputValue()).toBe('1');
    expect(await editor().count()).toBe(1);
  });

  it('refuses bad names and placements in the editor, writing nothing, and puts an emptied name back', async () => {
    await open({ base: { layout: 'grid', gridTemplateAreas: '"hero hero" "side main"' } });
    expect(await areas().textContent()).toContain('3 areas');
    await areas().getByRole('button', { name: /^side/ }).click();
    for (const [text, reason] of [
      ['a.b', /dot/],
      ['hero', /already called "hero"/],
      ['2col', /not an area name/]
    ] as const) {
      await field('Name').fill(text);
      await field('Name').press('Enter');
      await expect.poll(() => page.getByRole('alert').textContent()).toMatch(reason);
      expect(await field('Name').getAttribute('aria-invalid')).toBe('true');
    }
    await field('Name').fill('');
    await field('Name').press('Enter');
    expect(await field('Name').inputValue()).toBe('side');
    // Reaching into another area's cells, or ending before it starts, is refused.
    await field('Column end').fill('2');
    await field('Column end').press('Enter');
    await expect.poll(() => page.getByRole('alert').textContent()).toMatch(/shares cells with the "main" area/);
    await field('Column end').fill('1');
    await field('Row end').fill('1');
    await field('Row end').press('Enter');
    await expect.poll(() => page.getByRole('alert').textContent()).toMatch(/Row end cannot come before Row start/);
    expect(await sets()).toEqual([]);
    // Done writes nothing it cannot, and stays open with the reason.
    await field('Row end').fill('1');
    await field('Row start').fill('3');
    await editor().getByRole('button', { name: 'Done' }).click();
    expect(await editor().count()).toBe(1);
    expect(await page.getByRole('alert').textContent()).toMatch(/Row end cannot come before Row start/);
    // Only the fields at fault are marked.
    expect(await field('Name').getAttribute('aria-invalid')).toBeNull();
    expect(await field('Row end').getAttribute('aria-invalid')).toBe('true');
    expect(await sets()).toEqual([]);
    // A good draft is written by Done, which then closes.
    await field('Row start').fill('2');
    await field('Row end').fill('2');
    await editor().getByRole('button', { name: 'Done' }).click();
    expect(await editor().count()).toBe(0);
    expect(await sets()).toEqual([]);
  });

  it('removes areas, and removing the last clears the rule', async () => {
    await open({ base: { layout: 'grid', gridTemplateAreas: '"hero main"' } });
    await areas().getByRole('button', { name: 'Remove area hero' }).click();
    await expect.poll(() => sets()).toEqual([['gridTemplateAreas', '". main"']]);
    await areas().getByRole('button', { name: 'Remove area main' }).click();
    await expect.poll(() => sets()).toContainEqual(['gridTemplateAreas', null]);
    expect(await areas().textContent()).toContain('No areas');
  });

  it("offers a grid item its grid's areas, Auto and a name typed in", async () => {
    await open({ base: { layout: 'grid' } });
    const pick = page.getByLabel('Grid area', { exact: true });
    expect(await pick.locator('optgroup option').allTextContents()).toEqual(['hero', 'side']);
    expect(await pick.locator('option[value="auto"]').textContent()).toBe('Auto');
    await pick.selectOption('side');
    await expect.poll(() => sets()).toEqual([['gridArea', 'side']]);
    // Opening Custom and choosing the saved area again puts the field away, and writes the choice.
    await pick.selectOption({ label: 'Custom name…' });
    await pick.selectOption('side');
    expect(await page.getByLabel('Grid area name', { exact: true }).count()).toBe(0);
    await expect
      .poll(() => sets())
      .toEqual([
        ['gridArea', 'side'],
        ['gridArea', 'side']
      ]);
    await pick.selectOption('hero');
    await expect.poll(() => sets()).toContainEqual(['gridArea', 'hero']);
    await pick.selectOption({ label: 'Custom name…' });
    const custom = page.getByLabel('Grid area name', { exact: true });
    await custom.fill('a.b');
    await custom.press('Enter');
    await expect.poll(() => page.getByRole('alert').textContent()).toMatch(/dot/);
    await custom.fill('footer');
    await custom.press('Enter');
    await expect.poll(() => sets()).toContainEqual(['gridArea', 'footer']);
    // A name the grid does not have is kept, and said so.
    expect(await pick.locator('option:checked').textContent()).toBe('footer (not in this grid)');
    // Choosing Auto writes it.
    await pick.selectOption('auto');
    await expect.poll(() => sets()).toContainEqual(['gridArea', 'auto']);
  });

  const shape = { layout: 'grid', gridTemplateAreas: '"hero side"' };
  it.each<[says: string, styles: object, view: object]>([
    ['Click again to take it out of hero', { base: { gridArea: 'hero' } }, { viewport: 1280, styleScope: 'base' }],
    ['Click again to set it back to Auto here', { base: { gridArea: 'hero' } }, { viewport: 1280, styleScope: 'desktop' }],
    [
      'Tablet places it in hero by a rule of its own. Clicking sets All sizes to hero too',
      { tablet: { gridArea: 'hero' } },
      { viewport: 800, styleScope: 'base' }
    ]
  ])('says what clicking the chosen area of the grid map does: %s (#6810)', async (says, styles, view) => {
    await open(styles, { name: 'Grid', ref: null, sizes: { tablet: shape, desktop: shape }, occupants: {} }, view);
    const hint = page.locator('.grid-place-where');
    await page.getByRole('button', { name: /^Place in hero/ }).hover();
    await expect.poll(() => hint.textContent()).toBe(says);
    await page.getByRole('button', { name: /^Place in side/ }).hover();
    await expect.poll(() => hint.textContent()).toBe('Place it in side');
  });
});

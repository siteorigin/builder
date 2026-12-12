/**
 * A custom style value in a real browser (#4100): a length the project would refuse stays in its field with the reason
 * beside it, marked as not saved, and Escape discards it. A length with no site sizes is its value field, with no menu
 * to go through first, and Max width's menu lists page widths, not spacing sizes (#4070). The editor's bridge is faked.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import { buttonOnlyIds, buttonStyleIds } from '@shared/button-styles';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://style-custom.test';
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
  "  return h(StyleControls, { styles, inherited: window.__inherited, allowed: ['maxWidth', 'minHeight', 'paddingBlock'], tokens: window.__theme.tokens, onSet });",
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
        name: 'style-custom',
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

describe.skipIf(!browserInstalled)('A custom style length (#4100)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Lengths', false);
  const project = JSON.stringify(state).replace(/</g, '\\u003c');
  const theme = JSON.stringify(findTheme(state.site.themeId)).replace(/</g, '\\u003c');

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
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__theme = ${theme}; window.__project = ${project}; window.__view = "styles";</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.getByLabel('Max width', { exact: true }).selectOption({ label: 'Custom value…' });
  });
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  const sets = () => page.evaluate<[string, unknown][]>('window.sets');

  it.each([
    ['-500px', /cannot be negative/i],
    ['12', /./],
    ['abc', /./]
  ])('keeps %s in its field with the reason and sends nothing', async (text, reason) => {
    const field = page.getByLabel('Max width value');
    await field.fill(text);
    await field.press('Enter');
    const alert = page.getByRole('alert');
    await expect.poll(() => alert.textContent()).toMatch(reason);
    expect(await alert.textContent()).toContain('Not saved.');
    expect(await field.inputValue()).toBe(text);
    expect(await field.getAttribute('aria-invalid')).toBe('true');
    expect(await sets()).toEqual([]);
    // Escape discards it.
    await field.press('Escape');
    expect(await page.getByRole('alert').count()).toBe(0);
    expect(await sets()).toEqual([]);
  });

  const choices = async (name: string) => {
    const options = await page.getByLabel(name, { exact: true }).locator('optgroup[label="Site styles"] option').all();
    return Promise.all(options.map((o) => o.getAttribute('value')));
  };

  it('offers Max width the page widths, and padding the spacing sizes as before', async () => {
    expect(await choices('Max width')).toEqual(['token:container.reading', 'token:container.content']);
    expect(await page.getByLabel('Max width', { exact: true }).locator('option[value="custom"]').count()).toBe(1);
    const theme = findTheme(state.site.themeId)!.tokens;
    const buttonOnly = buttonOnlyIds(buttonStyleIds(theme));
    const spacing = theme.filter((t) => t.group === 'space' && !buttonOnly.includes(t.id));
    expect(await choices('Vertical padding')).toEqual(spacing.map((t) => `token:${t.id}`));
  });

  it.each(['560px', '60vh', '40rem'])('sets Min height to %s typed straight into its field, and clearing it removes it', async (text) => {
    const field = page.getByRole('textbox', { name: 'Min height', exact: true });
    expect(await page.locator('select[aria-label="Min height"]').count()).toBe(0);
    expect(await field.getAttribute('placeholder')).toBe('Theme default');
    // One click, then typing.
    await field.click();
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
    await expect.poll(() => sets()).toEqual([['minHeight', text]]);
    await field.fill('');
    await field.press('Enter');
    await expect
      .poll(() => sets())
      .toEqual([
        ['minHeight', text],
        ['minHeight', null]
      ]);
  });

  it('shows the Min height coming through from the design where none is set', async () => {
    await page.addInitScript("window.__inherited = { base: { minHeight: '30rem' } };");
    await page.reload();
    expect(await page.getByRole('textbox', { name: 'Min height', exact: true }).getAttribute('placeholder')).toBe('30rem');
  });

  it('keeps a refused Min height in its field with the reason', async () => {
    const field = page.getByRole('textbox', { name: 'Min height', exact: true });
    await field.fill('abc');
    await field.press('Enter');
    await expect.poll(() => page.getByRole('alert').textContent()).toMatch(/not a valid length.*Not saved\./);
    expect(await field.inputValue()).toBe('abc');
    await field.press('Escape');
    expect(await page.getByRole('alert').count()).toBe(0);
    expect(await sets()).toEqual([]);
  });

  it('saves a valid length once the text is corrected', async () => {
    const field = page.getByLabel('Max width value');
    await field.fill('-500px');
    await field.press('Enter');
    await page.getByRole('alert').waitFor();
    await field.fill('500px');
    await field.press('Enter');
    await expect.poll(() => sets()).toEqual([['maxWidth', '500px']]);
    expect(await page.getByRole('alert').count()).toBe(0);
  });
});

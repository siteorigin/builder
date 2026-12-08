/**
 * The Position box in a real browser (#4604): pins set all four offsets as one change and stay chosen while a pinned
 * side is nudged, each side steps with the arrow keys in its own unit and resets alone, and Float and Clear are offered.
 * The editor's bridge is faked.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://position-box.test';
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
  'window.batches = [];',
  'const write = (styles, changes) => {',
  '  const base = { ...(styles.base ?? {}) };',
  '  for (const [prop, value] of changes) if (value === null) delete base[prop]; else base[prop] = value;',
  '  return { ...styles, base };',
  '};',
  'function Host() {',
  '  const [styles, setStyles] = useState(window.__styles);',
  '  return h(StyleControls, {',
  '    styles,',
  '    inherited: undefined,',
  "    allowed: ['position', 'top', 'right', 'bottom', 'left', 'zIndex', 'float', 'clear'],",
  '    tokens: window.__theme.tokens,',
  '    onSet: (prop, value) => {',
  '      window.sets.push([prop, value]);',
  '      const apply = () => setStyles((s) => write(s, [[prop, value]]));',
  '      if (window.late) setTimeout(apply, window.late); else apply();',
  '    },',
  '    onSetMany: (changes, doing) => {',
  '      window.batches.push([doing, changes]);',
  '      setStyles((s) => write(s, changes.map((c) => [c.property, c.value])));',
  '    }',
  '  });',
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
        name: 'position-box',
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

describe.skipIf(!browserInstalled)('The Position box (#4604)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Position', false);
  const project = JSON.stringify(state).replace(/</g, '\\u003c');
  const theme = JSON.stringify(findTheme(state.site.themeId)).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  const open = async (styles: object) => {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__theme = ${theme}; window.__project = ${project}; window.__styles = ${JSON.stringify(styles)};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.getByRole('combobox', { name: 'Position', exact: true }).waitFor();
  };
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  const side = (name: string) => page.getByLabel(`${name} offset`, { exact: true });
  const pin = (name: string) => page.getByRole('button', { name, exact: true });
  const pressed = () =>
    page.evaluate<string[]>(`[...document.querySelectorAll('.inset-pin[aria-pressed="true"]')].map((el) => el.getAttribute('aria-label'))`);

  it('pins a corner as one change that frees the other sides, and keeps it chosen while a side is nudged', async () => {
    await open({ base: { position: 'fixed', left: '1rem', right: '2rem' } });
    expect(await side('Top').getAttribute('placeholder')).toBe('Auto');
    // An opposing pair alone is no pin.
    expect(await pressed()).toEqual([]);
    await pin('Pin top right').click();
    expect(await page.evaluate('window.batches')).toEqual([
      [
        'Pin top right',
        [
          { property: 'top', value: '0' },
          { property: 'right', value: '0' },
          { property: 'bottom', value: 'auto' },
          { property: 'left', value: 'auto' }
        ]
      ]
    ]);
    expect(await pressed()).toEqual(['Pin top right']);
    await side('Right').press('ArrowUp');
    await side('Right').press('Shift+ArrowUp');
    await expect.poll(() => side('Right').inputValue()).toBe('11px');
    expect(await pressed()).toEqual(['Pin top right']);
    await pin('Fill').click();
    expect(await pressed()).toEqual(['Fill']);
  });

  it('steps on from its own last step while earlier saves are still arriving', async () => {
    await open({ base: { position: 'fixed', top: '0px' } });
    await side('Top').focus();
    // Each save lands late, so the field is shown an earlier step while the next key is pressed.
    await page.evaluate('window.late = 60');
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('ArrowUp');
      await page.waitForTimeout(25);
    }
    await expect.poll(() => side('Top').inputValue()).toBe('6px');
    expect((await page.evaluate<Array<[string, string]>>('window.sets')).map(([, v]) => v)).toEqual([
      '1px',
      '2px',
      '3px',
      '4px',
      '5px',
      '6px'
    ]);
  });

  it('sends a step back the other way while the one before it is still saving', async () => {
    await open({ base: { position: 'fixed', top: '0px' } });
    await side('Top').focus();
    await page.evaluate('window.late = 300');
    await page.keyboard.press('ArrowUp');
    await page.waitForTimeout(150);
    await page.keyboard.press('ArrowUp');
    // The first save has arrived and the second has not: the field shows 1px, which is also where Down goes.
    await expect.poll(() => side('Top').inputValue()).toBe('1px');
    await page.keyboard.press('ArrowDown');
    await expect
      .poll(() => page.evaluate<Array<[string, string]>>('window.sets').then((s) => s.map(([, v]) => v)))
      .toEqual(['1px', '2px', '1px']);
  });

  it('steps a side in the unit it is written in, leaves math as text, and resets one side alone', async () => {
    await open({ base: { position: 'absolute', top: '2rem', bottom: 'calc(1rem + 2px)' } });
    await side('Top').press('ArrowDown');
    await expect.poll(() => side('Top').inputValue()).toBe('1.75rem');
    await side('Bottom').press('ArrowUp');
    expect(await side('Bottom').inputValue()).toBe('calc(1rem + 2px)');
    await page.getByRole('button', { name: /^Reset Top offset/ }).click();
    await expect.poll(() => side('Top').inputValue()).toBe('');
    expect(await side('Bottom').inputValue()).toBe('calc(1rem + 2px)');
    expect(await page.evaluate('window.sets')).toEqual([
      ['top', '1.75rem'],
      ['top', null]
    ]);
  });

  it('offers the box without pins for Sticky, no offsets for Normal, and Float and Clear', async () => {
    await open({ base: { position: 'sticky' } });
    expect(await side('Left').count()).toBe(1);
    expect(await page.locator('.inset-pin').count()).toBe(0);
    await page.getByRole('combobox', { name: 'Position', exact: true }).selectOption('static');
    await expect.poll(() => side('Left').count()).toBe(0);
    await page.getByRole('combobox', { name: 'Position', exact: true }).selectOption('fixed');
    await expect.poll(() => page.locator('.inset-pin').count()).toBe(9);
    await page.getByLabel('Float', { exact: true }).selectOption('right');
    await page.getByLabel('Clear', { exact: true }).selectOption('both');
    expect((await page.evaluate<unknown[]>('window.sets')).slice(-2)).toEqual([
      ['float', 'right'],
      ['clear', 'both']
    ]);
  });
});

/**
 * The aspect ratio's Custom width and height and the row of image fits (#4606), in a real browser with the real
 * controls: Custom starts from the ratio in effect and stays while its numbers pass through a preset's, a side that
 * is zero is never saved, and nothing takes focus on its own.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://aspect-controls.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

// Each save is recorded and makes a new revision; `window.hold` keeps its answer back until `window.land()`, as a slow
// project would, and `window.change` is an edit from elsewhere (a reset, an undo).
const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { FitControl, RatioControl } from ${renderer('panels/AspectControls')};`,
  `import { commitOps, useStore } from ${renderer('store')};`,
  `import { STYLE_PROPS } from ${JSON.stringify(resolve('src/shared/styles'))};`,
  'const options = (id) => STYLE_PROPS.find((p) => p.id === id).options;',
  'window.sets = [];',
  'window.held = [];',
  'let revision = 0;',
  'function App() {',
  '  const [value, setValue] = useState(window.initial);',
  '  const [fit, setFit] = useState(undefined);',
  '  const land = (v) => {',
  '    if (window.project) {',
  '      const state = structuredClone(window.project);',
  '      state.pages[state.site.homePageId].nodes.n_box.styles = { base: { aspectRatio: v } };',
  "      useStore.setState({ snapshot: { state, revision, workspaceKey: 'ratio' } });",
  '    } else useStore.setState({ snapshot: { revision } });',
  '    setValue(v ?? undefined);',
  '  };',
  '  window.change = (v) => { revision++; land(v); };',
  '  window.apply = (v) => {',
  '    window.sets.push(v);',
  '    if (window.refuse) return Promise.resolve(null);',
  '    const made = { ok: true, revision: ++revision, results: [] };',
  '    if (!window.hold) { land(v); return Promise.resolve(made); }',
  '    return new Promise((done) => window.held.push(() => { land(v); done(made); }));',
  '  };',
  '  const save = (value) => {',
  '    if (!window.project) return window.apply(value);',
  "    const owner = { kind: 'page', id: window.project.site.homePageId };",
  "    return commitOps([{ type: 'node.setStyle', owner, nodeId: 'n_box', scope: 'base', property: 'aspectRatio', value }], 'Set aspect ratio');",
  '  };',
  '  window.store = useStore;',
  "  return h('div', null,",
  "    h(RatioControl, { label: 'Aspect ratio', value, under: window.under, options: options('aspectRatio'),",
  "      ghost: h('option', { value: '' }, 'Default'), stateClass: '', onSet: save }),",
  "    h(FitControl, { label: 'Image fit', value: fit ?? null, options: options('objectFit'), underText: 'Cover',",
  '      onSet: (v) => { window.sets.push(v); setFit(v); } }));',
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(App)));"
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, _this, [batch]) => path === 'project.apply' ? window.apply(batch.operations[0].value) : any('')
  });
  window.builder = any('');
`;

const css = ['tokens', 'reset', 'primitives'].map((n) => readFileSync(resolve(`src/renderer/src/styles/${n}.css`), 'utf8')).join('\n');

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
        name: 'aspect-controls',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The aspect controls did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('the aspect ratio and image fit controls', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    expect(errors).toEqual([]);
    await page.context().close();
  });

  const open = async (initial?: string, under?: string) => {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><style>${css}</style><div id="root"></div><script>${BRIDGE}window.initial=${JSON.stringify(initial)};window.under=${JSON.stringify(under)};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  };
  const menu = () => page.getByRole('combobox', { name: 'Aspect ratio' });
  const width = () => page.getByRole('textbox', { name: 'Aspect ratio width' });
  const height = () => page.getByRole('textbox', { name: 'Aspect ratio height' });
  const sets = () => page.evaluate<unknown[]>('window.sets');
  const change = (v: string | null) => page.evaluate(`window.change(${JSON.stringify(v)})`);
  const fields = async () => [await width().inputValue(), await height().inputValue()];

  it('shows a saved custom ratio without taking focus', async () => {
    await open('21/9');
    expect(await menu().inputValue()).toBe('custom');
    expect(await fields()).toEqual(['21', '9']);
    expect(await page.evaluate<boolean>('document.activeElement === document.body')).toBe(true);
    expect(await sets()).toEqual([]);
  });

  it.each([
    ['a preset set here', '4/3', undefined, ['4', '3'], []],
    ['the ratio showing through', undefined, '16/9', ['16', '9'], ['16/9']],
    ['square, with none', undefined, undefined, ['1', '1'], ['1/1']],
    ['square, from Auto over a ratio beneath', 'auto', '16/9', ['1', '1'], ['1/1']]
  ])('starts Custom from %s', async (_, initial, under, shown, saved) => {
    await open(initial, under);
    await menu().selectOption('custom');
    expect(await fields()).toEqual(shown);
    expect(await sets()).toEqual(saved);
  });

  it('stays Custom while its numbers pass through a preset’s, and follows a change from elsewhere', async () => {
    await open('17/9');
    await width().fill('16');
    await width().press('Enter');
    await expect.poll(sets).toEqual(['16/9']);
    expect(await menu().inputValue()).toBe('custom');
    await width().press('ArrowUp');
    await width().press('Shift+ArrowUp');
    await width().press('Alt+ArrowDown');
    await expect.poll(sets).toEqual(['16/9', '17/9', '27/9', '26.9/9']);
    await change('4/3');
    await expect.poll(() => menu().inputValue()).toBe('4/3');
    expect(await width().count()).toBe(0);
    await change('5/2');
    await expect.poll(() => menu().inputValue()).toBe('custom');
    await change(null);
    await expect.poll(() => menu().inputValue()).toBe('');
  });

  it('never saves a zero or unreadable side', async () => {
    await open('16/9');
    await menu().selectOption('custom');
    for (const text of ['0', 'wide']) {
      await height().fill(text);
      await height().press(text === '0' ? 'Tab' : 'Enter');
      expect(await page.getByRole('alert').textContent()).toContain('Height must be a number above 0');
      expect(await sets()).toEqual([]);
    }
    // The other side still saves, beside the height that is held.
    await width().fill('8');
    await width().press('Enter');
    await expect.poll(sets).toEqual(['8/9']);
    await height().fill('1');
    await height().press('ArrowDown');
    await height().press('Enter');
    await expect.poll(sets).toEqual(['8/9', '8/1']);
  });

  it('sends a width and then a height at once, the height keeping the width on its way', async () => {
    await open('17/9');
    await page.evaluate('window.hold = true');
    await width().fill('4');
    await width().press('Tab');
    await height().fill('5');
    await height().press('Enter');
    // Both are with the project before either answers, so a reset or an Undo made now follows them.
    await expect.poll(sets).toEqual(['4/9', '4/5']);
    expect(await fields()).toEqual(['4', '5']);
    await page.evaluate('window.held.splice(0).forEach((land) => land())');
    expect(await fields()).toEqual(['4', '5']);
    expect(await menu().inputValue()).toBe('custom');
  });

  it('recognises the starting ratio saved by Custom when typing begins before it lands', async () => {
    await open(undefined, '4/3');
    const state = createStarterState('blank', 'Ratio', false);
    const home = state.pages[state.site.homePageId];
    home.nodes.n_box = { id: 'n_box', kind: 'element', tag: 'div', children: [] };
    home.rootIds = ['n_box'];
    await page.evaluate(`window.project = ${JSON.stringify(state)}; window.change(); window.hold = true`);
    await menu().selectOption('custom');
    await width().fill('21');
    expect(await sets()).toEqual(['4/3']);
    await page.evaluate('window.hold = false; window.held.shift()()');
    await width().press('Tab');
    await height().fill('8');
    await height().press('Enter');
    await page.waitForFunction('window.store.getState().pendingSave === 0');
    expect(await sets()).toEqual(['4/3', '21/3', '21/8']);
    expect(await page.evaluate('window.store.getState().heldEdits')).toEqual([]);

    // A different edit arriving while typing still needs the author's review.
    await width().fill('31');
    await change('23/8');
    await width().press('Tab');
    await page.waitForFunction('window.store.getState().pendingSave === 0');
    expect(await sets()).toEqual(['4/3', '21/3', '21/8']);
    expect(await page.evaluate('window.store.getState().heldEdits.length')).toBe(1);
  });

  it('keeps Custom and its numbers when choosing a preset is refused', async () => {
    await open('17/9');
    await page.evaluate('window.refuse = true');
    await menu().selectOption('4/3');
    await expect.poll(() => menu().inputValue()).toBe('custom');
    expect(await fields()).toEqual(['17', '9']);
  });

  it('offers the five fits as radios, with none chosen until one is set here', async () => {
    await open();
    const group = page.getByRole('radiogroup', { name: 'Image fit' });
    expect(await group.getByRole('radio').count()).toBe(5);
    expect(await group.getByRole('radio', { checked: true }).count()).toBe(0);
    expect(await page.getByText('Shows Cover').count()).toBe(1);
    await group.getByRole('radio', { name: 'Scale down' }).click();
    expect(await sets()).toEqual(['scale-down']);
    expect(await group.getByRole('radio', { name: 'Scale down', checked: true }).count()).toBe(1);
  });
});

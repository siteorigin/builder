/**
 * A focus point's Across and Down step with the arrow keys (#2267), in a real browser with the real FocusEditor: Up and
 * Down move one point, Shift ten, from what the field shows, between 0 and 100. Each press saves its result alone,
 * never the text typed before it, and focus stays in the field.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://focus-steps.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

// The element's focus is saved through onSet, as the Inspector saves it, and each save makes a new revision. The
// editor has a picture to place the point on: with none and no point set here, its fields wait for one.
const PICTURE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="teal"/></svg>')}`;
const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { FocusEditor } from ${renderer('panels/FocusEditor')};`,
  'window.sets = [];',
  'let revision = 0;',
  'function App() {',
  '  const [value, setValue] = useState(window.initial);',
  `  return h(FocusEditor, { label: 'Focus point', value, under: window.under, scope: 'base', size: 'desktop', previewed: true, ratio: null, fit: undefined, image: { src: ${JSON.stringify(PICTURE)}, below: [] },`,
  '    onSet: (v) => { window.sets.push(v); setValue(v ?? undefined); return Promise.resolve({ revision: ++revision }); } });',
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(App)));"
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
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
        name: 'focus-steps',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The focus editor did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('a focus point stepped with the arrow keys', { timeout: 30_000 }, () => {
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
  const open = async (initial: string | undefined, under?: string) => {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script>${BRIDGE}; window.initial = ${JSON.stringify(initial)}; window.under = ${JSON.stringify(under)};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  };
  beforeEach(() => void (page = undefined as unknown as Page));
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  const across = () => page.getByRole('textbox', { name: 'Focus point across, percent from the left' });
  const down = () => page.getByRole('textbox', { name: 'Focus point down, percent from the top' });
  const sets = () => page.evaluate<string[]>(`window.sets`);
  const settle = () => page.evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);

  it('steps Across by one, and by ten with Shift, keeping focus and Down', async () => {
    await open('20% 30%');
    await across().focus();
    await page.keyboard.press('ArrowUp');
    await settle();
    expect(await sets()).toEqual(['21% 30%']);
    await expect.poll(() => across().inputValue()).toBe('21');
    await page.keyboard.press('Shift+ArrowDown');
    await settle();
    expect(await sets()).toEqual(['21% 30%', '11% 30%']);
    await expect.poll(() => across().inputValue()).toBe('11');
    expect(
      await page.evaluate<boolean>(
        `document.activeElement === document.querySelector('[aria-label="Focus point across, percent from the left"]')`
      )
    ).toBe(true);
  });

  it('steps Down the same way', async () => {
    await open('20% 30%');
    await down().focus();
    await page.keyboard.press('Shift+ArrowUp');
    await settle();
    expect(await sets()).toEqual(['20% 40%']);
  });

  it('steps from what was typed, saving only the step', async () => {
    await open('20% 30%');
    await across().fill('40');
    await page.keyboard.press('Shift+ArrowUp');
    await settle();
    expect(await sets()).toEqual(['50% 30%']);
    await expect.poll(() => across().inputValue()).toBe('50');
    // Leaving the field afterwards saves nothing more.
    await down().focus();
    await settle();
    expect(await sets()).toEqual(['50% 30%']);
  });

  it('stops at 100 and 0', async () => {
    await open('95% 3%');
    await across().focus();
    await page.keyboard.press('Shift+ArrowUp');
    await settle();
    await page.keyboard.press('ArrowUp');
    await settle();
    await down().focus();
    await page.keyboard.press('Shift+ArrowDown');
    await settle();
    await page.keyboard.press('ArrowDown');
    await settle();
    expect(await sets()).toEqual(['100% 3%', '100% 0%']);
  });

  it('steps from the point that shows through when none is set here', async () => {
    await open(undefined);
    await across().focus();
    await page.keyboard.press('ArrowDown');
    await settle();
    expect(await sets()).toEqual(['49% 50%']);
  });

  it('keeps an inherited point at its edge inherited', async () => {
    await open(undefined, '100% 0%');
    await across().focus();
    await page.keyboard.press('ArrowUp');
    await down().focus();
    await page.keyboard.press('Shift+ArrowDown');
    await settle();
    expect(await sets()).toEqual([]);
    // Inward it steps, from the inherited point.
    await page.keyboard.press('ArrowUp');
    await settle();
    expect(await sets()).toEqual(['100% 1%']);
  });

  it('leaves arrow keys with a modifier alone', async () => {
    await open('20% 30%');
    await across().focus();
    await page.keyboard.press('Alt+ArrowUp');
    await settle();
    expect(await sets()).toEqual([]);
  });
});

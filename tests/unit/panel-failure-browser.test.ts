/**
 * One panel failing while it renders (#3887) shows its own way back in its own space, and the panels beside it carry
 * on: they still render and take input, and the editor as a whole is not counted as failed. Try again builds the
 * panel afresh. The real boundary runs in a real browser.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://panel-failure.test';

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PanelFailure } from ${JSON.stringify(resolve('src/renderer/src/components/PanelFailure'))};`,
  `import { renderFailed } from ${JSON.stringify(resolve('src/renderer/src/components/RenderFailure'))};`,
  'window.renderFailed = renderFailed;',
  // Whether each panel throws lives outside it, as the project lives in the store: Try again builds the panel afresh
  // from it, and the panel's own state (its count) starts over.
  'const broken = { layers: false, inspector: false };',
  'window.panelRenders = { layers: 0, inspector: 0 };',
  'const setters = {};',
  'const redraws = {};',
  'const drops = {};',
  'function Panel({ id }) {',
  '  const [count, setCount] = useState(0);',
  '  const [, redraw] = useState(0);',
  '  const [dropped, setDropped] = useState(false);',
  '  redraws[id] = () => redraw((n) => n + 1);',
  '  drops[id] = () => setDropped(true);',
  '  setters[id] = () => flushSync(redraws[id]);',
  '  window.panelRenders[id]++;',
  "  if (broken[id]) throw new Error(`Cannot read properties of undefined (reading 'nodes')`);",
  "  return h('div', { id }, dropped ? null : h('input', { id: `${id}-field`, 'aria-label': `${id} field` }), h('button', { id: `${id}-count`, onClick: () => setCount((n) => n + 1) }, `${id} ${count}`));",
  '}',
  'window.breakPanel = (id, on = true) => { broken[id] = on; setters[id](); };',
  'window.fixPanel = (id) => { broken[id] = false; };',
  // One panel fails in the same commit that another takes away its own focused field.
  'window.breakWhileDropping = (failing, dropping) => flushSync(() => { broken[failing] = true; redraws[failing](); drops[dropping](); });',
  'function Editor() {',
  "  return h('div', { id: 'editor' }, h(PanelFailure, { name: 'Layers' }, h(Panel, { id: 'layers' })), h(PanelFailure, { name: 'Inspector' }, h(Panel, { id: 'inspector' })));",
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Editor)));"
].join('\n');

const css = ['tokens', 'reset', 'primitives'].map((n) => readFileSync(resolve(`src/renderer/src/styles/${n}.css`), 'utf8')).join('\n');

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'panel-failure',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The boundary did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('a panel that fails while rendering (#3887)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('#layers').waitFor();
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const failure = (name: string) => page.getByRole('region', { name: `${name} stopped working` });

  it('shows the failing panel’s own way back while the panel beside it carries on', async () => {
    await page.locator('#inspector-count').click();
    await page.evaluate("window.breakPanel('layers')");
    await failure('Layers').getByRole('heading', { name: 'Layers stopped working' }).waitFor();
    expect(await failure('Layers').getByRole('alert').innerText()).toContain('Layers stopped working');
    expect(await failure('Layers').innerText()).toContain('Your work is safe, and the rest of the editor still works.');
    expect(await failure('Layers').locator('.panel-failure-detail').textContent()).toContain(
      "Cannot read properties of undefined (reading 'nodes')"
    );
    expect(await failure('Layers').locator('.panel-failure-detail').textContent()).toContain('at Panel');
    expect(await page.locator('#layers').count()).toBe(0);

    // The Inspector kept its state and still takes input.
    expect(await page.locator('#inspector-count').innerText()).toBe('inspector 1');
    await page.locator('#inspector-count').click();
    expect(await page.locator('#inspector-count').innerText()).toBe('inspector 2');
    await page.locator('#inspector-field').fill('still typing');
    expect(await page.locator('#inspector-field').inputValue()).toBe('still typing');
    expect(await failure('Inspector').count()).toBe(0);
    // One panel failing is not the editor failing: File menu commands are not held for it.
    expect(await page.evaluate('window.renderFailed()')).toBe(false);
  });

  it('builds the panel afresh on Try again, and shows the way back again if it still fails', async () => {
    await page.locator('#layers-count').click();
    await page.evaluate("window.breakPanel('layers')");
    // Try again really builds the panel again, which fails again: its way back shows once more.
    const before = (await page.evaluate('window.panelRenders.layers')) as number;
    await failure('Layers').getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => page.evaluate('window.panelRenders.layers')).toBeGreaterThan(before);
    await failure('Layers').getByRole('button', { name: 'Try again' }).waitFor();
    expect(await page.locator('#layers').count()).toBe(0);

    await page.evaluate("window.fixPanel('layers')");
    await failure('Layers').getByRole('button', { name: 'Try again' }).click();
    await page.locator('#layers').waitFor();
    expect(await page.locator('#layers-count').innerText()).toBe('layers 0');
    expect(await failure('Layers').count()).toBe(0);
    expect(await page.locator('#inspector').count()).toBe(1);
  });

  it('gives focus to the way back only when focus was in the panel that failed', async () => {
    await page.locator('#layers-field').focus();
    await page.evaluate("window.breakPanel('layers')");
    await failure('Layers').waitFor();
    expect(await page.evaluate('document.activeElement.textContent')).toBe('Layers stopped working');

    // Built afresh, then the Inspector fails while focus is in Layers: focus stays where the person is.
    await page.evaluate("window.fixPanel('layers')");
    await failure('Layers').getByRole('button', { name: 'Try again' }).click();
    await page.locator('#layers-field').focus();
    await page.evaluate("window.breakPanel('inspector')");
    await failure('Inspector').waitFor();
    expect(await page.evaluate('document.activeElement.id')).toBe('layers-field');
  });

  it('leaves focus alone when another panel removed the focused field as this one failed', async () => {
    await page.locator('#inspector-field').focus();
    await page.evaluate("window.breakWhileDropping('layers', 'inspector')");
    await failure('Layers').waitFor();
    expect(await page.locator('#inspector-field').count()).toBe(0);
    expect(await page.evaluate('document.activeElement === document.body')).toBe(true);
  });
});

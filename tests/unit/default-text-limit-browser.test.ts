/**
 * A text property with no maxLength of its own is limited by the engine's default (2,000 characters), and its
 * Inspector field knows it (#4097): text over it stays in the field, marked as not saved, rather than being refused
 * on leave and put back. The real ScalarEditor and DraftInput, in a real browser.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import '../../src/renderer/src/panels/prop-editors/scalar-editor.tsx?raw';
import '../../src/renderer/src/panels/PropEditors.css?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://default-text-limit.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { ScalarEditor } from ${renderer('panels/prop-editors/scalar-editor')};`,
  'window.commits = [];',
  'function App() {',
  "  const [value, setValue] = useState('Saved heading');",
  "  const onChange = (v) => { window.commits.push(v); if (v.length > 2000) return false; setValue(v); };",
  "  return h('div', { style: { width: '320px', padding: '16px' } }, h('button', null, 'Elsewhere'), h(ScalarEditor, { schema: { type: 'string', label: 'Heading' }, value, onChange, state: {}, label: 'Heading' }));",
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(App)));"
].join('\n');

const BRIDGE = `
  const any = () => new Proxy(function () {}, { get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any()), apply: () => any() });
  window.builder = any();
`;
const css = [...['tokens', 'reset', 'primitives'].map((n) => `src/renderer/src/styles/${n}.css`), 'src/renderer/src/panels/PropEditors.css']
  .map((n) => readFileSync(resolve(n), 'utf8'))
  .join('\n');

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
        name: 'default-text-limit',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The field did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('a text property without its own limit', { timeout: 30_000 }, () => {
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
    context = await browser.newContext({ viewport: { width: 600, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('keeps text over 2,000 characters in the field, marked as not saved, when the field is left', async () => {
    const box = page.getByRole('textbox', { name: 'Heading' });
    const long = 'x'.repeat(2500);
    await box.fill(long);
    await expect.poll(() => box.getAttribute('aria-invalid')).toBe('true');
    await page.getByRole('button', { name: 'Elsewhere' }).click();
    expect(await box.inputValue()).toBe(long);
    expect(await box.getAttribute('aria-invalid')).toBe('true');
    expect(await page.evaluate<number>('window.commits.length')).toBe(0);
  });

  it('leaves room for the count at the right of a focused one-line field', async () => {
    const box = page.getByRole('textbox', { name: 'Heading' });
    await box.focus();
    await expect
      .poll(() => page.evaluate<number>("Number.parseFloat(getComputedStyle(document.querySelector('textarea')).paddingRight)"))
      .toBeGreaterThan(20);
  });
});

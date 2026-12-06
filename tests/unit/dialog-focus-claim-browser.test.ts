/**
 * A dialog closed on the way to a fix (#2150), in a real browser: Project health's jump to a field closes the dialog
 * and the Inspector shows the field a few frames later. Focus never goes back to what opened the dialog meanwhile
 * (the status bar), and lands on the field; a dialog closed any other way still gives focus back to its opener.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://dialog-claim.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Modal, claimDialogFocus } from ${renderer('components/ui')};`,
  'function Host() {',
  '  const [open, setOpen] = useState(false);',
  '  const [field, setField] = useState(false);',
  // The field the jump leads to shows a few frames after the dialog has gone, as a new selection's Inspector does.
  '  const go = () => {',
  '    claimDialogFocus();',
  '    setOpen(false);',
  '    let frames = 0;',
  '    const step = () => (++frames < 4 ? requestAnimationFrame(step) : (flushSync(() => setField(true)), document.getElementById("field").focus()));',
  '    requestAnimationFrame(step);',
  '  };',
  '  return h("div", null,',
  '    h("button", { id: "opener", onClick: () => setOpen(true) }, "Project health"),',
  '    field && h("input", { id: "field", "aria-label": "Image description" }),',
  '    open && h(Modal, { title: "Project health", onClose: () => setOpen(false) },',
  '      h("button", { id: "go", onClick: go }, "Go to field"),',
  '      h("button", { id: "close", onClick: () => setOpen(false) }, "Close")));',
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Host)));",
  // Every element focus visits, in order.
  'window.visits = [];',
  "document.addEventListener('focusin', (e) => window.visits.push(e.target.id || e.target.tagName));"
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.builder = any('');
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
        name: 'dialog-claim',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The dialog did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('a dialog closed on the way to a fix', { timeout: 30_000 }, () => {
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
  beforeEach(async () => {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const focused = () => page.evaluate<string>(`document.activeElement?.id ?? ''`);
  const open = async () => {
    await page.locator('#opener').focus();
    await page.keyboard.press('Enter');
    await page.getByRole('dialog').waitFor();
  };

  it('leaves focus for the field, never giving it back to the opener on the way', async () => {
    await open();
    await page.evaluate(`window.visits = []`);
    await page.locator('#go').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(`document.activeElement?.id === 'field'`);
    // A few frames more: nothing takes it back afterwards either.
    await page.evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    expect(await focused()).toBe('field');
    const visits = await page.evaluate<string[]>(`window.visits`);
    expect(visits).not.toContain('opener');
    expect(visits.at(-1)).toBe('field');
  });

  it('gives focus back to the opener when closed any other way, a claim made for an earlier dialog included', async () => {
    await open();
    await page.locator('#go').click();
    await page.waitForFunction(`document.activeElement?.id === 'field'`);
    await open();
    await page.locator('#close').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(`document.activeElement?.id === 'opener'`);
    await open();
    await page.keyboard.press('Escape');
    await page.waitForFunction(`document.activeElement?.id === 'opener'`);
  });
});

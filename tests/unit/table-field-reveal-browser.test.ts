/**
 * "Open in inspector" on a Data table's row, cell or column (#2028). It found only the table as a whole, so every
 * row stayed closed and focus landed on Add row. The real table editor and the Inspector's own field finder run in
 * Chromium: the located row opens and focus lands in the located cell, or in the column's name.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://table-field-reveal.test';
const css = [
  '@layer tokens, reset, base, primitives, layout, components;',
  ...[...['tokens', 'reset', 'primitives', 'layout'].map((f) => `styles/${f}.css`), 'panels/Inspector.css', 'panels/TableEditor.css'].map(
    (f) => readFileSync(resolve('src/renderer/src', f), 'utf8')
  )
].join('\n');
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const table = {
  columns: [
    { id: 'col_time', label: 'Time' },
    { id: 'col_host', label: 'Host' },
    { id: 'col_room', label: 'Room' }
  ],
  rows: [
    { id: 'row_eight', cells: { col_time: '8:00 AM', col_host: 'Sam Ortiz', col_room: 'Hall' } },
    { id: 'row_nine', cells: { col_time: '9:00 AM', col_host: 'Elena Vance', col_room: 'Studio' } }
  ]
};

/**
 * The Inspector in small: the table under its property's slot, as PropField places it. `window.reveal(req)` does
 * what the Inspector does with an "Open in inspector" request: opens the row through `openRow`, then looks for the
 * field each frame until it shows and reveals it.
 */
const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { flushSync } from 'react-dom';",
  "import { createRoot } from 'react-dom/client';",
  `import { TableEditor } from ${renderer('panels/TableEditor')};`,
  `import { findField, revealField } from ${renderer('lib/field-reveal')};`,
  `const value = ${JSON.stringify(table)};`,
  'let ask;',
  'function Panel() {',
  '  const [openRow, setOpenRow] = useState(undefined);',
  '  ask = setOpenRow;',
  '  return h("div", { id: "dock-panel-inspect", className: "panel-body insp" },',
  '    h("div", { "data-field": "table", style: { padding: "0 14px" } }, h(TableEditor, { name: "table", schema: { type: "table", label: "Table", default: value }, value, pages: {}, onTable: async () => true, openRow })));',
  '}',
  'let seq = 0;',
  'window.reveal = (req) => new Promise((done) => {',
  '  if (req.itemId) flushSync(() => ask({ seq: ++seq, itemId: req.itemId }));',
  '  const until = Date.now() + 1000;',
  '  const step = () => {',
  "    const el = findField(document.getElementById('dock-panel-inspect'), req);",
  '    if (el) { revealField(el); done(true); } else if (Date.now() < until) requestAnimationFrame(step); else done(false);',
  '  };',
  '  requestAnimationFrame(step);',
  '});',
  "window.findField = (req) => findField(document.getElementById('dock-panel-inspect'), req);",
  "createRoot(document.getElementById('root')).render(h(Panel));"
].join('\n');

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
        name: 'table-field-reveal',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The table editor did not bundle');
  return chunk.code;
}

type Landed = { found: boolean; label: string | null; value: string | null; open: string[] };

describe.skipIf(!browserInstalled)('Open in inspector on a Data table, in a browser', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true, executablePath: chromium.executablePath() })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  async function open(): Promise<{ page: Page; errors: string[]; close: () => Promise<void> }> {
    const context = await browser.newContext({ viewport: { width: 360, height: 640 } });
    const page = await context.newPage();
    const errors: string[] = [];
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
    await page.getByRole('button', { name: 'Add row' }).waitFor();
    return { page, errors, close: () => context.close() };
  }

  /** Reveal a request, then say where focus is: the label of the field it is in, its text, and which rows are open. */
  const reveal = (page: Page, req: { prop: string; itemId?: string; field?: string }) =>
    page.evaluate<Landed>(`(async () => {
      const found = await window.reveal(${JSON.stringify(req)});
      const el = document.activeElement;
      const id = el?.id;
      const label = (id && document.querySelector('label[for="' + CSS.escape(id) + '"]')?.textContent?.trim()) || el?.getAttribute('aria-label') || null;
      const open = [...document.querySelectorAll('[data-row]')].filter((row) => !row.hidden).map((row) => row.dataset.row);
      return { found, label, value: el && 'value' in el ? el.value : null, open };
    })()`);
  /** Whether the Inspector's finder sees a request's field as things stand, without opening anything. */
  const finds = (page: Page, req: { prop: string; itemId?: string; field?: string }) =>
    page.evaluate<boolean>(`!!window.findField(${JSON.stringify(req)})`);

  it('opens the located row and focuses the located cell', async () => {
    const { page, errors, close } = await open();
    // A closed row's cells are not there to find: the finder waits for the row to open, never settling on the table.
    expect(await finds(page, { prop: 'table', itemId: 'row_nine', field: 'col_host' })).toBe(false);
    expect(await reveal(page, { prop: 'table', itemId: 'row_nine', field: 'col_host' })).toEqual({
      found: true,
      label: 'Host',
      value: 'Elena Vance',
      open: ['row_nine']
    });
    // Another cell in another row: that row opens in its place.
    expect(await reveal(page, { prop: 'table', itemId: 'row_eight', field: 'col_room' })).toEqual({
      found: true,
      label: 'Room',
      value: 'Hall',
      open: ['row_eight']
    });
    // Closed by hand, the same row opens again when asked again.
    await page.locator('[data-row="row_eight"]').locator('xpath=preceding-sibling::tr[1]').getByRole('button', { expanded: true }).click();
    expect(await page.locator('[data-row="row_eight"]').isHidden()).toBe(true);
    expect(await reveal(page, { prop: 'table', itemId: 'row_eight', field: 'col_host' })).toEqual({
      found: true,
      label: 'Host',
      value: 'Sam Ortiz',
      open: ['row_eight']
    });
    expect(errors).toEqual([]);
    await close();
  });

  it('opens a whole row at its first cell, and finds a column by its name', async () => {
    const { page, errors, close } = await open();
    expect(await reveal(page, { prop: 'table', itemId: 'row_nine' })).toEqual({
      found: true,
      label: 'Time',
      value: '9:00 AM',
      open: ['row_nine']
    });
    expect(await reveal(page, { prop: 'table', field: 'col_host' })).toMatchObject({ found: true, label: 'Column 2 name', value: 'Host' });
    expect(errors).toEqual([]);
    await close();
  });

  it('finds nothing for a row that has gone, rather than the table', async () => {
    const { page, close } = await open();
    expect(await reveal(page, { prop: 'table', itemId: 'row_gone', field: 'col_host' })).toMatchObject({ found: false });
    await close();
  });
});

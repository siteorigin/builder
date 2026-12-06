/**
 * Importing rows into a table and duplicating one (issue #2193), in the real table editor: what is pasted or chosen is
 * shown before anything changes, imported as one step, and focus goes on to the first row it added.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { controlHeights } from './control-heights';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://table-import.test';
const css = [
  '@layer tokens, reset, base, primitives, layout, components;',
  ...[
    ...['tokens', 'reset', 'primitives', 'layout'].map((f) => `styles/${f}.css`),
    'panels/Inspector.css',
    'panels/TableEditor.css',
    'panels/TableImportDialog.css'
  ].map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
].join('\n');
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const table = {
  columns: [
    { id: 'col_dish', label: 'Dish' },
    { id: 'col_price', label: 'Price', align: 'end' }
  ],
  rows: [{ id: 'row_soup', cells: { col_dish: [{ text: 'Soup' }], col_price: [{ text: '£5' }] } }]
};

/** The editor over a table that takes each step as the engine does; every step sent is kept for the test to read. */
const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { TableEditor } from ${renderer('panels/TableEditor')};`,
  `import { editTable } from ${JSON.stringify(resolve('src/engine/table'))};`,
  `const start = ${JSON.stringify(table)};`,
  'const cell = (raw) => (Array.isArray(raw) ? raw : raw ? [{ text: String(raw) }] : []);',
  'window.steps = [];',
  'function Panel() {',
  '  const [value, setValue] = useState(start);',
  '  const onTable = async (edit) => { window.steps.push(edit); if (window.refuse) return false; setValue(editTable(value, edit, "Table", cell).value); return true; };',
  '  return h("div", { className: "panel-body insp", style: { width: "300px", padding: "0 14px" } },',
  '    h(TableEditor, { name: "table", schema: { type: "table", label: "Table", default: start }, value, pages: {}, onTable }));',
  '}',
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
        name: 'table-import',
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

describe.skipIf(!browserInstalled)('importing and duplicating table rows in a browser', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true, executablePath: chromium.executablePath() })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  async function open(): Promise<{ page: Page; errors: string[] }> {
    const context = await browser.newContext({ viewport: { width: 900, height: 700 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            // The chooser is this computer's: it answers with a file of its own.
            body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script>window.builder = { dialogs: { chooseTableFile: async () => ({ ok: true, name: 'menu.csv', text: 'Dish;Price\\nStew;£9\\nTart;£4\\n' }) }, on: () => () => {} };</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    return { page, errors };
  }

  const shot = async (page: Page, name: string) => {
    if (!process.env.TABLE_SHOTS) return;
    mkdirSync(process.env.TABLE_SHOTS, { recursive: true });
    await page.screenshot({ path: resolve(process.env.TABLE_SHOTS, `${name}.png`), animations: 'disabled' });
  };
  const steps = (page: Page) => page.evaluate<Array<Record<string, unknown>>>('window.steps');
  const focused = (page: Page) =>
    page.evaluate<string>('document.activeElement.closest("[data-cell-field]")?.dataset.cellField + " " + document.activeElement.value');
  const openAt = (page: Page) =>
    page.evaluate<number>('[...document.querySelectorAll(".table-grid-row")].findIndex((row) => row.classList.contains("is-open"))');
  const said = (page: Page) => page.locator('.table-editor [role="status"]').textContent();

  it('previews pasted cells, imports them in one step and goes to the first new row', async () => {
    const { page, errors } = await open();
    await page.getByRole('button', { name: 'Import rows…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Import rows into Table' });
    await dialog.getByTestId('table-import-text').fill('Dish\tPrice\nPie\t£7\n*Cake*\t£3');
    // A first row naming the columns is taken as the header.
    expect(await dialog.getByTestId('table-import-headers').isChecked()).toBe(true);
    // Read cell by cell: each cell's text sits in a clamped block, so a row's innerText breaks lines around it.
    const previewed = await dialog
      .locator('tbody tr')
      .evaluateAll((rows) =>
        rows.map((row) => Array.from((row as unknown as { cells: ArrayLike<{ innerText: string }> }).cells, (cell) => cell.innerText))
      );
    expect(previewed).toEqual([
      ['Pie', '£7'],
      ['*Cake*', '£3']
    ]);
    await shot(page, 'dialog');
    expect(await steps(page)).toEqual([]);
    await dialog.getByRole('button', { name: 'Import 2 rows' }).click();
    await dialog.waitFor({ state: 'detached' });
    await expect.poll(() => focused(page)).toBe('col_dish Pie');
    expect(await steps(page)).toMatchObject([
      {
        action: 'importRows',
        mode: 'append',
        headers: ['Dish', 'Price'],
        rows: [
          ['Pie', '£7'],
          ['*Cake*', '£3']
        ],
        seen: expect.any(String)
      }
    ]);
    expect(await said(page)).toContain('Imported 2 rows');
    expect(errors).toEqual([]);
  });

  it('reads a chosen file, says why rows can’t go in, and replaces when asked', async () => {
    const { page, errors } = await open();
    await page.getByRole('button', { name: 'Import rows…' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByTestId('table-import-text').fill('a\tb\tc');
    expect(await dialog.getByTestId('table-import-problem').textContent()).toContain('has 3 cells');
    expect(await dialog.getByTestId('table-import-confirm').isDisabled()).toBe(true);
    await dialog.getByRole('button', { name: 'Choose file…' }).click();
    await expect.poll(() => dialog.getByTestId('table-import-format').inputValue()).toBe('semicolon');
    await dialog.getByTestId('table-import-replace').check();
    await dialog.getByRole('button', { name: 'Replace with 2 rows' }).click();
    await dialog.waitFor({ state: 'detached' });
    await expect.poll(() => page.locator('.table-grid-row').count()).toBe(2);
    await expect.poll(() => focused(page)).toBe('col_dish Stew');
    expect(errors).toEqual([]);
  });

  it('stays open with its rows when the import is refused', async () => {
    const { page } = await open();
    await page.evaluate('window.refuse = true');
    await page.getByRole('button', { name: 'Import rows…' }).click();
    // A spreadsheet's empty last cell leaves the first row naming the columns all the same.
    await page.getByTestId('table-import-text').fill('Dish\tPrice\t\nPie\t£7\t');
    expect(await page.getByTestId('table-import-headers').isChecked()).toBe(true);
    await page.getByTestId('table-import-confirm').click();
    await expect.poll(() => page.getByTestId('table-import-problem').textContent()).toContain('weren’t imported');
    expect(await page.getByTestId('table-import-text').inputValue()).toContain('Pie');
    expect(await page.getByTestId('table-import-confirm').isEnabled()).toBe(true);
    expect(await page.locator('.table-grid-row').count()).toBe(1);
  });

  it('closes on Escape with nothing changed, back on the button that opened it', async () => {
    const { page } = await open();
    const opener = page.getByRole('button', { name: 'Import rows…' });
    await opener.click();
    await page.getByTestId('table-import-text').fill('Pie\t£7');
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    await expect.poll(() => page.evaluate<string>('document.activeElement.getAttribute("aria-label")')).toBe('Import rows…');
    expect(await steps(page)).toEqual([]);
  });

  it('duplicates the open row below itself and opens the copy', async () => {
    const { page, errors } = await open();
    await shot(page, 'editor');
    await page.getByRole('button', { name: 'Soup · £5', exact: true }).click();
    await shot(page, 'open-row');
    // Move up, Move down, Duplicate row and Remove row share one height (#3389).
    expect(await controlHeights(page.locator('.table-row-tools'))).toEqual([26, 26, 26, 26]);
    // A column's name, alignment, moves and Remove do too.
    expect(await controlHeights(page.locator('.table-col').first())).toEqual([26, 26, 26, 26, 26]);
    await page.getByRole('button', { name: 'Duplicate row Soup · £5' }).click();
    await expect.poll(() => page.locator('.table-grid-row').count()).toBe(2);
    await expect.poll(() => openAt(page)).toBe(1);
    await expect.poll(() => focused(page)).toBe('col_dish Soup');
    expect(await steps(page)).toEqual([{ action: 'duplicateRow', rowId: 'row_soup' }]);
    expect(await said(page)).toContain('Row Soup · £5 duplicated');
    expect(errors).toEqual([]);
  });
});

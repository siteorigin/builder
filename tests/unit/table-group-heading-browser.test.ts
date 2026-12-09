/**
 * A Data table's group headings in the table editor (#5043): the real editor in Chromium, its steps applied by the
 * engine. A heading shows its words across the row's first column, opens to one field, and a row's Group heading
 * checkbox makes it one, or an ordinary row again; a row with words in several cells says why it can't be one.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://table-group-heading.test';
const css = [
  '@layer tokens, reset, base, primitives, layout, components;',
  ...[...['tokens', 'reset', 'primitives', 'layout'].map((f) => `styles/${f}.css`), 'panels/Inspector.css', 'panels/TableEditor.css'].map(
    (f) => readFileSync(resolve('src/renderer/src', f), 'utf8')
  )
].join('\n');
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const cell = (text: string) => (text ? [{ text }] : []);
const table = {
  columns: [
    { id: 'col_studio', label: 'Studio' },
    { id: 'col_hours', label: 'Hours' }
  ],
  rows: [
    // Its words under the second column: the grid still shows them first, and its one field is that cell's.
    { id: 'row_north', cells: { col_studio: [], col_hours: cell('North') }, groupColumnId: 'col_hours' },
    { id: 'row_harbour', cells: { col_studio: cell('Harbour'), col_hours: cell('9 to 5') } },
    { id: 'row_south', cells: { col_studio: cell('South'), col_hours: [] } }
  ]
};

/** The Inspector in small, its table kept in state and each step applied by the engine, as the app's store does. */
const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { TableEditor } from ${renderer('panels/TableEditor')};`,
  "import { editTable } from '@engine/table';",
  `const start = ${JSON.stringify(table)};`,
  'const read = (raw) => (Array.isArray(raw) ? raw : raw ? [{ text: String(raw) }] : []);',
  'window.steps = [];',
  'function Panel() {',
  '  const [value, setValue] = useState(start);',
  '  const onTable = async (edit) => {',
  '    window.steps.push(edit);',
  '    try { const next = editTable(value, edit, "Table", read).value; setValue(next); window.table = next; return true; }',
  '    catch (e) { window.refused = e.message; return false; }',
  '  };',
  '  return h("div", { id: "dock-panel-inspect", className: "panel-body insp" },',
  '    h("div", { "data-field": "table", style: { padding: "0 14px" } }, h(TableEditor, { name: "table", schema: { type: "table", label: "Table", default: start }, value, pages: {}, onTable })));',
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
        name: 'table-group-heading',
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

describe.skipIf(!browserInstalled)('group headings in the table editor, in a browser', { timeout: 30_000 }, () => {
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

  /** The open row's fields, by their labels, with what each holds. */
  const fields = (page: Page) =>
    page.evaluate(() =>
      [...(globalThis as any).document.querySelectorAll('[data-row]:not([hidden]) [data-cell-field]')].map((f: any) => [
        f.dataset.cellField,
        f.querySelector('label')?.textContent?.trim(),
        f.querySelector('textarea, input')?.value
      ])
    );

  it('shows a heading’s words first and bold, and opens it to its one field, wherever its words are', async () => {
    const { page, errors, close } = await open();
    try {
      const row = page.locator('tr.table-grid-row').first();
      expect(await row.evaluate((tr: any) => tr.classList.contains('is-group'))).toBe(true);
      // Its words in the first column, the way to them where Find looks for its cell.
      const first = row.locator('td').first();
      expect(await first.textContent()).toBe('North');
      expect(await first.getAttribute('data-cell')).toBe('row_north col_hours');
      expect(await first.locator('.table-grid-text').evaluate((el: any) => (globalThis as any).getComputedStyle(el).fontWeight)).toBe(
        '600'
      );
      expect(await row.locator('td').nth(1).getAttribute('data-cell')).toBeNull();
      await page.getByRole('button', { name: 'Group heading North' }).click();
      expect(await fields(page)).toEqual([['col_hours', 'Group heading', 'North']]);
      expect(await page.getByRole('checkbox', { name: 'Group heading' }).isChecked()).toBe(true);
      // Clicking a value of the closed row opens its field, ready to type in.
      await page.getByRole('button', { name: 'Group heading North' }).click();
      await first.click();
      await expect
        .poll(() => page.evaluate(() => (globalThis as any).document.activeElement?.id ?? ''))
        .toMatch(/cell-row_north-col_hours$/);
      // Its copy opens to its one field, its words' own column, ready to type in.
      await page.getByRole('button', { name: 'Duplicate row North' }).click();
      await expect.poll(() => page.evaluate(() => (globalThis as any).table?.rows?.[1]?.groupColumnId)).toBe('col_hours');
      const copy = await page.evaluate(() => (globalThis as any).table.rows[1].id);
      await expect
        .poll(() => page.evaluate(() => (globalThis as any).document.activeElement?.id ?? ''))
        .toMatch(new RegExp(`cell-${copy}-col_hours$`));
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('makes a row with words in one cell a heading, and an ordinary row again', async () => {
    const { page, errors, close } = await open();
    try {
      await page.getByRole('button', { name: 'South', exact: true }).click();
      expect((await fields(page)).map((f) => f[1])).toEqual(['Studio', 'Hours']);
      const box = page.getByRole('checkbox', { name: 'Group heading' });
      await box.check();
      await expect.poll(() => fields(page)).toEqual([['col_studio', 'Group heading', 'South']]);
      expect(await page.evaluate(() => (globalThis as any).steps.at(-1))).toEqual({
        action: 'setRowKind',
        rowId: 'row_south',
        value: 'heading'
      });
      expect(await page.evaluate(() => (globalThis as any).table.rows[2].groupColumnId)).toBe('col_studio');
      // Still in focus on the same checkbox, which takes it back.
      expect(await box.evaluate((el: any) => el === (globalThis as any).document.activeElement)).toBe(true);
      await box.uncheck();
      await expect.poll(() => fields(page).then((f) => f.map((x) => x[1]))).toEqual(['Studio', 'Hours']);
      expect(await page.evaluate(() => (globalThis as any).table.rows[2].groupColumnId)).toBeUndefined();
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('says why a row with words in several cells can’t be a heading, and takes no step', async () => {
    const { page, errors, close } = await open();
    try {
      await page.getByRole('button', { name: 'Harbour, 9 to 5' }).click();
      const box = page.getByRole('checkbox', { name: 'Group heading' });
      expect(await box.getAttribute('aria-disabled')).toBe('true');
      expect(await box.getAttribute('aria-description')).toContain('clear all but one of its 2 filled cells');
      // Kept focusable and pressable, so its reason can be reached: pressing it does nothing.
      await box.click({ force: true });
      expect(await box.isChecked()).toBe(false);
      expect(await page.evaluate(() => (globalThis as any).steps)).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
});

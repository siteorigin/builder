/**
 * A Google Sheet or CSV link in Connect external source (#4556): the link pasted is saved as the address it is read at,
 * a Test shows the table it read (what separates its cells, the row naming its columns, what each column holds), the
 * ID, title and address are chosen from its columns, the plain ones offered, and every other detail is typed with its
 * columns offered. The real dialog runs in a real browser.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://source-csv.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SourceDialog } from ${renderer('panels/SourceDialog')};`,
  `import { useStore } from ${renderer('store')};`,
  "flushSync(() => useStore.setState({ screen: 'editor', snapshot: { dir: '/projects/site', state: window.__project, revision: 1, workspaceKey: 'w1', conflicts: [], diagnostics: [] } }));",
  // Closing takes the dialog away, as the editor does; __reopen opens a new one, as opening the source's settings again does.
  "const root = createRoot(document.getElementById('root'));",
  'let opened = 0;',
  "const show = () => flushSync(() => root.render(h(SourceDialog, { key: ++opened, collectionId: 'stores', draft: window.__draft, onClose: () => { window.__closed = (window.__closed || 0) + 1; flushSync(() => root.render(null)); } })));",
  'window.__reopen = show;',
  'window.__store = useStore;',
  'show();'
].join('\n');

/** The preload bridge: a Test answers with `window.__results` and a Save with `window.__saves`, one per call, and every other call answers nothing. */
const BRIDGE = `
  window.__results = [];
  window.__saves = [];
  window.__drafts = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'project.testSource' && window.__drafts.push(args[0]), Promise.resolve(path === 'project.sourceSecretNames' ? [] : path === 'project.testSource' ? window.__results.shift() : path === 'project.saveSource' ? window.__saves.shift() : path === 'on' ? () => {} : undefined))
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
        name: 'source-csv',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The source dialog did not bundle');
  return chunk.code;
}

const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd';
const EXPORT = `https://docs.google.com/spreadsheets/d/${ID}/export?format=csv&gid=5`;
const TABLE = {
  delimiter: ',',
  headerRow: 1,
  rows: 24,
  columns: [
    { label: 'Store ID', path: 'Store ID', type: 'text' },
    { label: 'Name', path: 'Name', type: 'text' },
    { label: 'Opens', path: 'Opens', type: 'date' },
    { label: 'Phone.Main', path: 'Phone%2EMain', type: 'text' }
  ]
};
const RAW = [{ 'Store ID': 'S-1', Name: 'Harbour St', Opens: '2026-01-05', 'Phone%2EMain': '555 0100' }];
const noId = {
  ok: false,
  code: 'invalid',
  message: '“Stores source” could not be tested: its records cannot be entries (record 1 has no ID at id).',
  raw: RAW,
  table: TABLE
};
const passed = {
  ok: true,
  raw: RAW,
  records: [],
  total: 24,
  created: 24,
  updated: 0,
  unchanged: 0,
  unpublished: 0,
  removed: 0,
  kept: 0,
  table: TABLE
};
const renamed = {
  ok: false,
  code: 'invalid',
  message: '“Stores source” could not be saved: its records cannot be entries (the sheet has no column Store ID, which its mapping reads).',
  raw: RAW,
  table: { ...TABLE, columns: [{ label: 'Code', path: 'Code', type: 'text' }, ...TABLE.columns.slice(1)] }
};
const unshared = {
  ok: false,
  code: 'sheet-private',
  message:
    '“Stores source” could not be tested: the Google Sheet isn’t shared with everyone who has its link. In Google Sheets, choose Share, set General access to “Anyone with the link” with the Viewer role, then try again.'
};

describe.skipIf(!browserInstalled)('a Google Sheet or CSV link in Connect external source (#4556)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let page: Page;
  let script = '';
  const errors: string[] = [];
  const state = run(createStarterState('blank', 'Test Studio', false), {
    type: 'collection.create',
    collectionId: 'stores',
    name: 'Stores',
    kind: 'structured',
    fields: { phone: { type: 'string', label: 'Phone', default: '' } }
  });
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

  beforeAll(async () => {
    const [bundled, launched] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
    script = bundled;
    browser = launched;
  }, 120_000);
  beforeEach(async () => {
    errors.length = 0;
    await page?.close();
    page = await browser.newPage();
    page.setDefaultTimeout(5_000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__project=${json(state)};${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.getByLabel('Kind of source').selectOption({ label: 'Google Sheet or CSV link' });
  });
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  const answer = (...results: unknown[]) =>
    page.evaluate((r) => ((globalThis as unknown as { __results: unknown[] }).__results = r), results);
  const save = (...results: unknown[]) => page.evaluate((r) => ((globalThis as unknown as { __saves: unknown[] }).__saves = r), results);
  const drafts = () =>
    page.evaluate(() => (globalThis as unknown as { __drafts: Array<{ config: { url?: string }; mapping?: unknown }> }).__drafts);
  const testOnce = async () => {
    await page.getByTestId('source-test').click();
    await expect.poll(() => page.getByTestId('source-test').isEnabled()).toBe(true);
  };
  const link = () => page.getByLabel('Google Sheet or CSV link', { exact: true });

  it('says what is wrong with a link that isn’t one, at its field', async () => {
    await link().fill('http://data.example.org/stores.csv');
    await link().blur();
    expect(await page.locator('.field-error').first().textContent()).toContain('https://');
    await link().fill(`https://docs.google.com/spreadsheets/d/${ID}/edit#gid=5`);
    expect(await page.locator('.field-error').count()).toBe(0);
    expect(errors).toEqual([]);
  });

  it('tests the sheet’s export, shows its table, and offers its columns for each detail', async () => {
    await link().fill(`https://docs.google.com/spreadsheets/d/${ID}/edit#gid=5`);
    await answer(noId, passed);
    await testOnce();
    expect((await drafts())[0].config.url).toBe(EXPORT);
    const sheet = page.getByTestId('source-sheet');
    await expect.poll(() => sheet.isVisible()).toBe(true);
    const text = (await sheet.textContent()) ?? '';
    for (const words of [
      'Cells separated by commas',
      'Column names in row 1',
      '24 rows of entries',
      'Store ID',
      'Dates',
      'read as Phone%2EMain'
    ])
      expect(text).toContain(words);
    // The failure stays said: the plain columns are offered, never chosen behind the author's back.
    expect(await page.getByTestId('source-status').textContent()).toContain('has no ID at id');
    const id = page.getByLabel('ID', { exact: true });
    const title = page.getByLabel('Title', { exact: true });
    expect(await title.inputValue()).toBe('');
    expect(await page.getByTestId('source-sheet-suggested').textContent()).toContain('the title from “Name”');
    await page.getByRole('button', { name: 'Use this column' }).click();
    expect(await title.inputValue()).toBe('Name');
    expect(await page.getByTestId('source-sheet-suggested').count()).toBe(0);
    expect(await id.inputValue()).toBe('');
    expect(await id.locator('option').allTextContents()).toEqual([
      'Not read: the sheet has no id column',
      'Store ID',
      'Name',
      'Opens',
      'Phone.Main'
    ]);
    await id.selectOption({ label: 'Store ID' });
    // Every other detail is typed, its columns offered as it is.
    const phone = page.getByLabel('Phone', { exact: true });
    expect(await phone.evaluate((e: { tagName: string }) => e.tagName)).toBe('INPUT');
    expect(
      await page
        .locator(`datalist#${await phone.getAttribute('list')} option`)
        .evaluateAll((o) => o.map((x) => (x as unknown as { value: string }).value))
    ).toEqual(['Store ID', 'Name', 'Opens', 'Phone%2EMain']);
    await phone.fill(' Phone%2EMain ');
    await testOnce();
    expect((await drafts())[1].mapping).toEqual({ externalId: 'Store ID', title: 'Name', values: { phone: 'Phone%2EMain' } });
    expect(await page.getByTestId('source-status').textContent()).not.toContain('could not be tested');
    expect(await page.getByTestId('source-save').isEnabled()).toBe(true);
    // A choice changed since the Test can't be saved until it is tested.
    await title.selectOption({ label: 'Opens' });
    expect(await page.getByTestId('source-save').isEnabled()).toBe(false);
    await title.selectOption({ label: 'Name' });
    // Save's own Test, on columns renamed since: the table shown is the one it read, not an earlier one.
    await save(renamed);
    await page.getByTestId('source-save').click();
    await expect.poll(async () => (await page.getByTestId('source-status').textContent()) ?? '').toContain('no column Store ID');
    const after = (await page.getByTestId('source-sheet').textContent()) ?? '';
    expect(after).toContain('Code');
    expect(after).not.toContain('From an earlier Test');
    expect(await id.locator('option').allTextContents()).toContain('Store ID (not a column of the sheet)');
    expect(errors).toEqual([]);
  });

  it('tells columns apart whose names differ only by their spaces', async () => {
    await link().fill(EXPORT);
    const spaced = {
      ...TABLE,
      columns: [
        { label: 'Sales Region', path: 'Sales Region', type: 'text' },
        { label: 'Sales  Region', path: 'Sales  Region', type: 'text' },
        { label: 'title', path: 'title', type: 'text' }
      ]
    };
    await answer({ ...noId, table: spaced });
    await testOnce();
    expect(await page.getByLabel('ID', { exact: true }).locator('option').allTextContents()).toEqual([
      'Not read: the sheet has no id column',
      'Sales Region (column 1)',
      'Sales Region (column 2)',
      'title'
    ]);
    expect(errors).toEqual([]);
  });

  it('says how to share a sheet that isn’t shared, and keeps the table an earlier Test read', async () => {
    await link().fill(EXPORT);
    await answer(noId, unshared);
    await testOnce();
    await expect.poll(() => page.getByTestId('source-sheet').isVisible()).toBe(true);
    await testOnce();
    expect(await page.getByTestId('source-status').textContent()).toContain('“Anyone with the link”');
    expect(await page.getByTestId('source-sheet').textContent()).toContain('From an earlier Test');
    // Another link's columns are not this one's.
    await link().fill('https://data.example.org/other.csv');
    expect(await page.getByTestId('source-sheet').count()).toBe(0);
    expect(await page.getByLabel('ID', { exact: true }).evaluate((e: { tagName: string }) => e.tagName)).toBe('INPUT');
    expect(errors).toEqual([]);
  });
});

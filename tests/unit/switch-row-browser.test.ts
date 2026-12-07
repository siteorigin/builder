/**
 * Switch rows in a real browser with every editor stylesheet loaded, as after each panel has been opened (#4059): no
 * panel's styles reach into another's rows, so the title stands over the hint and the info button follows it; and a
 * title with a word wider than its column breaks instead of pushing the button out of sight.
 */
import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const root = resolve('src/renderer/src');
// Written as a run-time renderer path, so PR CI runs this file for any renderer change (scripts/renderer-tests.mjs): any
// stylesheet there can reach a switch row.
const source = (path: string) => JSON.stringify(resolve(`src/renderer/src/${path}`));
// The entry's stylesheet first (it declares the layer order), then every other one.
const sheets = (readdirSync(root, { recursive: true, encoding: 'utf8' }) as string[]).filter(
  (f) => f.endsWith('.css') && !f.startsWith('styles')
);

const SHORT = 'Show site name';
const LONG = 'Apply InternationalCustomerIdentificationNumberValidationForEveryRegion';
const ROWS = [
  { id: 'short', label: SHORT },
  { id: 'short-info', label: SHORT, info: 'More about it.' },
  { id: 'long', label: LONG },
  { id: 'long-info', label: LONG, info: 'More about it.' }
];
// Every length of one unbroken word over three lines' worth, so some last fragment all but fills its line.
const SWEEP = Array.from({ length: 70 }, (_, n) => ({ id: `sweep-${n}`, label: 'n'.repeat(20 + n), info: 'More about it.' }));

const ENTRY = [
  `import ${source('styles/index.css')};`,
  ...sheets.map((f) => `import ${source(f)};`),
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SwitchRow } from ${source('components/ui')};`,
  // The width of the Inspector's fields with its dock at its narrowest.
  `const row = ({ id, label, info }) => h('div', { key: id, id }, h(SwitchRow, { checked: false, onChange() {}, label, info, hint: 'Shown in the header.' }));`,
  // The width of the Inspector's fields with its dock at its narrowest.
  "const column = (key, kids) => h('div', { key, className: 'insp', style: { width: 240 } }, kids);",
  // The short rows are neighbours, as stacked settings are, so a border between two rows shows.
  `const short = ${JSON.stringify(ROWS.slice(0, 2))}.map(({ id, label, info }) => h(SwitchRow, { key: id, id, checked: false, onChange() {}, label, info, hint: 'Shown in the header.' }));`,
  `const rest = ${JSON.stringify([...ROWS.slice(2), ...SWEEP])}.map((r) => column(r.id, row(r)));`,
  "flushSync(() => createRoot(document.getElementById('root')).render([column('short', short), ...rest]));"
].join('\n');

async function bundle(): Promise<{ script: string; styles: string }> {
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
        name: 'switch-rows',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the switch rows did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
interface Row {
  lines: Box[];
  tip: Box | null;
  hint: Box;
  column: Box;
  control: Box;
  padding: string;
  border: string;
}

describe.skipIf(!browserInstalled)('Switch rows with the editor’s stylesheets (#4059)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    const built = await bundle();
    browser = await chromium.launch({ headless: true });
    page = await browser.newPage();
    await page.setContent('<!doctype html><div id="root"></div>');
    await page.addScriptTag({ content: 'window.builder = { platform: "test" };' });
    await page.addStyleTag({ content: built.styles });
    await page.addScriptTag({ content: built.script });
    await page.locator('.switch-row').first().waitFor();
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  /** Where a row's parts sit: its title as one box per line of text, and the column the title and hint share. */
  const measure = (id: string) =>
    page.evaluate<Row>(`(() => {
      const control = document.getElementById(${JSON.stringify(id)});
      const el = control ? (control.matches('.switch') ? control.closest('.switch-row') : control.querySelector('.switch-row')) : null;
      const box = (r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
      const of = (selector) => box(el.querySelector(selector).getBoundingClientRect());
      const text = document.createRange();
      text.selectNodeContents(el.querySelector('.switch-row-title'));
      return {
        lines: [...text.getClientRects()].map(box),
        tip: el.querySelector('.info-tip') ? of('.info-tip') : null,
        hint: of('.field-hint'),
        column: of('.grow'),
        control: of('.switch'),
        padding: getComputedStyle(el.querySelector('label')).padding,
        border: getComputedStyle(el).borderTopWidth
      };
    })()`);
  const follows = (tip: Box, line: Box) => {
    const middle = (tip.top + tip.bottom) / 2;
    return middle > line.top && middle < line.bottom && tip.left >= line.right - 1;
  };

  it('keeps a short title on one line over its hint, with no other panel’s padding or border', async () => {
    for (const id of ['short', 'short-info']) {
      const row = await measure(id);
      expect(row.lines).toHaveLength(1);
      expect(row.hint.top).toBeGreaterThanOrEqual(row.lines[0].bottom - 1);
      expect(row.padding).toBe('0px');
      expect(row.border).toBe('0px');
      if (row.tip) expect(follows(row.tip, row.lines[0])).toBe(true);
    }
  });

  it('breaks a word wider than the column, keeping the title and the info button clear of the switch', async () => {
    for (const id of ['long', 'long-info']) {
      const row = await measure(id);
      expect(row.lines.length).toBeGreaterThan(1);
      for (const line of row.lines) expect(line.right).toBeLessThanOrEqual(row.column.right + 0.5);
      expect(row.column.right).toBeLessThanOrEqual(row.control.left);
      if (row.tip) {
        expect(follows(row.tip, row.lines.at(-1)!)).toBe(true);
        expect(row.tip.right).toBeLessThanOrEqual(row.column.right + 0.5);
      }
    }
  });

  it('never lets the info button leave the title’s column, wherever the title’s last line ends', async () => {
    const astray: string[] = [];
    for (const { id } of SWEEP) {
      const row = await measure(id);
      if (row.tip!.right > row.column.right + 0.5 || !follows(row.tip!, row.lines.at(-1)!)) astray.push(id);
    }
    expect(astray).toEqual([]);
  });
});

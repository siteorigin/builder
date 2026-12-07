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
const source = (path: string) => JSON.stringify(resolve(root, path));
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
  `const rows = ${JSON.stringify([...ROWS, ...SWEEP])}.map(({ id, label, info }) => h('div', { key: id, id, className: 'insp', style: { width: 240 } },`,
  "  h(SwitchRow, { checked: false, onChange() {}, label, info, hint: 'Shown in the header.' })));",
  "flushSync(() => createRoot(document.getElementById('root')).render(rows));"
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

  /** Where a row's parts sit: its title as one box per line of text. */
  const measure = (id: string) =>
    page.evaluate((row) => {
      const el = document.querySelector(`#${row} .switch-row`)!;
      const box = (r: DOMRect) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
      const text = document.createRange();
      text.selectNodeContents(el.querySelector('.switch-row-title')!);
      const tip = el.querySelector('.info-tip');
      return {
        lines: [...text.getClientRects()].map(box),
        tip: tip ? box(tip.getBoundingClientRect()) : null,
        hint: box(el.querySelector('.field-hint')!.getBoundingClientRect()),
        control: box(el.querySelector('.switch')!.getBoundingClientRect()),
        padding: getComputedStyle(el.querySelector('label')!).padding,
        border: getComputedStyle(el).borderTopWidth
      };
    }, id);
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
      for (const line of row.lines) expect(line.right).toBeLessThanOrEqual(row.control.left);
      if (row.tip) {
        expect(follows(row.tip, row.lines.at(-1)!)).toBe(true);
        expect(row.tip.right).toBeLessThanOrEqual(row.control.left);
      }
    }
  });

  it('never lets the info button leave the title’s column, wherever the title’s last line ends', async () => {
    const astray: string[] = [];
    for (const { id } of SWEEP) {
      const row = await measure(id);
      if (row.tip!.right > row.control.left || !follows(row.tip!, row.lines.at(-1)!)) astray.push(id);
    }
    expect(astray).toEqual([]);
  });
});

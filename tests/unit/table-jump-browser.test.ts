/**
 * The Data table under the Inspector's sticky heading. The Columns shortcut lands its target below it (issue #1398):
 * it scrolled the Columns part to the very top of the panel and then focused Add column without scrolling, so in a
 * short window the focused button sat wholly behind the heading. And the table passes underneath it (issue #6770):
 * its own sticky cells and open row stacked above the heading, covering it and taking its clicks.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://table-jump.test';
const css = [
  '@layer tokens, reset, base, primitives, layout, components;',
  ...[...['tokens', 'reset', 'primitives', 'layout'].map((f) => `styles/${f}.css`), 'panels/Inspector.css', 'panels/TableEditor.css'].map(
    (f) => readFileSync(resolve('src/renderer/src', f), 'utf8')
  )
].join('\n');
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const columns = ['Day', 'Central library', 'Riverside room', 'Children’s desk', 'Step-free entry', 'Quiet desks', 'Hearing loop'].map(
  (label, i) => ({ id: `c${i}`, label })
);
/** Enough rows that the grid scrolls in its own frame, which is what offers the shortcut. */
const table = { columns, rows: Array.from({ length: 30 }, (_, i) => ({ id: `r${i}`, cells: { c0: `Day ${i + 1}` } })) };

/** The Inspector in small: its sticky heading over the real table editor. The heading is tall, as one that wraps is, so only an allowance that follows its height clears it. */
const ENTRY = [
  "import { createElement as h, useEffect, useRef } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { TableEditor } from ${renderer('panels/TableEditor')};`,
  `const value = ${JSON.stringify(table)};`,
  'function Panel() {',
  '  const head = useRef(null);',
  // As Header does in Inspector.tsx: the panel allows for the heading's height and the room above a field.
  "  useEffect(() => head.current.parentElement.style.setProperty('--insp-head-h', Math.ceil(head.current.offsetHeight) + 32 + 'px'), []);",
  '  return h("div", { className: "panel-body insp", style: { height: "460px" } },',
  '    h("div", { className: "insp-head insp-sel", ref: head, style: { height: "200px", boxSizing: "border-box" } }, "Data table"),',
  '    h("div", { style: { padding: "0 14px" } }, h(TableEditor, { name: "table", schema: { type: "table", label: "Table", default: value }, value, pages: {}, onTable: async () => true })),',
  '    h("div", { style: { height: "600px" } }));',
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
        name: 'table-jump',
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

describe.skipIf(!browserInstalled)('the Data table under the sticky Inspector heading', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true, executablePath: chromium.executablePath() })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  async function open(width = 340) {
    const context = await browser.newContext({ viewport: { width, height: 480 } });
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
    return { context, page, errors };
  }

  it('focuses Add column in view, with the Columns heading, below the sticky Inspector heading', async () => {
    const { context, page, errors } = await open();
    const jump = page.getByRole('button', { name: 'Go to columns' });
    await jump.focus();
    await page.keyboard.press('Enter');
    const landed = await page.evaluate<{
      focused: string;
      headBottom: number;
      headingTop: number;
      top: number;
      bottom: number;
      panelBottom: number;
      hit: boolean;
    }>(`(() => {
      const add = document.activeElement;
      const box = add.getBoundingClientRect();
      const heading = add.closest('.table-editor-heading')?.querySelector('span');
      return {
        focused: add.textContent.trim(),
        headBottom: document.querySelector('.insp-head').getBoundingClientRect().bottom,
        headingTop: heading?.getBoundingClientRect().top ?? -1,
        top: box.top,
        bottom: box.bottom,
        panelBottom: document.querySelector('.panel-body').getBoundingClientRect().bottom,
        hit: add.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
      };
    })()`);
    expect(landed.focused).toBe('Add column');
    expect(landed.headingTop).toBeGreaterThanOrEqual(landed.headBottom);
    expect(landed.top).toBeGreaterThanOrEqual(landed.headBottom);
    expect(landed.bottom).toBeLessThanOrEqual(landed.panelBottom);
    expect(landed.hit).toBe(true);
    expect(errors).toEqual([]);
    await context.close();
  });

  /** Points across the whole heading that something else is painted over. */
  const covered = (page: Page) =>
    page.evaluate<string[]>(`(() => {
      const head = document.querySelector('.insp-head');
      const box = head.getBoundingClientRect();
      const found = new Set();
      for (let x = box.left + 2; x < box.right - 1; x += 6)
        for (let y = box.top + 2; y < box.bottom - 1; y += 6) {
          const el = document.elementFromPoint(x, y);
          if (!head.contains(el)) found.add(el.tagName.toLowerCase() + '.' + el.className);
        }
      return [...found];
    })()`);
  /** Scrolls the Inspector so that `selector`'s top sits `above` px over the heading's foot. */
  const under = (page: Page, selector: string, above: number) =>
    page.evaluate(`(() => {
      const panel = document.querySelector('.panel-body');
      const head = document.querySelector('.insp-head').getBoundingClientRect();
      panel.scrollTop += document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().top - head.bottom + ${above};
    })()`);

  it('passes its header, collapsed rows and open row under the heading', async () => {
    const { context, page, errors } = await open();
    await expect.poll(() => page.locator('.table-grid-frame.is-wide').count()).toBe(1);
    // The edge shades let the pointer through, so a hit test only finds one painted over the heading once it can't.
    await page.addStyleTag({ content: '.table-grid-frame::before, .table-grid-frame::after { pointer-events: auto !important; }' });
    const at = (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((el) => {
          const box = el.getBoundingClientRect();
          return { left: Math.round(box.left), top: Math.round(box.top) };
        });
    const scrollTable = (left: number, top: number) =>
      page.evaluate<[number, number]>(`(() => {
        const scroll = document.querySelector('.table-grid-scroll');
        scroll.scrollTo(${left}, ${top});
        return [scroll.scrollLeft, scroll.scrollTop];
      })()`);
    // Inside the table, its header, its disclosures and its first column hold their places.
    const pinned = ['.table-grid thead th:nth-child(2)', '.table-grid thead .table-grid-toggle'];
    const places = () => Promise.all(pinned.map(at));
    const held = await places();
    const toggle = await at('.table-grid-row > .table-grid-toggle');
    const cell = await at('.table-grid-row > td:nth-child(2)');
    expect(await scrollTable(120, 100)).toEqual([120, 100]);
    expect(await places()).toEqual(held);
    expect(await at('.table-grid-row > .table-grid-toggle')).toEqual({ left: toggle.left, top: toggle.top - 100 });
    expect(await at('.table-grid-row > td:nth-child(2)')).toEqual({ left: cell.left, top: cell.top - 100 });
    await scrollTable(0, 0);
    for (const sideways of [0, 120]) {
      await page.evaluate(`document.querySelector('.table-grid-scroll').scrollLeft = ${sideways}`);
      for (const above of [20, 100, 180]) {
        await under(page, '.table-grid-frame', above);
        expect(await covered(page)).toEqual([]);
      }
    }
    await page.locator('.table-grid-row .list-editor-head button.title').nth(1).click();
    const field = page.locator('.table-grid-form textarea').first();
    await field.focus();
    for (const above of [20, 100, 180]) {
      await under(page, '.table-grid-form', above);
      expect(await covered(page)).toEqual([]);
    }
    await expect(field.evaluate((el) => el === document.activeElement)).resolves.toBe(true);
    // The open row's fields still hold their place while the table scrolls sideways.
    expect((await scrollTable(120, 0))[0]).toBe(120);
    const before = await at('.table-grid-form textarea');
    expect((await scrollTable(0, 0))[0]).toBe(0);
    expect(await at('.table-grid-form textarea')).toEqual(before);
    expect(errors).toEqual([]);
    await context.close();
  });
});

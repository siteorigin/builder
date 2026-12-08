/**
 * The fiber-safe DOM identity assertions (#4569) on a tree React really rendered, in a real browser. Every element
 * there carries its fiber and props as enumerable `__reactFiber$…` and `__reactProps$…` keys that reach the whole
 * app; `expectSameElement` must fail on two of them at once, in one line, with the page's heap flat.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { calibratedMs } from './helpers/calibrated-ms';

const browserInstalled = existsSync(chromium.executablePath());

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { describeElement, expectSameElement } from ${JSON.stringify(resolve('tests/unit/helpers/dom-identity'))};`,
  // Rows of nested elements with handlers and state, as a long panel list renders.
  'const Row = ({ i }) => h("li", { id: `row-${i}`, className: `row row-${i % 5}`, onClick: () => {} },',
  '  h("span", { className: "label" }, `Row ${i}`),',
  '  h("svg", { className: "icon", viewBox: "0 0 10 10" }, h("path", { d: "M0 0h10v10z" })),',
  '  h("button", { type: "button", className: "action primary" }, "Open"));',
  'const App = ({ rows }) => h("ul", { id: "list" }, Array.from({ length: rows }, (_, i) => h(Row, { key: i, i })));',
  'window.__render = (rows) => flushSync(() => createRoot(document.getElementById("root")).render(h(App, { rows })));',
  'window.__describe = describeElement;',
  'window.__expectSame = expectSameElement;'
].join('\n');

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'dom-identity',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The page did not bundle');
  return chunk.code;
}

type Failure = { rows: number; twin: string; fiberKeys: boolean; message: string; ms: number; heapGrowth: number; descriptions: string[] };

describe.skipIf(!browserInstalled)('expectSameElement on a React-rendered tree, in a browser', () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    const script = await bundle();
    browser = await chromium.launch({
      headless: true,
      executablePath: chromium.executablePath(),
      args: ['--enable-precise-memory-info', '--js-flags=--expose-gc']
    });
    page = await browser.newPage();
    await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>');
    await page.addScriptTag({ content: script });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  });

  it('fails at once, in one line and with a flat heap, on two different rendered elements', async () => {
    const failure = (await page.evaluate(`(() => {
      window.__render(5000);
      const first = document.getElementById('row-0');
      const last = document.getElementById('row-4999');
      const heap = () => (globalThis.gc?.(), performance.memory.usedJSHeapSize);
      // Warm the path first, so what is measured is the failure, not compiling it.
      try { window.__expectSame(first.querySelector('span'), first.querySelector('button'), 'warm-up'); } catch {}
      const before = heap();
      const started = performance.now();
      let message = '';
      try { window.__expectSame(last, first, 'selected row'); } catch (error) { message = error.message; }
      const ms = performance.now() - started;
      const hasFiber = (el) => Object.keys(el).some((key) => key.startsWith('__reactFiber$'));
      // Two rows that describe alike: still two rows.
      let twin = '';
      const copy = first.cloneNode(true);
      document.getElementById('list').append(copy);
      try { window.__expectSame(copy, first, 'row'); } catch (error) { twin = error.message; }
      copy.remove();
      return {
        rows: document.querySelectorAll('#list > li').length,
        fiberKeys: hasFiber(first) && hasFiber(last),
        twin,
        message,
        ms,
        heapGrowth: heap() - before,
        descriptions: [first.querySelector('svg'), first.querySelector('button'), first.querySelector('span').firstChild, document]
          .map(window.__describe)
      };
    })()`)) as Failure;

    // The elements really carry React's fiber keys, as the diff that froze machines found them.
    expect(failure.rows).toBe(5000);
    expect(failure.fiberKeys).toBe(true);
    expect(failure.twin).toBe('Expected the row to be <li#row-0.row.row-0>, but it was <li#row-0.row.row-0>');
    expect(failure.message).toBe('Expected the selected row to be <li#row-0.row.row-0>, but it was <li#row-4999.row.row-4>');
    expect(failure.ms).toBeLessThan(calibratedMs(20));
    expect(failure.heapGrowth).toBeLessThan(1024 * 1024);
    expect(failure.descriptions).toEqual(['<svg.icon>', '<button.action.primary>', '#text "Row 0"', '#document']);
  });
});

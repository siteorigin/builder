/**
 * The Properties tab's layout (#5240), in a real browser: a closed row keeps a clear gap between its type badge and the
 * fact after it, and the sticky head covers the top of the pane so no scrolled row shows above it.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://prop-schema-layout.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const PROPERTIES = Object.fromEntries(
  Array.from({ length: 12 }, (_, i) => [`title${i}`, { type: 'string', label: `Title ${i}`, default: '' }])
);

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import ${renderer('styles/tokens.css')};`,
  `import ${renderer('styles/primitives.css')};`,
  `import ${renderer('panels/PropSchemaEditor.css')};`,
  `import ${renderer('panels/SourceModal.css')};`,
  `import { PropSchemaEditor, rowsFromProperties } from ${renderer('panels/PropSchemaEditor')};`,
  'const Host = () => {',
  `  const [rows, setRows] = useState(() => rowsFromProperties(${JSON.stringify(PROPERTIES)}));`,
  "  return h('div', { className: 'code-props', style: { height: '260px', display: 'block' } }, h(PropSchemaEditor, { rows, onChange: setRows }));",
  '};',
  "createRoot(document.getElementById('root')).render(h(Host));"
].join('\n');

async function bundle(): Promise<{ script: string; style: string }> {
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
        name: 'prop-schema-layout',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the Properties tab did not bundle');
  const css = files.find((o) => o.type === 'asset' && o.fileName.endsWith('.css'));
  return { script: chunk.code, style: css && css.type === 'asset' ? String(css.source) : '' };
}

describe.skipIf(!browserInstalled)('the Properties tab’s layout (#5240)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    const [built, launched] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
    browser = launched;
    page = await browser.newPage({ viewport: { width: 900, height: 900 } });
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.style });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script src="/app.js"></script>'
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('.schema-editor').waitFor();
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  it('keeps a clear gap between a closed row’s type badge and the fact after it', async () => {
    // The fact's own text (a range leaves out the spacer drawn before it) against the badge's right edge.
    const gap = (await page.evaluate(`(() => {
      const lead = document.querySelector('.schema-sum-lead');
      const range = document.createRange();
      range.selectNodeContents(lead.nextElementSibling);
      return range.getBoundingClientRect().left - lead.getBoundingClientRect().right;
    })()`)) as number;
    expect(gap).toBeGreaterThanOrEqual(8);
    expect(gap).toBeLessThanOrEqual(10);
  });

  it('sticks the head flush with the top of the pane, with no scrolled row above it', async () => {
    const { scrolled, paneTop, headTop, topRow } = (await page.evaluate(`(async () => {
      const el = document.querySelector('.code-props');
      el.scrollTop = 200;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const pane = el.getBoundingClientRect();
      const head = document.querySelector('.schema-head');
      // Every point along the pane's first pixel row belongs to the head, not a scrolled card.
      const topRow = [0.1, 0.3, 0.5, 0.7, 0.9].map((f) => {
        const hit = document.elementFromPoint(pane.left + pane.width * f, pane.top + 0.5);
        return !!hit && head.contains(hit);
      });
      return { scrolled: el.scrollTop, paneTop: pane.top, headTop: head.getBoundingClientRect().top, topRow };
    })()`)) as { scrolled: number; paneTop: number; headTop: number; topRow: boolean[] };
    expect(scrolled).toBeGreaterThan(0);
    // Flush with the pane, not tucked 4px above it where its own top is clipped away.
    expect(Math.abs(headTop - paneTop)).toBeLessThan(0.5);
    expect(topRow).toEqual([true, true, true, true, true]);
  });
});

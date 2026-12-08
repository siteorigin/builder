/**
 * A choice in the Style panel whose stored value is not text (a hand-edited document, #4525): the panel still draws,
 * shows what is stored and lets it be replaced. The editor's bridge is faked.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium } from 'playwright';
import { build, type Rolldown } from 'vite';
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://choice-value.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { StyleControls } from ${renderer('panels/StyleControls')};`,
  "import { registerPacks } from '@catalogue/index';",
  'registerPacks([window.__theme]);',
  'window.sets = [];',
  "createRoot(document.getElementById('root')).render(",
  '  h(StyleControls, {',
  '    styles: { base: { truncate: { toString: null } } },',
  '    inherited: undefined,',
  "    allowed: ['truncate'],",
  '    tokens: window.__theme.tokens,',
  '    onSet: (prop, value) => window.sets.push([prop, value])',
  '  })',
  ');'
].join('\n');

const BRIDGE = `
  const any = () => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any()),
    apply: () => any()
  });
  window.builder = any();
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
        name: 'choice-value',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('StyleControls did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('A choice holding something other than text (#4525)', { timeout: 180_000 }, () => {
  it('is drawn and can be replaced', async () => {
    const theme = JSON.stringify(findTheme(createStarterState('business', 'Choice', false).site.themeId)).replace(/</g, '\\u003c');
    const [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route(`${SITE}/**`, (route) =>
        new URL(route.request().url()).pathname === '/app.js'
          ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
          : route.fulfill({
              contentType: 'text/html; charset=utf-8',
              body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__theme = ${theme};</script><script src="/app.js"></script>`
            })
      );
      await page.goto(`${SITE}/`);
      await page.waitForLoadState('load');
      expect(errors).toEqual([]);
      const choice = page.locator('select.style-pick');
      await choice.waitFor({ state: 'attached' });
      expect(await choice.inputValue()).toBe('{"toString":null}');
      await choice.selectOption('ellipsis', { force: true });
      expect(await page.evaluate('window.sets')).toEqual([['truncate', 'ellipsis']]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });
});

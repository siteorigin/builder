/**
 * Text columns in a real browser (#4526): the inspector keeps Multi-column closed until it is wanted, says when a box
 * cannot flow, and the generated stylesheet really sets text in columns with a heading across them. The editor's bridge
 * is faked.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import type { ElementNode, TextNode } from '@shared/types';
import { generateSiteCss } from '@generator/index';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://multicol.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { StyleControls } from ${renderer('panels/StyleControls')};`,
  `import { useStore } from ${renderer('store')};`,
  "import { registerPacks } from '@catalogue/index';",
  'registerPacks([window.__theme]);',
  "useStore.setState({ snapshot: { workspaceKey: 'opening-1', revision: 1, state: window.__project } });",
  "const allowed = ['layout', 'gap', 'columnGap', 'columnCount', 'columnWidth', 'columnRuleStyle', 'columnRuleWidth', 'columnRuleColor', 'paddingBlock', 'background'];",
  'function Host() {',
  '  const [styles, setStyles] = useState(window.__styles ?? {});',
  '  const onSet = (prop, value) => {',
  '    setStyles((s) => { const base = { ...(s.base ?? {}) }; if (value === null) delete base[prop]; else base[prop] = value; window.styles = { ...s, base }; return window.styles; });',
  '  };',
  '  return h(StyleControls, { styles, inherited: undefined, allowed, tokens: window.__theme.tokens, onSet, stacksInCode: window.__stacks });',
  '}',
  "createRoot(document.getElementById('root')).render(h(Host));"
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.calls = [];
  let held = null;
  window.hold = () => { let r; held = new Promise((x) => (r = x)); window.release = r; };
  const project = {
    addLibraryFont: async (ref, opening) => {
      window.calls.push([ref, opening]);
      if (held) await held;
      return { ok: true, family: 'Library ' + ref.id, stack: "'Library " + ref.id + "', system-ui, sans-serif", assetIds: ['a_lib'] };
    },
    fontLibraryPreview: async () => ({ ok: false, message: 'offline' })
  };
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? new Proxy(project, { get: (t, k) => (k in t ? t[k] : any('project.' + String(k))) }) : any(String(key))) });
  // Escape the editor itself would read, as leaving the selection.
  window.escapes = 0;
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.escapes++; });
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
        name: 'multicol',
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

describe.skipIf(!browserInstalled)('Multi-column text (#4526)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Columns', false);
  const project = JSON.stringify(state).replace(/</g, '\\u003c');
  const theme = JSON.stringify(findTheme(state.site.themeId)).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__theme = ${theme}; window.__project = ${project};</script><script src="/app.js"></script>`
          })
    );
  });
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  const open = async (set: { styles?: object; stacks?: boolean } = {}) => {
    await page.addInitScript(`window.__styles = ${JSON.stringify(set.styles ?? {})}; window.__stacks = ${!!set.stacks};`);
    await page.goto(`${SITE}/`);
    await page.locator('[data-group="multicol"]').waitFor();
  };
  const multicol = () => page.locator('[data-group="multicol"]');
  const rows = () =>
    page.evaluate<string[]>("[...document.querySelectorAll('[data-group=multicol] [data-prop]')].map((e) => e.getAttribute('data-prop'))");

  it('stays closed until opened, and lists Column gap with the text columns of a box that flows', async () => {
    await open();
    expect(await rows()).toEqual([]);
    await multicol()
      .getByRole('button', { name: /Multi-column/ })
      .click();
    expect(await rows()).toEqual(
      expect.arrayContaining(['columnGap', 'columnCount', 'columnWidth', 'columnRuleStyle', 'columnRuleWidth', 'columnRuleColor'])
    );
    expect(await multicol().textContent()).not.toContain('set to Flow');
  });

  it('says a stacked box needs Flow, and a rule needs a style', async () => {
    await open({ styles: { base: { layout: 'stack', columnCount: '2', columnRuleWidth: '2px' } } });
    expect(await page.locator('[data-prop="columnCount"]').textContent()).toContain('set to Flow');
    expect(await page.locator('[data-prop="columnRuleWidth"]').textContent()).toContain('Draws once Column rule is set');
    expect(await rows()).not.toContain('columnGap');
  });

  it('says the same of a box its component’s code stacks, until Flow is chosen', async () => {
    await open({ styles: { base: { columnCount: '2' } }, stacks: true });
    expect(await page.locator('[data-prop="columnCount"]').textContent()).toContain('set to Flow');
    await page.locator('[data-prop="layout"] select').selectOption('block');
    await expect.poll(() => page.locator('[data-prop="columnCount"]').textContent()).not.toContain('set to Flow');
  });

  it('does not ask for Flow where only one size stacks the box', async () => {
    await open({ styles: { base: { columnCount: '2' }, phone: { layout: 'stack' } } });
    expect(await page.locator('[data-prop="columnCount"]').textContent()).not.toContain('set to Flow');
  });

  it('flows text into columns on desktop, one on a phone, with a heading across them', async () => {
    const s = createStarterState('business', 'Flow', false);
    const home = s.pages[s.site.homePageId];
    home.nodes.n_box = {
      id: 'n_box',
      kind: 'element',
      tag: 'div',
      children: ['n_heading'],
      styles: { base: { columnCount: '3', columnGap: '40px', columnRuleStyle: 'solid' }, phone: { columnCount: '1' } }
    } as ElementNode;
    home.nodes.n_heading = {
      id: 'n_heading',
      kind: 'text',
      tag: 'h2',
      text: 'Across',
      styles: { base: { multicolSpan: 'all' } }
    } as TextNode;
    home.rootIds.push('n_box');
    const css = generateSiteCss(s);
    const classOf = (decl: string) => {
      const m = new RegExp(`\\.(so-[\\w-]+)[^{}]*\\{[^{}]*${decl}`).exec(css);
      if (!m) throw new Error(`No rule writes ${decl}`);
      return m[1];
    };
    const words = 'Long form editorial text keeps flowing. '.repeat(60);
    const flow = await browser.newPage();
    try {
      await flow.setContent(
        `<style>${css}\nbody { margin: 0; }</style><div id="box" class="${classOf('column-count: 3')}"><p id="a">${words}</p><h2 id="h" class="${classOf('column-span: all')}">Across</h2><p>${words}</p></div>`
      );
      const measure = () =>
        flow.evaluate<{ columns: number; box: number; heading: number; gap: string }>(`(() => {
          const box = document.getElementById('box');
          const range = document.createRange();
          range.selectNodeContents(document.getElementById('a'));
          return {
            columns: new Set([...range.getClientRects()].map((r) => Math.round(r.left))).size,
            box: Math.round(box.getBoundingClientRect().width),
            heading: Math.round(document.getElementById('h').getBoundingClientRect().width),
            gap: getComputedStyle(box).columnGap
          };
        })()`);
      await flow.setViewportSize({ width: 1200, height: 800 });
      const desktop = await measure();
      expect(desktop).toMatchObject({ columns: 3, gap: '40px' });
      expect(desktop.heading).toBe(desktop.box);
      await flow.setViewportSize({ width: 390, height: 800 });
      expect((await measure()).columns).toBe(1);
    } finally {
      await flow.close();
    }
  });
});

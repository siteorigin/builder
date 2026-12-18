/**
 * Per-corner radius in a real browser (#4521): the corners sit under Corner radius, each shows the radius it takes
 * until it has its own, and resetting one leaves the others. The editor's bridge is faked.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://radius-corners.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { StyleControls } from ${renderer('panels/StyleControls')};`,
  `import { useStore } from ${renderer('store')};`,
  "import { registerPacks } from '@catalogue/index';",
  'registerPacks([window.__theme]);',
  "useStore.setState({ snapshot: { workspaceKey: 'opening-1', revision: 1, state: window.__project } });",
  "const allowed = ['radius', 'radiusStartStart', 'radiusStartEnd', 'radiusEndStart', 'radiusEndEnd'];",
  'function Host() {',
  '  const [styles, setStyles] = useState(window.__styles ?? {});',
  '  const onSet = (prop, value) => {',
  '    setStyles((s) => { const base = { ...(s.base ?? {}) }; if (value === null) delete base[prop]; else base[prop] = value; window.styles = { ...s, base }; return window.styles; });',
  '  };',
  '  return h(StyleControls, { styles, inherited: window.__inherited, allowed, tokens: window.__theme.tokens, onSet });',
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
        name: 'radius-corners',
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

describe.skipIf(!browserInstalled)('Per-corner radius (#4521)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Corners', false);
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

  const open = async (set: { styles?: object; inherited?: object }) => {
    await page.addInitScript(
      `window.__styles = ${JSON.stringify(set.styles ?? {})}; window.__inherited = ${JSON.stringify(set.inherited)};`
    );
    await page.goto(`${SITE}/`);
    await page.locator('[data-prop="radius"]').waitFor();
  };
  /** What a corner's field shows while it has no value of its own: its placeholder, the radius in use. */
  const showing = (prop: string) =>
    page.evaluate<string | null>(`(() => {
      const control = document.querySelector('[data-prop="${prop}"] .style-control');
      return control?.querySelector('input')?.placeholder || control?.querySelector('.cm-placeholder')?.textContent || null;
    })()`);
  /** The line under Corner radius saying which corners follow it, which lists them (#6836). */
  const summary = () => page.locator('[data-pair="radius"]');
  const listCorners = async () => {
    if ((await summary().getAttribute('aria-expanded')) === 'false') await summary().click();
  };
  const rows = () => page.evaluate<string[]>("[...document.querySelectorAll('[data-prop]')].map((e) => e.getAttribute('data-prop'))");

  it('lists the corners under Corner radius, each showing the radius in use', async () => {
    await open({ styles: { base: { radius: '12px', radiusStartEnd: '2px', radiusEndEnd: '0' } } });
    // The corners with their own value are listed; those that follow Corner radius are behind the line that says so.
    expect(await rows()).toEqual(['radius', 'radiusStartEnd', 'radiusEndEnd']);
    expect((await summary().textContent())?.replace(/\u00a0/g, ' ')).toBe('Top left and bottom left follow Corner radius');
    await listCorners();
    expect(await rows()).toEqual(['radius', 'radiusStartStart', 'radiusStartEnd', 'radiusEndStart', 'radiusEndEnd']);
    expect(await page.locator('[data-prop="radiusStartStart"] .style-label').textContent()).toBe('Top left');
    expect(await showing('radiusStartStart')).toBe('12px');
    await page.getByRole('button', { name: 'Reset Top right corner to 12px from Corner radius' }).click();
    await expect.poll(() => page.evaluate('window.styles.base')).toEqual({ radius: '12px', radiusEndEnd: '0' });
    expect(await showing('radiusStartEnd')).toBe('12px');
  });

  it('shows the radius from the design where nothing is set here', async () => {
    await open({ inherited: { base: { radius: '6px', radiusEndStart: '1px' }, phone: { radius: '6px', radiusEndStart: '1px' } } });
    await listCorners();
    expect(await showing('radiusStartStart')).toBe('6px');
    expect(await showing('radiusEndStart')).toBe('1px');
  });
});

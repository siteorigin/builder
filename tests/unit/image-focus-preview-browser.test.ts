/**
 * A picture's Image focus in the Inspector's Style section tells the canvas each point as it is dragged or stepped,
 * before its save (#6935), in a real browser with the real StyleControls. The editor's bridge is faked.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://image-focus.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const PICTURE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="teal"/></svg>')}`;
const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { StyleControls } from ${renderer('panels/StyleControls')};`,
  `import { useStore } from ${renderer('store')};`,
  "import { registerPacks } from '@catalogue/index';",
  'registerPacks([window.__theme]);',
  "useStore.setState({ snapshot: { workspaceKey: 'opening-1', revision: 1, state: window.__project } });",
  'window.previews = [];',
  'window.log = [];',
  'window.sets = [];',
  `const image = { src: ${JSON.stringify(PICTURE)}, width: 40, height: 30, below: [] };`,
  "createRoot(document.getElementById('root')).render(h(StyleControls, { styles: { base: { aspectRatio: '1 / 1' } }, allowed: ['aspectRatio', 'objectPosition'], tokens: window.__theme.tokens, image,",
  '  onSet: (prop, value) => { window.sets.push([prop, value]); window.log.push("save"); return window.holdSaves ? new Promise((r) => (window.release = r)) : Promise.resolve({ revision: 2 }); },',
  '  onPreview: (prop, value) => { window.previews.push([prop, value]); window.log.push(value); } }));'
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
        name: 'image-focus',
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

describe.skipIf(!browserInstalled)('Image focus shown before its save (#6935)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Focus', false);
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
            body: `<!doctype html><meta charset="utf-8"><style>.focus-pad{width:200px}.focus-pad img{width:100%;height:100%}</style><body><div id="root"></div><script>${BRIDGE}window.__theme = ${theme}; window.__project = ${project};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('.focus-pad.is-cropped').waitFor();
  });
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  const previews = () => page.evaluate<Array<[string, string | null]>>('window.previews');
  const sets = () => page.evaluate<Array<[string, string]>>('window.sets');
  const drag = async () => {
    const box = (await page.locator('.focus-pad').boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.6);
    await page.mouse.down();
  };

  it('shows the point as it is dragged, and saves once on release', async () => {
    await drag();
    expect((await previews()).at(-1)).toEqual(['objectPosition', expect.stringMatching(/^\d/)]);
    const box = (await page.locator('.focus-pad').boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.2);
    expect((await previews()).at(-1)).toEqual(['objectPosition', '80% 20%']);
    expect(await sets()).toEqual([]);
    await page.mouse.up();
    await expect.poll(sets).toEqual([['objectPosition', '80% 20%']]);
  });

  it('takes the point off on Escape, saving nothing', async () => {
    await drag();
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect((await previews()).at(-1)).toEqual(['objectPosition', null]);
    expect(await sets()).toEqual([]);
  });

  it('shows an arrow key’s step', async () => {
    await page.getByLabel('Image focus across, percent from the left').press('ArrowUp');
    expect(await previews()).toContainEqual(['objectPosition', '51% 50%']);
  });

  it('keeps showing the point being dragged as a change that waited is sent', async () => {
    await page.evaluate('window.holdSaves = true');
    const across = page.getByLabel('Image focus across, percent from the left');
    await across.press('ArrowUp');
    await across.press('ArrowUp');
    await drag();
    await page.evaluate('window.release({ revision: 2 })');
    await expect.poll(sets).toHaveLength(2);
    // The point dragged is shown again after the save that went out over it.
    expect((await page.evaluate<string[]>('window.log')).slice(-2)).toEqual(['save', '30% 60%']);
  });
});

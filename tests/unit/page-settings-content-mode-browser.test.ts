/**
 * A page's settings in Content mode (#5243), in a real browser: how the site is arranged is protected, so the page's
 * address shows locked and saying why, and neither Inside nor Keep as draft is offered; its title still changes. With
 * the design unlocked all three are there.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { ProjectState } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://page-settings-content.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PageSettings } from ${renderer('panels/inspector/page-settings')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', pageId: window.__pageId, snapshot: { state, dir: '/sites/one', revision: 1, workspaceKey: 'w1', readOnly: null, conflicts: [], recentExports: [], diagnostics: [] } }));",
  'function App() {',
  '  const s = useStore((x) => x.snapshot.state);',
  "  return h('div', { style: { width: '320px' } }, h(PageSettings, { page: s.pages[window.__pageId], state: s }));",
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(App)));",
  'window.store = useStore;'
].join('\n');

/** The preload bridge: every call answers nothing; an edit is recorded and answered as made. */
const BRIDGE = `
  window.edits = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path !== 'project.apply') return any('');
      window.edits.push(args[0].operations);
      return Promise.resolve({ ok: true, revision: 2, results: [{}] });
    }
  });
  window.builder = any('');
`;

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
        name: 'page-settings-content',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('Page settings did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

/** A site with About at the top level, in Content mode or not. */
function site(content: boolean): ProjectState {
  const start = createStarterState('blank', 'Gardens', false);
  const state = applyOperations(start, [{ type: 'page.create', pageId: 'pg_about', title: 'About', route: '/about/' }]).state;
  return content ? { ...state, manifest: { ...state.manifest, editingMode: 'content' } } : state;
}

describe.skipIf(!browserInstalled)('Page settings in Content mode (#5243)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[] = [];

  beforeAll(async () => {
    [built] = await Promise.all([bundle(), chromium.launch({ headless: true }).then((b) => (browser = b))]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.close();
    expect(errors).toEqual([]);
  });

  async function open(content: boolean): Promise<Page> {
    errors = [];
    page = await browser.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/`, (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><style>${built.styles}</style><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(site(content))}; window.__packs = ${json(listThemes())}; window.__pageId = 'pg_about';</script><script>${built.script}</script></body>`
      })
    );
    await page.goto(`${SITE}/`);
    await page.getByRole('textbox', { name: 'Page address' }).waitFor();
    return page;
  }

  const address = () => page.getByRole('textbox', { name: 'Page address' });
  const inside = () => page.getByRole('button', { name: /^Inside page:/ });
  const draftSwitch = () => page.locator('#page-draft');

  it('offers the address, Inside and Keep as draft with the design unlocked', async () => {
    await open(false);
    expect(await address().getAttribute('readonly')).toBeNull();
    expect(await inside().count()).toBe(1);
    expect(await draftSwitch().count()).toBe(1);
    expect(await page.getByRole('button', { name: /Site styles/ }).count()).toBe(1);
  });

  it('locks the address and leaves out Inside and Keep as draft, and still saves a new title', async () => {
    await open(true);
    expect(await address().getAttribute('readonly')).not.toBeNull();
    expect(await page.locator('.panel-body').textContent()).toContain('A page’s address is part of how the site is arranged.');
    expect(await inside().count()).toBe(0);
    expect(await draftSwitch().count()).toBe(0);
    expect(await page.getByRole('button', { name: /Site styles/ }).count()).toBe(0);
    const title = page.locator('[data-seo-field="pageTitle"]').getByRole('textbox');
    await title.fill('Our story');
    await title.press('Enter');
    await expect
      .poll(() => page.evaluate<unknown[][]>('window.edits'))
      .toEqual([[expect.objectContaining({ type: 'page.update', pageId: 'pg_about', title: 'Our story' })]]);
  });
});

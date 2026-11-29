/**
 * The command menu finds what the editor calls things (#1809): History's Saved versions by "Saved versions", "Restore
 * version" or "Snapshots", and Share, Redirects and Client review pages by their own names. Each search is typed into the
 * real menu, and Enter on its first result opens the place it names.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://command-menu-search.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { ExportModal } from ${renderer('panels/ExportModal')};`,
  `import { CommandMenu } from ${renderer('panels/CommandMenu')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', modal: { kind: 'cmdk' }, keptSamples: [], snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } }));",
  // The test reads the store, and opens the menu again for the next search.
  'window.__store = () => { const s = useStore.getState(); return { modal: s.modal, shareOpen: s.shareOpen, rightTab: s.rightTab, dockOpen: s.dockOpen }; };',
  "window.__reopen = () => flushSync(() => useStore.setState({ modal: { kind: 'cmdk' }, shareOpen: false, rightTab: 'inspect' }));",
  "function Modals() { const kind = useStore((s) => s.modal?.kind); return kind === 'export' ? h(ExportModal) : kind === 'cmdk' ? h(CommandMenu) : null; }",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Modals)));"
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.builder = any('');
`;

async function bundle(): Promise<{ script: string; styles: string }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [{ name: 'command-menu-search', enforce: 'pre', resolveId: (id) => (id === '\0entry' ? id : null), load: (id) => (id === '\0entry' ? ENTRY : null) }],
    build: { write: false, minify: false, cssCodeSplit: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the menu did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

type Seen = { modal: { kind: string; tab?: string; section?: string } | null; shareOpen: boolean; rightTab: string; dockOpen: boolean };

describe.skipIf(!browserInstalled)('Command menu search (#1809)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  const errors: string[] = [];
  const project = JSON.stringify(createStarterState('blank', 'Test Studio', false)).replace(/</g, '\\u003c');
  const packs = JSON.stringify(listThemes()).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built] = await Promise.all([bundle(), chromium.launch({ headless: true }).then((b) => (browser = b))]);
    page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })).newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project}; window.__packs = ${packs};</script><script src="/app.js"></script>` });
    });
    await page.goto(`${SITE}/`);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  /** Types the search into a freshly opened menu, presses Enter on its first result, and returns what the store then holds. */
  async function pick(query: string): Promise<Seen> {
    await page.evaluate('window.__reopen()');
    const box = page.getByRole('combobox', { name: 'Search pages, sections, content and commands' });
    await box.fill(query);
    await expect.poll(() => page.locator('[role="option"]').count()).toBeGreaterThan(0);
    await page.keyboard.press('Enter');
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50))))');
    return (await page.evaluate('window.__store()')) as Seen;
  }

  it.each(['Saved versions', 'Restore', 'Restore version', 'Snapshots'])('"%s" opens History at Saved versions', async (query) => {
    expect((await pick(query)).modal).toEqual({ kind: 'history', tab: 'versions' });
    expect(errors).toEqual([]);
  });

  it.each(['Share', 'Live session'])('"%s" opens the Share popover', async (query) => {
    const seen = await pick(query);
    expect(seen.modal).toBeNull();
    expect(seen.shareOpen).toBe(true);
    expect(errors).toEqual([]);
  });

  it('"Redirects" opens Site styles', async () => {
    const seen = await pick('Redirects');
    expect(seen.modal).toBeNull();
    expect(seen.rightTab).toBe('styles');
    expect(seen.dockOpen).toBe(true);
    expect(errors).toEqual([]);
  });

  it('"Client review" opens Export with Client review pages unfolded and focused', async () => {
    expect((await pick('Client review')).modal).toEqual({ kind: 'export', section: 'review' });
    const toggle = page.locator('.client-review-toggle');
    await expect.poll(() => toggle.getAttribute('aria-expanded')).toBe('true');
    await expect.poll(() => page.evaluate('document.activeElement?.classList.contains("client-review-toggle")')).toBe(true);
    expect(errors).toEqual([]);
  });

  it('Export opened as usual keeps Client review pages folded', async () => {
    await page.evaluate('window.__reopen()');
    await page.getByRole('combobox', { name: 'Search pages, sections, content and commands' }).fill('export or publish');
    await expect.poll(() => page.locator('[role="option"][aria-selected="true"]').textContent()).toContain('Export or publish your website');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.locator('.client-review-toggle').getAttribute('aria-expanded')).toBe('false');
    expect(errors).toEqual([]);
  });
});

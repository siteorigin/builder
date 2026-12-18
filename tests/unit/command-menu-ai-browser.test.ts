/**
 * AI commands in the editor’s Command menu, including searches for branches and drafts. Enter on a local
 * command opens its control without offering the query as an edit or replacing an unsent message.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { bundledWorkers, workerUrlBase } from './helpers/bundled-workers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://command-menu-ai.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { ExportModal } from ${renderer('panels/ExportModal')};`,
  `import { CommandMenu } from ${renderer('panels/CommandMenu')};`,
  `import { ShareControl } from ${renderer('panels/SharePopover')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', modal: { kind: 'cmdk' }, dockOpen: false, conversation: { id: 'c1', messages: [] }, runStatus: null, keptSamples: [], snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } }));",
  // The test reads the store, and opens the menu again for the next search.
  'window.__store = () => { const s = useStore.getState(); return { modal: s.modal, rightTab: s.rightTab, dockOpen: s.dockOpen, aiOpen: s.aiOpen, chatMode: s.chatMode, chatCommand: s.chatCommand && s.chatCommand.kind, scope: s.chatContextEnabled.scope, draft: s.chatDrafts.c1 ?? null }; };',
  'window.__ai = (enabled) => flushSync(() => useStore.setState({ settings: { ai: { enabled } } }));',
  "window.__reopen = () => flushSync(() => useStore.setState({ modal: { kind: 'cmdk' }, shareOpen: false, rightTab: 'inspect', dockOpen: false, aiOpen: false, chatMode: 'edit', chatCommand: null, chatDrafts: {} }));",
  // The project open again under another key, which mounts Export's Client review afresh.
  "window.__rekey = () => flushSync(() => useStore.setState((s) => ({ snapshot: { ...s.snapshot, workspaceKey: 'w2' } })));",
  // The sections asked to open (Site styles' own sections take the request; it is not drawn here).
  'window.__sections = [];',
  "window.addEventListener('inspector-open-section', (e) => void window.__sections.push(e.detail));",
  "function Modals() { const kind = useStore((s) => s.modal?.kind); return kind === 'export' ? h(ExportModal) : kind === 'cmdk' ? h(CommandMenu) : null; }",
  // The toolbar's Share button, at its compact size, with the popover it opens.
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h(ShareControl, { compact: true }), h(Modals))));"
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.builder = any('');
`;

async function bundle(): Promise<{ script: string; styles: string; workers: Record<string, string> }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"', ...workerUrlBase(SITE) },
    plugins: [
      {
        name: 'command-menu-ai',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the menu did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles, workers: bundledWorkers(files) };
}

type Seen = {
  modal: { kind: string } | null;
  rightTab: string;
  dockOpen: boolean;
  aiOpen: boolean;
  chatMode: string;
  chatCommand: string | null;
  scope: string;
  draft: string | null;
};

describe.skipIf(!browserInstalled)('Command menu AI actions (#2057)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string; workers: Record<string, string> };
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
      if (Object.hasOwn(built.workers, path))
        return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.workers[path] });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project}; window.__packs = ${packs};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  async function type(query: string) {
    await page.evaluate('window.__reopen()');
    await page.getByRole('combobox', { name: 'Search pages, sections, content and commands' }).fill(query);
    await expect.poll(() => page.locator('[role="option"]').count()).toBeGreaterThan(0);
  }
  const settle = () => page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50))))');
  const seen = async () => (await page.evaluate('window.__store()')) as Seen;

  it('lists the conversation commands under AI', async () => {
    await type('conversation');
    for (const name of ['New AI conversation', 'Find, rename or delete AI conversations…'])
      await expect.poll(() => page.getByRole('option', { name: new RegExp(name.replace(/[…]/g, '')) }).isVisible()).toBe(true);
  });

  it('New AI conversation asks the chat for a fresh conversation', async () => {
    await type('New AI conversation');
    await page.keyboard.press('Enter');
    // Enter waits for the site's search to answer before it runs the row, so the state is read once it has.
    await expect.poll(async () => seen()).toMatchObject({ modal: null, aiOpen: true, rightTab: 'inspect', chatCommand: 'new' });
  });

  it('finds branches, drafts, comparisons and the guide without handing the search to a model', async () => {
    for (const [query, kind] of [
      ['branch', 'chats'],
      ['new branch', 'chats'],
      ['switch chat', 'chats'],
      ['chat drafts', 'chats'],
      ['chat guide', 'guide'],
      ['compare designs', 'compare'],
      ['design variations', 'compare'],
      ['chat history', 'manage']
    ]) {
      await type(query);
      await page.keyboard.press('Enter');
      await settle();
      expect(await seen(), query).toMatchObject({ modal: null, aiOpen: true, chatCommand: kind, draft: null });
    }
    expect(errors).toEqual([]);
  });

  it('Ask AI a question switches to Ask, and Edit whole site with AI to Edit on the whole site', async () => {
    await type('Ask AI a question');
    await page.keyboard.press('Enter');
    await settle();
    expect(await seen()).toMatchObject({ aiOpen: true, rightTab: 'inspect', chatMode: 'ask' });
    await type('Edit whole site');
    await page.keyboard.press('Enter');
    await settle();
    expect(await seen()).toMatchObject({ aiOpen: true, chatMode: 'edit', scope: 'site' });
  });

  it('offers typed text that matches nothing to the AI as a change or a question', async () => {
    await type('Make all buttons pill-shaped');
    await expect.poll(() => page.getByRole('option', { name: /Edit with AI: “Make all buttons pill-shaped”/ }).isVisible()).toBe(true);
    await expect.poll(() => page.getByRole('option', { name: /Ask AI: “Make all buttons pill-shaped”/ }).isVisible()).toBe(true);
    await page.getByRole('option', { name: /Edit with AI:/ }).click();
    await expect.poll(async () => (await seen()).draft).toBe('Make all buttons pill-shaped');
    expect(await seen()).toMatchObject({ modal: null, aiOpen: true, chatMode: 'edit', scope: 'site' });
    await type('Where do I edit the favicon?');
    await page.getByRole('option', { name: /Ask AI:/ }).click();
    await expect.poll(async () => (await seen()).draft).toBe('Where do I edit the favicon?');
    expect((await seen()).chatMode).toBe('ask');
    expect(errors).toEqual([]);
  });

  it('hides chat navigation with AI features off and leaves the way back through Settings', async () => {
    await page.evaluate('window.__ai(false); window.__reopen()');
    const search = page.getByRole('combobox', { name: 'Search pages, sections, content and commands' });
    for (const query of ['chat guide', 'switch chat', 'compare designs']) {
      await search.fill(query);
      await settle();
      expect(await page.getByRole('option', { name: /AI chat guide|Switch AI chats|Compare AI designs/ }).count()).toBe(0);
    }
    // The manual needs no AI, so "help" still finds it (#6860).
    await search.fill('help');
    await page.getByRole('option', { name: /Studio Help/ }).click();
    await expect.poll(async () => (await seen()).modal?.kind).toBe('help');
    await page.evaluate('window.__reopen()');
    await search.fill('AI assistant settings');
    await page.getByRole('option', { name: /AI assistant settings/ }).waitFor();
    expect(errors).toEqual([]);
    await page.evaluate('window.__ai(true)');
  });
});

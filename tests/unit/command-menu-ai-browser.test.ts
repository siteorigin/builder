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
import type { EditorModelInfo, EditorModelStatus } from '@shared/editor-models';
import { personalizeTarget } from '@shared/personalize';
import { remoteOpening } from '@shared/remote-snapshot';
import type { InstanceNode } from '@shared/types';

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
  // A business starter whose main heading the author rewrote, on a computer with the offline editor in `status` (#6993).
  "window.__personalize = (status, patch) => { window.__editor.status = status; window.__editor.calls.length = 0; flushSync(() => useStore.setState({ modal: null })); flushSync(() => useStore.setState((s) => ({ settings: { ai: { enabled: true } }, personalizeAsked: null, modal: { kind: 'cmdk' }, ...patch, snapshot: { ...s.snapshot, state: window.__business, ...(patch && patch.snapshot) } }))); };",
  'window.__asked = () => { const s = useStore.getState(); return { modal: s.modal, asked: s.personalizeAsked, page: s.pageId }; };',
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
  // The offline editor's status, its changes, and every call that could start, choose or ask anything.
  window.__editor = { status: null, calls: [], listeners: new Set() };
  window.__editorMoves = (status) => { window.__editor.status = status; for (const cb of [...window.__editor.listeners]) cb(status); };
  const noted = (ns, over) => new Proxy({}, { get: (_, key) => over[key] ?? ((...args) => { window.__editor.calls.push(ns + '.' + String(key)); return any('')(...args); }) });
  const app = noted('app', { editorModels: () => Promise.resolve(window.__editor.status) });
  const ai = noted('ai', { bundledModel: () => Promise.resolve({ state: 'unavailable' }) });
  const on = (channel, cb) => {
    if (channel !== 'app:editorModels') return () => {};
    window.__editor.listeners.add(cb);
    return () => window.__editor.listeners.delete(cb);
  };
  const root = any('');
  window.builder = new Proxy(root, { get: (_, key) => (key === 'app' ? app : key === 'ai' ? ai : key === 'on' ? on : root[key]) });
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
  const business = (() => {
    const state = createStarterState('business', 'Harbour Plumbing', false);
    const hero = personalizeTarget(state)!;
    (state.pages[hero.pageId].nodes[hero.nodeId] as InstanceNode).props.heading = 'We repair taps in Sydenham';
    return state;
  })();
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
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project}; window.__business = ${JSON.stringify(business).replace(/</g, '\\u003c')}; window.__packs = ${packs};</script><script src="/app.js"></script>`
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

  describe('Personalize before the offline editor is ready (#6993)', () => {
    let sequence = 0;
    const status = (models: Partial<EditorModelInfo>[], over: Partial<EditorModelStatus> = {}): EditorModelStatus => ({
      sequence: ++sequence,
      platform: 'darwin-arm64',
      downloads: true,
      memory: { total: 16 * 1024 ** 3, available: 8 * 1024 ** 3 },
      recommended: 'local-2b',
      memoryTarget: 0,
      performance: 'auto',
      resolvedPerformance: 'balanced',
      recommendedPrecision: 'q6',
      activePrecision: null,
      active: null,
      models: models.map((m) => ({
        target: 'local-2b',
        version: '1',
        precision: 'q6',
        memoryBytes: 3 * 1024 ** 3,
        bytes: 100,
        received: 0,
        phase: 'available',
        ...m
      })),
      ...over
    });
    const readyNow = () => status([{ phase: 'ready', inMemory: false }], { active: 'local-2b' });
    const option = () => page.getByRole('option', { name: /Personalize with AI/ });
    const open = async (s: EditorModelStatus, patch: Record<string, unknown> = {}) => {
      await page.evaluate(([s, p]) => (globalThis as unknown as { __personalize(s: unknown, p: unknown): void }).__personalize(s, p), [
        s,
        patch
      ] as const);
      await page.getByRole('combobox', { name: 'Search pages, sections, content and commands' }).fill('Personalize');
      await settle();
    };
    const asked = () => page.evaluate('window.__asked()') as Promise<{ modal: unknown; asked: string | null; page: string }>;
    const calls = () => page.evaluate('window.__editor.calls') as Promise<string[]>;
    const DOWNLOADS = { modal: { kind: 'settings', tab: 'downloads' }, asked: null };

    it.each([
      ['a first installation', [{ phase: 'available' }], 'Personalize with AI (download Studio One first)…'],
      ['a downloaded model awaiting activation', [{ phase: 'installed' }], 'Personalize with AI (start Studio One first)…'],
      ['a download under way', [{ phase: 'downloading' }], 'Personalize with AI (Studio One is getting ready)…']
    ] as const)('says what %s needs and opens its setup, starting nothing', async (_, models, label) => {
      await open(status(models as unknown as Partial<EditorModelInfo>[]));
      await expect.poll(() => option().count()).toBe(1);
      expect(await option().innerText()).toContain(label);
      // Seen whole: the hint of what Enter does never cuts short what is needed.
      const cut = await page.evaluate(
        `[...document.querySelectorAll('[role="option"][aria-selected="true"] *')].filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow === 'hidden').length`
      );
      expect(await option().getAttribute('aria-selected')).toBe('true');
      expect(cut).toBe(0);
      await option().click();
      await expect.poll(asked).toMatchObject(DOWNLOADS);
      expect(await calls()).toEqual([]);
    });

    it('opens the brief from the same search once the model is ready, also when that happens with the menu open', async () => {
      await open(status([{ phase: 'installed' }]));
      await expect.poll(() => option().innerText()).toContain('start Studio One first');
      await page.evaluate((s) => (globalThis as unknown as { __editorMoves(s: unknown): void }).__editorMoves(s), readyNow());
      await expect.poll(() => option().innerText()).not.toContain('Studio One');
      await page.keyboard.press('Enter');
      await expect.poll(asked).toMatchObject({ modal: null, asked: 'w1', page: business.site.homePageId });
      expect(await calls()).toEqual([]);
    });

    it('is left out where nothing can be set up or drafted', async () => {
      const first = () => status([{ phase: 'available' }]);
      const done = structuredClone(business);
      done.manifest.starterParts = Object.fromEntries(Object.keys(business.manifest.starterParts!).map((k) => [k, 'sha256:changed']));
      for (const [why, s, patch] of [
        ['unsupported', status([], { platform: null, unavailable: 'No.' }), {}],
        ['no download access', status([{ phase: 'available' }], { downloads: false }), {}],
        ['read-only', first(), { snapshot: { readOnly: { reason: 'locked' } } }],
        ['AI off', first(), { settings: { ai: { enabled: false } } }],
        ['nothing left to draft', readyNow(), { snapshot: { state: done } }],
        ['nothing left to set up for', first(), { snapshot: { state: done } }]
      ] as const) {
        await open(s, patch);
        expect(await option().count(), why).toBe(0);
        await page.evaluate('window.__personalize(null, { snapshot: { readOnly: undefined } })');
      }
      // A guest's window shows the host's project: it offers no setup of this computer's.
      await open(first(), {
        remote: { phase: 'admitted', role: 'collaborator', joinId: 'j1' },
        remoteAi: { joinId: 'j1', access: { allowed: true, turnsLeft: 5 } },
        snapshot: { workspaceKey: remoteOpening('j1') }
      });
      expect(await option().count(), 'guest').toBe(0);
      await open(first(), { remote: { phase: 'idle', ended: null }, remoteAi: null, snapshot: { workspaceKey: 'w1' } });
      await expect.poll(() => option().count()).toBe(1);
      expect(errors).toEqual([]);
    });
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

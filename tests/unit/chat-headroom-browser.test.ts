/**
 * The composer's context-window warning for a local model counts the tools the request will carry (#2271): a single
 * section's small tools fit an 8,192-token window, but sections selected together take the general operations, which
 * do not. The real Chat panel and store run in a real browser over a fake preload bridge.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://chat-headroom.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Chat } from ${src('renderer/src/panels/Chat')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  "const provider = { id: 'local', label: 'Local', configured: true, source: 'stored', storage: 'local-file', models: [{ id: 'local-a', label: 'Local A' }] };",
  "window.mount = (state, contextWindow = 8192, scope = 'selection') => {",
  "  const settings = { ai: { provider: 'local', models: { openai: '', anthropic: '', local: 'local-a' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow, modelsByServer: {} }, sendOnEnter: true, setupAcknowledged: true }, developerMode: false };",
  '  window.bridge.settings = settings;',
  '  window.bridge.providers = [provider];',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, revision: 1, history: { canUndo: false, canRedo: false, entries: [] } }, pageId: state.site.homePageId, selection: null,",
  "    settings, providers: [provider], conversation: { id: 'c_1', title: 'Home', createdAt: '2026-11-29T00:00:00.000Z', messages: [] },",
  "    chatMode: 'edit', aiOpen: true, mode: 'edit', chatContextEnabled: { page: true, scope }",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(Chat)));",
  '};',
  // As Layers leaves them: one layer selected, or the first two selected together. The layers are the page's sections, or
  // with `definitionId`, the ones inside that component's design while it is edited everywhere.
  'window.pick = (together, definitionId) => {',
  '  const { snapshot, pageId } = useStore.getState();',
  '  const design = definitionId && snapshot.state.components[definitionId].tree;',
  "  const owner = definitionId ? { kind: 'component', id: definitionId } : { kind: 'page', id: pageId };",
  '  const ids = (design ? design.nodes[design.rootIds[0]].children : snapshot.state.pages[pageId].rootIds).slice(0, 2);',
  '  const definitionMode = definitionId ? { definitionId, returnPageId: pageId } : null;',
  '  flushSync(() => useStore.setState({ definitionMode, selection: { owner, instancePath: [], nodeId: ids[0] }, layerSet: together ? { owner, ids, anchor: ids[0] } : null }));',
  '};'
].join('\n');

/** The preload bridge: the settings, the provider and its server's context; anything else answers a promise of nothing. */
const BRIDGE = `
  window.bridge = {};
  const b = window.bridge;
  const answers = {
    'app.getSettings': () => b.settings,
    'ai.providers': () => b.providers,
    'ai.localContext': () => ({ server: b.settings.ai.local.baseURL, reportedWindow: null })
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on') return () => {};
      return Promise.resolve(answers[path] ? answers[path](...args) : undefined);
    }
  });
  window.builder = any('');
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
        name: 'chat-headroom',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The chat panel did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('headroom warning for layers selected together (#2271)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  /** The business starter with a component of the project's own, two headings in its design. */
  const project = () => {
    const made = applyOperations(createStarterState('business', 'Studio', false), [{ type: 'component.create', name: 'Promo' }]).state;
    const def = Object.values(made.components).find((c) => c.name === 'Promo')!;
    const owner = { kind: 'component' as const, id: def.id };
    const parentId = def.tree!.rootIds[0];
    const state = applyOperations(
      made,
      ['One', 'Two'].map((text) => ({ type: 'node.insert' as const, owner, parentId, primitive: 'heading' as const, text }))
    ).state;
    return { state, definitionId: def.id };
  };

  // Page and site both use compact page tools in a small native window. A site defers more groups.
  // Check both sides of each boundary, then make the draft itself overflow the remaining space.
  it.each([
    ['page', 12_288, 0],
    ['site', 12_288, 0],
    ['page', 10_240, 1],
    ['site', 10_240, 0],
    ['site', 9_216, 1]
  ] as const)('warns a %s request in a %i-token native window as its tools leave room', async (scope, tokens, warned) => {
    const context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    try {
      context.setDefaultTimeout(5_000);
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route(`${SITE}/**`, (route) =>
        new URL(route.request().url()).pathname === '/app.js'
          ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
          : route.fulfill({
              contentType: 'text/html; charset=utf-8',
              body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
            })
      );
      await page.goto(`${SITE}/`);
      await page.evaluate(
        ([s, sc, size]) => (globalThis as unknown as { mount(s: unknown, w: number, sc: string): void }).mount(s, size, sc),
        [project().state as unknown, scope, tokens] as const
      );
      await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Tighten the wording of the hero');
      const warning = page.locator('.composer .headroom-note, .headroom-live .headroom-note');
      await expect.poll(() => warning.count()).toBe(warned);
      const windowLabel = `the local model's ${tokens.toLocaleString('en-US')}-token context`;
      if (warned) expect(await warning.textContent()).toContain(`fill most of ${windowLabel}`);
      else {
        await page.getByRole('textbox', { name: 'Message', exact: true }).fill('A paragraph to edit. '.repeat(900));
        await expect.poll(() => warning.count()).toBe(1);
        expect(await warning.textContent()).toContain(`longer than ${windowLabel} leaves room for`);
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it.each(['page sections', "layers of a component's design"])(
    'says the window is too small for %s selected together, not for one of them',
    async (where) => {
      const context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
      try {
        context.setDefaultTimeout(5_000);
        const page = await context.newPage();
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.route(`${SITE}/**`, (route) =>
          new URL(route.request().url()).pathname === '/app.js'
            ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
            : route.fulfill({
                contentType: 'text/html; charset=utf-8',
                body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
              })
        );
        await page.goto(`${SITE}/`);
        const { state, definitionId } = project();
        await page.evaluate((s) => (globalThis as unknown as { mount(s: unknown): void }).mount(s), state as unknown);
        const design = where === 'page sections' ? null : definitionId;
        const pick = (together: boolean) =>
          page.evaluate(([t, d]) => (globalThis as unknown as { pick(t: boolean, d: string | null): void }).pick(t, d), [
            together,
            design
          ] as const);
        const warning = page.locator('.composer .headroom-note, .headroom-live .headroom-note');
        const box = page.getByRole('textbox', { name: 'Message', exact: true });

        await pick(false);
        await box.fill('Tighten the wording');
        await expect.poll(() => warning.count()).toBe(0);
        await pick(true);
        await expect.poll(() => warning.count()).toBe(1);
        expect(await warning.textContent()).toContain("fill most of the local model's 8,192-token context");
        await pick(false);
        await expect.poll(() => warning.count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  );
});

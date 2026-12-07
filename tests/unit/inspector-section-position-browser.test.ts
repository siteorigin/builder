/**
 * A placed Section's Design offers Content position only while the Section can be taller than its content (#4067): a
 * Section that fits its content leaves it out, a Min height in its styles or a named Height brings it back, and the
 * choice made keeps its value while it is left out. A Section made into a component offers it under Edit everywhere,
 * since each placement's whole-section styles reach it. The real Inspector and store run in a real browser, over a
 * project the engine made.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
// The Inspector is bundled from a string below, which Vitest's import graph can't see: these let a change to it pick this test.
import '../../src/renderer/src/panels/Inspector.tsx?raw';
import.meta.glob('../../src/renderer/src/panels/inspector/*', { query: '?raw', eager: true });
import '../../src/shared/section-position.ts?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://inspector-section-position.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { keepViewValid } from ${JSON.stringify(resolve('src/shared/model'))};`,
  `import { applyOperations } from ${JSON.stringify(resolve('src/pipeline/apply'))};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  // As the editor does before it first renders.
  'window.packs = (list) => registerPacks(list);',
  "const root = createRoot(document.getElementById('root'));",
  'let revision = 1;',
  // An edit, from the Inspector or another window, as the editor sees it: the project that changed, with the view kept
  // to what it still has (App.tsx, project:changed).
  'window.change = (operations) => { const s = useStore.getState(); const r = applyOperations(s.snapshot.state, operations); revision += 1; flushSync(() => useStore.setState({ snapshot: { ...s.snapshot, revision, state: r.state }, ...keepViewValid(r.state, s) })); return { ok: true, revision, results: r.results }; };',
  'window.variants = (pageId, nodeId) => useStore.getState().snapshot.state.pages[pageId].nodes[nodeId].variants ?? {};',
  'window.show = (state, patch) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', revision, state }, pageId: state.site.homePageId, selection: null, leftTab: null, mode: 'edit', post: null, postPreviewAt: null, seoSubject: null, ...patch }));",
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-inspect' }, h(Inspector))));",
  '};'
].join('\n');

/** The preload bridge: an edit goes to the engine, and every other call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'project.apply' ? window.change(args[0].operations) : any(''))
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
        name: 'inspector-section-position',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The Inspector did not bundle');
  return chunk.code;
}

/** A blank site with a Section on Home holding a heading, its Height and Content position left as they start. */
function project(): { s: ProjectState; home: string } {
  const s = createStarterState('blank', 'Position', false);
  const owner = { kind: 'page' as const, id: s.site.homePageId };
  const r = applyOperations(s, [
    { type: 'node.insert', newNodeId: 'n_band', owner, componentId: 'layout.section' },
    { type: 'node.insert', newNodeId: 'n_heading', owner, parentId: 'n_band', slot: 'content', primitive: 'heading', text: 'Visit us' }
  ] as EditOperation[]);
  return { s: r.state, home: s.site.homePageId };
}

describe.skipIf(!browserInstalled)('a placed Section’s Content position in the Inspector (#4067)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { s, home } = project();
  const owner = { kind: 'page', id: home };

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 800, height: 1200 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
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
    await page.evaluate((list) => (globalThis as unknown as { packs: (l: unknown) => void }).packs(list), listThemes() as unknown);
    await page.evaluate(([state, patch]) => (globalThis as unknown as { show: (s: unknown, p: unknown) => void }).show(state, patch), [
      s,
      { selection: { owner, instancePath: [], nodeId: 'n_band' } }
    ] as const);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const change = (operations: unknown[]) =>
    page.evaluate((ops) => (globalThis as unknown as { change: (o: unknown) => void }).change(ops), operations);
  const variants = () =>
    page.evaluate(([p, n]) => (globalThis as unknown as { variants: (p: string, n: string) => Record<string, unknown> }).variants(p, n), [
      home,
      'n_band'
    ] as const);
  const design = () => page.locator('#dock-panel-inspect .section').filter({ has: page.locator('.section-head', { hasText: /^Design/ }) });
  const position = () => design().getByLabel('Content position', { exact: true });
  const height = () => design().getByLabel('Height', { exact: true });
  /** The field's value, or null while the Design section leaves it out. */
  const shown = async (field: () => ReturnType<typeof position>) => ((await field().count()) ? await field().inputValue() : null);
  const minHeight = (value: string | null) =>
    change([{ type: 'node.setStyle', owner, nodeId: 'n_band', scope: 'base', property: 'minHeight', value }]);

  it('leaves Content position out while the Section fits its content, and offers it once a Min height makes room', async () => {
    await expect.poll(() => shown(height)).toBe('default');
    await expect.poll(() => shown(position)).toBeNull();
    await minHeight('560px');
    await expect.poll(() => shown(position)).toBe('start');
    // The choice reaches the placement.
    await position().selectOption('center');
    await expect.poll(variants).toMatchObject({ position: 'center' });
    await expect.poll(() => shown(position)).toBe('center');
  });

  it('keeps the choice while it is left out, and shows it again with a named Height', async () => {
    await minHeight('560px');
    await change([{ type: 'instance.setVariant', owner, nodeId: 'n_band', axis: 'position', variant: 'end' }]);
    await expect.poll(() => shown(position)).toBe('end');
    await minHeight(null);
    await expect.poll(() => shown(position)).toBeNull();
    expect(await variants()).toMatchObject({ position: 'end' });
    await height().selectOption('tall');
    await expect.poll(() => shown(position)).toBe('end');
  });

  it('offers it on a Section made into a component, whose placements can give it a Min height', async () => {
    const made = applyOperations(s, [
      { type: 'component.createFromNode', owner: { kind: 'page', id: home }, nodeId: 'n_band', name: 'Visit band' }
    ] as EditOperation[]);
    const definitionId = made.results[0].definitionId as string;
    const root = made.state.components[definitionId].tree!.rootIds[0];
    await page.evaluate(([state, patch]) => (globalThis as unknown as { show: (s: unknown, p: unknown) => void }).show(state, patch), [
      made.state,
      {
        definitionMode: { definitionId, returnPageId: home },
        selection: { owner: { kind: 'component', id: definitionId }, instancePath: [], nodeId: root }
      }
    ] as const);
    await expect.poll(() => shown(height)).toBe('default');
    await expect.poll(() => shown(position)).toBe('start');
  });
});

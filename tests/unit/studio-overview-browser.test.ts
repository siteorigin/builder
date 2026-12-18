/**
 * Component Studio's overview in the real Inspector (#3462): with nothing inside the component selected, it lists where
 * the component is used (two pages and the shared footer here), each a way to go there; its variants, whose choice
 * switches the studio's preview; and Edit with AI about the whole component. Anything selected inside it shows that
 * instead. The real Inspector and store run in a real browser, over a project the engine made.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { OwnerRef, ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
// The Inspector is bundled from a string below, which Vitest's import graph can't see: these let a change to the
// modules this change touched pick this test.
import '../../src/renderer/src/panels/Inspector.tsx?raw';
import.meta.glob('../../src/renderer/src/panels/inspector/*', { query: '?raw', eager: true });
import '../../src/renderer/src/lib/component-overview.ts?raw';
import '../../src/renderer/src/lib/actions.ts?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://studio-overview.test';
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
  'window.view = () => { const s = useStore.getState(); return { definitionMode: s.definitionMode, selection: s.selection, pageId: s.pageId, aiOpen: s.aiOpen, chatMode: s.chatMode, chatTargetSite: s.chatTargetSite, previewReturn: s.previewReturn }; };',
  // An edit as the editor sees it: the project that changed arrives first, with the view kept to what it still has
  // (App.tsx, project:changed), and then the answer.
  // `window.delivery` turns the two around, or holds the answer back until `window.answer()`.
  'window.engineApply = async ({ operations }) => {',
  '  const r = applyOperations(useStore.getState().snapshot.state, operations);',
  '  const publish = () => { const s = useStore.getState(); flushSync(() => useStore.setState({ snapshot: { ...s.snapshot, revision: 2, state: r.state }, ...keepViewValid(r.state, s) })); };',
  "  if (window.delivery === 'reply-first') setTimeout(publish, 50);",
  '  else publish();',
  "  if (window.delivery === 'held') await new Promise((done) => { window.answer = done; });",
  '  return { ok: true, revision: 2, results: r.results };',
  '};',
  'window.select = (selection) => flushSync(() => useStore.setState({ selection }));',
  'window.pickSlot = (slotTarget) => flushSync(() => useStore.setState({ slotTarget }));',
  'window.slot = () => useStore.getState().slotTarget;',
  // A later change arriving before the answer does, as an Undo can.
  'window.change = (operations) => { const s = useStore.getState(); const r = applyOperations(s.snapshot.state, operations); flushSync(() => useStore.setState({ snapshot: { ...s.snapshot, revision: 3, state: r.state }, ...keepViewValid(r.state, s) })); };',
  'window.selection = () => useStore.getState().selection;',
  'window.readOnly = () => flushSync(() => useStore.setState((st) => ({ snapshot: { ...st.snapshot, readOnly: true } })));',
  'window.show = (state, patch) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', revision: 1, state }, pageId: state.site.homePageId, selection: null, leftTab: 'posts', postView: 'write', mode: 'edit', post: null, postPreviewAt: null, seoSubject: null, ...patch }));",
  "  flushSync(() => root.render(h('div', null, h('div', { id: 'dock-panel-inspect' }, h(Inspector)))));",
  '};'
].join('\n');

/** The preload bridge: an edit goes to the engine, and every other call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'project.apply' ? window.engineApply(args[0]) : any(''))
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
        name: 'studio-overview',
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

/** An Offer card of the project's own with a Tone axis, placed on Home, on About and in the shared footer. */
function project() {
  const start = createStarterState('blank', 'Overview', false);
  const made = applyOperations(start, [
    {
      type: 'component.upsert',
      name: 'Offer card',
      insertAs: 'element',
      properties: {},
      variantAxes: { tone: { label: 'Tone', default: 'plain', options: { plain: { label: 'Plain' }, bold: { label: 'Bold' } } } },
      nodes: [{ kind: 'element', id: 'root', tag: 'article', children: [] }]
    } as EditOperation,
    { type: 'page.create', title: 'About' }
  ]);
  const definitionId = made.results[0].definitionId as string;
  const home: OwnerRef = { kind: 'page', id: start.site.homePageId };
  const about: OwnerRef = { kind: 'page', id: made.results[1].pageId as string };
  const footer: OwnerRef = { kind: 'shell', id: 'footer' };
  const placed = applyOperations(made.state, [
    { type: 'node.insert', owner: home, parentId: null, definitionId },
    { type: 'node.insert', owner: about, parentId: null, definitionId },
    { type: 'node.insert', owner: footer, parentId: null, definitionId }
  ]);
  const [onHome, onAbout, inFooter] = placed.results.map((r) => r.nodeId as string);
  return { s: placed.state, definitionId, home, about, footer, onHome, onAbout, inFooter };
}

describe.skipIf(!browserInstalled)('Component Studio’s overview of a component (#3462)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { s, definitionId, home, about, footer, onHome, onAbout, inFooter } = project();

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 800, height: 900 } });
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
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  type View = {
    definitionMode: { definitionId: string; returnPageId: string; studio?: { variants: Record<string, string> } } | null;
    selection: { owner: OwnerRef; instancePath: string[]; nodeId: string } | null;
    pageId: string | null;
    aiOpen: boolean;
    chatMode: string;
    chatTargetSite: string | null;
    previewReturn: unknown;
  };
  const view = () => page.evaluate(() => (globalThis as unknown as { view: () => View }).view());
  const studio = (patch: Record<string, unknown> = {}, state: ProjectState = s) =>
    page.evaluate(([state, p]) => (globalThis as unknown as { show: (s: unknown, p: unknown) => void }).show(state, p), [
      state,
      {
        leftTab: null,
        pageId: home.id,
        definitionMode: { definitionId, returnPageId: home.id, studio: { variants: {}, sample: 'defaults' } },
        selection: null,
        ...patch
      }
    ] as const);
  const overview = () => page.locator('#dock-panel-inspect [data-studio-overview]');
  const places = () => overview().locator('[data-studio-overview-places] button').allTextContents();

  it('lists each place the component is used, with nothing inside it selected', async () => {
    await studio();
    await expect.poll(places).toEqual(['Shared footer', 'Home', 'About']);
    expect(
      await overview()
        .locator('[data-studio-overview-places] button')
        .evaluateAll((bs) => bs.map((b) => (b as unknown as { dataset: Record<string, string | undefined> }).dataset.place))
    ).toEqual([`shell:footer:${inFooter}`, `page:${home.id}:${onHome}`, `page:${about.id}:${onAbout}`]);
  });

  it('shows nothing of it while something is selected, even outside the component', async () => {
    // A pick outside the design still shows the component's header and parts, but the overview is for nothing selected.
    await studio({ selection: { owner: home, instancePath: [], nodeId: onHome } });
    await expect.poll(() => page.locator('#dock-panel-inspect .insp-part-list').count()).toBeGreaterThan(0);
    expect(await overview().count()).toBe(0);
    await studio({
      selection: { owner: { kind: 'component', id: definitionId }, instancePath: [], nodeId: s.components[definitionId].tree!.rootIds[0] }
    });
    await expect.poll(() => page.locator('#dock-panel-inspect .insp-head').count()).toBeGreaterThan(0);
    expect(await overview().count()).toBe(0);
  });

  it('says a component placed nowhere is not placed yet', async () => {
    const bare = structuredClone(s);
    for (const tree of [bare.pages[home.id], bare.pages[about.id], bare.site.shell.footer]) {
      for (const [id, n] of Object.entries(tree.nodes)) if (n.kind === 'instance' && n.definitionId === definitionId) delete tree.nodes[id];
      tree.rootIds = tree.rootIds.filter((id) => Object.hasOwn(tree.nodes, id));
    }
    await studio({}, bare);
    await expect.poll(() => overview().locator('.insp-note').textContent()).toBe('Not placed anywhere yet.');
    expect(await overview().locator('[data-studio-overview-places]').count()).toBe(0);
  });

  it('goes to a placement, out of the studio, with it selected', async () => {
    await studio();
    await overview().getByRole('button', { name: 'About' }).click();
    await expect
      .poll(view)
      .toMatchObject({ definitionMode: null, pageId: about.id, selection: { owner: about, instancePath: [], nodeId: onAbout } });
  });

  it('goes to the shared footer on the page the studio returns to', async () => {
    await studio({
      pageId: about.id,
      definitionMode: { definitionId, returnPageId: home.id, studio: { variants: {}, sample: 'defaults' } }
    });
    await overview().getByRole('button', { name: 'Shared footer' }).click();
    await expect
      .poll(view)
      .toMatchObject({ definitionMode: null, pageId: home.id, selection: { owner: footer, instancePath: [], nodeId: inFooter } });
  });

  it('switches the studio’s preview to the variant chosen, saving nothing', async () => {
    await studio();
    const tone = overview().locator('[data-overview-axis="tone"]');
    expect(await tone.inputValue()).toBe('plain');
    expect(await tone.locator('option').allTextContents()).toEqual(['Plain (starts here)', 'Bold']);
    await tone.selectOption('bold');
    await expect.poll(async () => (await view()).definitionMode?.studio?.variants).toEqual({ tone: 'bold' });
    expect(await tone.inputValue()).toBe('bold');
  });

  it('opens the chat in Edit about the whole component, never site-wide', async () => {
    await studio({ chatMode: 'ask', chatTargetSite: `component:${definitionId}`, chatContextEnabled: { page: true, scope: 'page' } });
    await overview().getByRole('button', { name: 'Edit Offer card with AI…' }).click();
    await expect
      .poll(view)
      .toMatchObject({ aiOpen: true, chatMode: 'edit', chatTargetSite: null, selection: null, definitionMode: { definitionId } });
  });

  it('asked from the studio’s Preview, lets go of the part Edit would select again', async () => {
    const part = { owner: { kind: 'component', id: definitionId }, instancePath: [], nodeId: s.components[definitionId].tree!.rootIds[0] };
    await studio({ mode: 'preview', previewReturn: { pageId: home.id, ref: part, revision: 1, definitionId } });
    await overview().getByRole('button', { name: 'Edit Offer card with AI…' }).click();
    await expect.poll(view).toMatchObject({ aiOpen: true, previewReturn: null, selection: null });
  });

  it('offers no Edit with AI with AI features off', async () => {
    await studio({ settings: { ai: { enabled: false } } });
    await expect.poll(places).toEqual(['Shared footer', 'Home', 'About']);
    expect(
      await overview()
        .getByRole('button', { name: /with AI/ })
        .count()
    ).toBe(0);
  });
});

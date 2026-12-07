/**
 * A theme's section made into a component (#2148) keeps the design choices it was placed with, and Edit everywhere
 * changes them for every placement: the Design of a component placed in a design. A choice the design leaves to a
 * property or to its UI state is shown, not replaced. The real Inspector and store run in a real browser, over a
 * project the engine made.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
// The Inspector is bundled from a string below, which Vitest's import graph can't see: these let a change to it pick this test.
import '../../src/renderer/src/panels/Inspector.tsx?raw';
import.meta.glob('../../src/renderer/src/panels/inspector/*', { query: '?raw', eager: true });

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://inspector-nested-design.test';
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
  // An edit as the editor sees it: the project that changed arrives first, with the view kept to what it still has
  // (App.tsx, project:changed), and then the answer.
  // `window.delivery` turns the two around, or holds the answer back until `window.answer()`.
  'window.engineApply = async (batch) => {',
  '  const { operations } = batch;',
  '  window.lastBatch = batch;',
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
  'window.useStoreState = () => useStore.getState().snapshot.state;',
  'window.readOnly = () => flushSync(() => useStore.setState((st) => ({ snapshot: { ...st.snapshot, readOnly: true } })));',
  'window.show = (state, patch) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', revision: 1, state }, pageId: state.site.homePageId, selection: null, leftTab: 'posts', postView: 'write', mode: 'edit', post: null, postPreviewAt: null, seoSubject: null, ...patch }));",
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-inspect' }, h(Inspector))));",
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
        name: 'inspector-nested-design',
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

/** A Call to action set to the Inverse tone on Home, made into "Tour banner", edited everywhere with its root selected. */
function project() {
  const s: ProjectState = createStarterState('blank', 'Expo', false);
  const home = { kind: 'page' as const, id: s.site.homePageId };
  let r = applyOperations(s, [{ type: 'node.insert', owner: home, parentId: null, componentId: 'cta.banner' }]);
  const nodeId = r.results[0].nodeId as string;
  r = applyOperations(r.state, [
    { type: 'instance.setVariant', owner: home, nodeId, axis: 'tone', variant: 'inverse' },
    { type: 'component.createFromNode', owner: home, nodeId, name: 'Tour banner' }
  ]);
  const definitionId = r.results[1].definitionId as string;
  const root = r.state.components[definitionId].tree!.rootIds[0];
  return { s: r.state, definitionId, root, home: home.id };
}

describe.skipIf(!browserInstalled)('the design choices of a section made into a component (#2148)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { s, definitionId, root, home } = project();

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

  type Editor = { show: (s: unknown, p: unknown) => void; readOnly: () => void };
  const show = (st: ProjectState) =>
    page.evaluate(([state, p]) => (globalThis as unknown as Editor).show(state, p), [
      st,
      {
        leftTab: null,
        pageId: home,
        definitionMode: { definitionId, returnPageId: home },
        selection: { owner: { kind: 'component', id: definitionId }, instancePath: [], nodeId: root }
      }
    ] as const);
  const design = () => page.locator('#dock-panel-inspect .section').filter({ has: page.locator('.section-head', { hasText: /^Design/ }) });
  const tone = () => design().locator('select').first();
  const toneNow = (): Promise<unknown> =>
    page
      .evaluate(
        ([id, node]) => (globalThis as unknown as { useStoreState: () => ProjectState }).useStoreState().components[id].tree!.nodes[node],
        [definitionId, root] as const
      )
      .then((n) => (n as { variants?: Record<string, unknown> }).variants?.tone);

  it('shows the tone it was placed with and changes it for every placement', async () => {
    await show(s);
    await expect.poll(() => tone().inputValue()).toBe('inverse');
    expect(await tone().isEnabled()).toBe(true);
    await tone().selectOption('muted');
    await expect.poll(toneNow).toBe('muted');
    // Made only to the project the choice was read from (revision 1 here), so a later change to it is never replaced.
    expect(
      await page.evaluate(() => (globalThis as unknown as { lastBatch: { expectedRevision?: number } }).lastBatch.expectedRevision)
    ).toBe(1);
  });

  it('shows a tone that follows the component’s UI state, and never replaces it', async () => {
    const st = structuredClone(s);
    (st.components[definitionId].tree!.nodes[root] as InstanceNode).variants = { tone: { $state: 'mode' } as never };
    await show(st);
    await expect.poll(() => tone().locator('option').first().textContent()).toBe('Follows the component’s UI state');
    expect(await tone().isDisabled()).toBe(true);
  });

  it('shows a tone each placement chooses, and never replaces it', async () => {
    const st = structuredClone(s);
    (st.components[definitionId].tree!.nodes[root] as InstanceNode).variants = { tone: { $prop: 'tone' } };
    await show(st);
    await expect.poll(() => tone().locator('option').first().textContent()).toBe('Set by a property');
    expect(await tone().isDisabled()).toBe(true);
  });

  it('offers no change in a project open read-only, and no Design in Content mode', async () => {
    await show(s);
    await page.evaluate(() => (globalThis as unknown as Editor).readOnly());
    await expect.poll(() => tone().isDisabled()).toBe(true);
    await show({ ...s, manifest: { ...s.manifest, editingMode: 'content' } });
    await expect.poll(() => page.locator('#dock-panel-inspect .section-head').count()).toBeGreaterThan(0);
    expect(await design().count()).toBe(0);
  });
});

/** A contact form set to Netlify Forms on Home, made into "Enquiry card", edited everywhere with the form selected. */
function formProject() {
  const s: ProjectState = createStarterState('blank', 'Expo', false);
  const home = { kind: 'page' as const, id: s.site.homePageId };
  let r = applyOperations(s, [
    { type: 'node.insert', owner: home, parentId: null, componentId: 'contact.form', props: { provider: 'netlify', formName: 'enquiries' } }
  ]);
  const nodeId = r.results[0].nodeId as string;
  r = applyOperations(r.state, [{ type: 'component.createFromNode', owner: home, nodeId, name: 'Enquiry card' }]);
  const definitionId = r.results[0].definitionId as string;
  const root = r.state.components[definitionId].tree!.rootIds[0];
  return { s: r.state, definitionId, root, home: home.id };
}

describe.skipIf(!browserInstalled)(
  'a form in a component’s design set to Netlify Forms on another host (#2989)',
  { timeout: 30_000 },
  () => {
    let browser: Browser;
    let script: string;
    let page: Page;
    let errors: string[];
    const { s, definitionId, root, home } = formProject();

    beforeAll(async () => {
      [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
    }, 120_000);
    afterAll(async () => {
      await browser?.close();
    }, 60_000);

    it('warns under its Form service menu, as on a page, and not on Netlify', async () => {
      const context = await browser.newContext({ viewport: { width: 800, height: 900 } });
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
      const show = (provider: string) =>
        page.evaluate(([state, p]) => (globalThis as unknown as { show: (s: unknown, p: unknown) => void }).show(state, p), [
          s,
          {
            leftTab: null,
            pageId: home,
            definitionMode: { definitionId, returnPageId: home },
            selection: { owner: { kind: 'component', id: definitionId }, instancePath: [], nodeId: root },
            snapshot: {
              workspaceKey: 'w',
              revision: 1,
              state: s,
              publishStatus: {
                state: 'never',
                by: 'host',
                host: provider,
                site: 'expo',
                address: 'expo',
                hostTarget: { bindingId: 'b1', host: provider, site: 'expo', provider, state: 'never' }
              }
            }
          }
        ] as const);
      const menu = () => page.getByLabel('Form service', { exact: true });
      await show('cloudflare');
      await menu().waitFor();
      const said = async () =>
        (
          await Promise.all(
            ((await menu().getAttribute('aria-describedby')) ?? '')
              .split(' ')
              .filter(Boolean)
              .map((id) => page.locator(`[id="${id}"]`).innerText())
          )
        ).join(' ');
      await expect.poll(said).toContain('This site publishes to Cloudflare. Netlify Forms can’t receive messages here');
      await show('netlify');
      await expect.poll(said).not.toContain('This site publishes to');
      await context.close();
      expect(errors).toEqual([]);
    });
  }
);

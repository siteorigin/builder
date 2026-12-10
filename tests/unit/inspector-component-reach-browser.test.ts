/**
 * A placement of the project's own component shows its reach at the top of the Inspector, and a component with no
 * settings or slots of its own says how to change its content, not to add elements inside it from Insert (#2147).
 * Make unique opens the copy's design for editing, and a design placed only once never offers to be made unique or
 * speaks of every page that uses it (#3166). The real Inspector, dialog and store run in a real browser, over a
 * project the engine made.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
// The Inspector is bundled from a string below, which Vitest's import graph can't see: these let a change to it pick this test.
import '../../src/renderer/src/panels/Inspector.tsx?raw';
import.meta.glob('../../src/renderer/src/panels/inspector/*', { query: '?raw', eager: true });
import '../../src/renderer/src/lib/component-reach.ts?raw';
import '../../src/renderer/src/lib/slot-overview.ts?raw';
import '../../src/renderer/src/panels/Dialogs.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://inspector-component-reach.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { MakeUniqueModal, NewComponentModal } from ${renderer('panels/Dialogs')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { keepViewValid } from ${JSON.stringify(resolve('src/shared/model'))};`,
  `import { applyOperations } from ${JSON.stringify(resolve('src/pipeline/apply'))};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  // As the editor does before it first renders.
  'window.packs = (list) => registerPacks(list);',
  "const root = createRoot(document.getElementById('root'));",
  // The Make unique dialog, opened as the Inspector opens it.
  "function Modals() { const m = useStore((s) => s.modal); return m?.kind === 'make-unique' ? h(MakeUniqueModal, m) : m?.kind === 'new-component' ? h(NewComponentModal) : null; }",
  'window.view = () => { const s = useStore.getState(); const d = s.definitionMode && s.snapshot.state.components[s.definitionMode.definitionId]; return { modal: s.modal, definitionMode: s.definitionMode, selection: s.selection, rightTab: s.rightTab, copy: d ? { name: d.name, root: d.tree?.rootIds[0] } : null }; };',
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
  'window.set = (patch) => flushSync(() => useStore.setState(patch));',
  'window.pickSlot = (slotTarget) => flushSync(() => useStore.setState({ slotTarget }));',
  'window.slot = () => useStore.getState().slotTarget;',
  // A later change arriving before the answer does, as an Undo can.
  'window.change = (operations) => { const s = useStore.getState(); const r = applyOperations(s.snapshot.state, operations); flushSync(() => useStore.setState({ snapshot: { ...s.snapshot, revision: 3, state: r.state }, ...keepViewValid(r.state, s) })); };',
  'window.selection = () => useStore.getState().selection;',
  'window.readOnly = () => flushSync(() => useStore.setState((st) => ({ snapshot: { ...st.snapshot, readOnly: true } })));',
  'window.show = (state, patch) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', revision: 1, state }, pageId: state.site.homePageId, selection: null, leftTab: 'posts', postView: 'write', mode: 'edit', post: null, postPreviewAt: null, seoSubject: null, ...patch }));",
  "  flushSync(() => root.render(h('div', null, h('div', { id: 'dock-panel-inspect' }, h(Inspector)), h(Modals))));",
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
        name: 'inspector-component-reach',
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

/** A Section holding a Callout, made into "Seasonal Promo Banner" on Home and placed on About and Contact too. */
function project() {
  let s: ProjectState = createStarterState('blank', 'Expo', false);
  const home = { kind: 'page' as const, id: s.site.homePageId };
  const pages = applyOperations(s, [
    { type: 'page.create', title: 'About' },
    { type: 'page.create', title: 'Contact' }
  ]);
  const [about, contact] = pages.results.map((r) => r.pageId as string);
  let r = applyOperations(pages.state, [{ type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' }]);
  const section = r.results[0].nodeId as string;
  r = applyOperations(r.state, [{ type: 'node.insert', owner: home, parentId: section, slot: 'content', componentId: 'block.callout' }]);
  r = applyOperations(r.state, [{ type: 'component.createFromNode', owner: home, nodeId: section, name: 'Seasonal Promo Banner' }]);
  const definitionId = r.results[0].definitionId as string;
  r = applyOperations(r.state, [
    { type: 'node.insert', owner: { kind: 'page', id: about }, parentId: null, definitionId },
    { type: 'node.insert', owner: { kind: 'page', id: contact }, parentId: null, definitionId }
  ]);
  s = r.state;
  return { s, about, contact, definitionId, placed: r.results[0].nodeId as string };
}

describe.skipIf(!browserInstalled)('a shared component placement in the Inspector (#2147)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { s, about, contact, definitionId, placed } = project();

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

  type Editor = { show: (s: unknown, p: unknown) => void; change: (ops: unknown) => void };
  const aboutRef = { owner: { kind: 'page', id: about }, instancePath: [], nodeId: placed };
  const show = (st: ProjectState, patch: Record<string, unknown> = {}) =>
    page.evaluate(([state, p]) => (globalThis as unknown as Editor).show(state, p), [
      st,
      { leftTab: null, pageId: about, selection: aboutRef, ...patch }
    ] as const);
  const scope = () => page.locator('#dock-panel-inspect .insp-head .insp-scope > .grow').first().textContent();
  const contentNote = () =>
    page
      .locator('#dock-panel-inspect .section')
      .filter({ has: page.locator('.section-head', { hasText: /^Content/ }) })
      .locator('.section-body .insp-note')
      .first()
      .textContent();

  it('says at the top where its design is used, and that settings here are this page’s alone', async () => {
    await show(s);
    await expect
      .poll(scope)
      .toBe(
        'Shared component. Used on 3 pages: Home, About and Contact. Edit everywhere changes every one. Settings here are only on the About page.'
      );
  });

  it('offers Edit everywhere in the shared note, and Detach component in the Component section (#4156)', async () => {
    await show(s);
    const head = page.locator('#dock-panel-inspect .insp-head');
    await expect.poll(() => head.getByRole('button', { name: /^Edit everywhere/ }).count()).toBe(1);
    await head.getByRole('button', { name: /^Edit everywhere/ }).click();
    await expect.poll(async () => ((await view()).modal as { kind?: string } | null)?.kind).toBe('edit-definition');
    const section = page.locator('#dock-panel-inspect .section').filter({ has: page.locator('.section-head', { hasText: /^Component/ }) });
    await section.locator('.section-head').first().click();
    await expect.poll(() => section.getByRole('button', { name: 'Detach component' }).count()).toBe(1);
  });

  it('follows the placements as they go, back to page-only once About holds the last one', async () => {
    await show(s);
    const onPage = (id: string) =>
      Object.values(s.pages[id].nodes).find((n) => n.kind === 'instance' && n.definitionId === definitionId)!.id;
    await page.evaluate(
      (ops) => (globalThis as unknown as Editor).change(ops),
      [{ type: 'node.remove', owner: { kind: 'page', id: contact }, nodeId: onPage(contact) }]
    );
    await expect
      .poll(scope)
      .toBe(
        'Shared component. Used on 2 pages: Home and About. Edit everywhere changes every one. Settings here are only on the About page.'
      );
    await page.evaluate(
      (ops) => (globalThis as unknown as Editor).change(ops),
      [{ type: 'node.remove', owner: { kind: 'page', id: s.site.homePageId }, nodeId: onPage(s.site.homePageId) }]
    );
    await expect.poll(scope).toBe('Only on the About page');
  });

  it('points an empty Content at Edit everywhere and Make unique, not at Insert', async () => {
    await show(s);
    await expect
      .poll(contentNote)
      .toBe(
        'This section has no settings of its own: its content is part of its design. Choose Edit everywhere… to change it wherever it appears, or Make unique… to change a copy for this placement alone.'
      );
    // The note's two actions are buttons beside it, no hunt through More actions (#3106).
    await expect.poll(() => page.getByRole('button', { name: 'Edit everywhere…' }).count()).toBeGreaterThan(0);
    expect(await page.getByText(/from Insert/).count()).toBe(0);
  });

  it('offers only to edit the design once this is its only placement (#3166)', async () => {
    await show(s);
    const onPage = (id: string) =>
      Object.values(s.pages[id].nodes).find((n) => n.kind === 'instance' && n.definitionId === definitionId)!.id;
    await page.evaluate(
      (ops) => (globalThis as unknown as Editor).change(ops),
      [
        { type: 'node.remove', owner: { kind: 'page', id: contact }, nodeId: onPage(contact) },
        { type: 'node.remove', owner: { kind: 'page', id: s.site.homePageId }, nodeId: onPage(s.site.homePageId) }
      ]
    );
    await expect
      .poll(contentNote)
      .toBe('This section has no settings of its own: its content is part of its design. Choose Edit everywhere… to change its design.');
    // Nor a Make unique button beside the note (#3106).
    const content = page
      .locator('#dock-panel-inspect .section')
      .filter({ has: page.locator('.section-head', { hasText: /^Content/ }) })
      .locator('.section-body');
    expect(await content.getByRole('button', { name: 'Edit everywhere…' }).count()).toBe(1);
    expect(await content.getByRole('button', { name: 'Make unique…' }).count()).toBe(0);
  });

  type View = {
    modal: unknown;
    definitionMode: { definitionId: string; returnPageId: string } | null;
    selection: { owner: unknown; instancePath: string[]; nodeId: string } | null;
    rightTab: string;
    copy: { name: string; root: string } | null;
  };
  const view = () => page.evaluate(() => (globalThis as unknown as { view: () => View }).view());
  const makeUnique = async (delivery?: string) => {
    await show(s, { modal: { kind: 'make-unique', owner: { kind: 'page', id: about }, nodeId: placed, definitionId } });
    if (delivery) await page.evaluate((d) => ((globalThis as unknown as { delivery: string }).delivery = d), delivery);
    const dialog = page.getByRole('dialog', { name: 'Make unique' });
    await dialog.getByLabel('Name for the copy').fill('Promo for About');
    await dialog.getByRole('button', { name: 'Make unique', exact: true }).click();
  };

  it('opens the copy’s design on this placement once Make unique lands, with no second confirmation (#3166)', async () => {
    await makeUnique();
    await expect.poll(async () => (await view()).modal).toBeNull();
    const v = await view();
    expect(v.definitionMode?.returnPageId).toBe(about);
    expect(v.definitionMode?.definitionId).not.toBe(definitionId);
    expect(v.copy?.name).toBe('Promo for About');
    // The copy's whole design is selected, on this placement.
    expect(v.selection).toEqual({ owner: { kind: 'page', id: about }, instancePath: [placed], nodeId: v.copy?.root });
    expect(v.rightTab).toBe('inspect');
    expect(await page.getByRole('dialog').count()).toBe(0);
  });

  it('waits for the project to show the copy when the answer arrives first', async () => {
    await makeUnique('reply-first');
    await expect.poll(async () => (await view()).definitionMode?.returnPageId ?? null).toBe(about);
  });

  it('only closes when the placement no longer shows the copy by the time the answer arrives', async () => {
    await makeUnique('held');
    await page.waitForFunction(() => typeof (globalThis as unknown as { answer?: unknown }).answer === 'function');
    // An Undo arriving first: the placement shows the original again.
    await page.evaluate(([ops]) => (globalThis as unknown as Editor).change(ops), [
      [{ type: 'instance.swapComponent', owner: { kind: 'page', id: about }, nodeId: placed, definitionId }]
    ] as const);
    await page.evaluate(() => (globalThis as unknown as { answer: () => void }).answer());
    await expect.poll(async () => (await view()).modal).toBeNull();
    expect((await view()).definitionMode).toBeNull();
  });

  it('offers no design actions in Content mode, which keeps the design as it is', async () => {
    await show({ ...s, manifest: { ...s.manifest, editingMode: 'content' } });
    await expect.poll(contentNote).toBe('This section has no settings of its own: its content is part of its design.');
    // Style is left out, and so is the header's jump to it (#5243).
    const inspector = page.locator('#dock-panel-inspect');
    expect(await inspector.locator('.section-head', { hasText: /^Style/ }).count()).toBe(0);
    expect(
      await inspector
        .locator('.insp-head')
        .getByRole('button', { name: /^Style/ })
        .count()
    ).toBe(0);
  });

  it('goes to Style from the header while the section is there', async () => {
    await show(s);
    const jump = page.locator('#dock-panel-inspect .insp-head').getByRole('button', { name: /^Style/ });
    await expect.poll(() => jump.count()).toBe(1);
    await jump.click();
    const style = page.locator('#dock-panel-inspect .section').filter({ has: page.locator('.section-head', { hasText: /^Style/ }) });
    await expect.poll(() => style.locator('.section-head').first().getAttribute('aria-expanded')).toBe('true');
  });

  it('offers no actions in a project open read-only', async () => {
    await show(s);
    await page.evaluate(() => (globalThis as unknown as { readOnly: () => void }).readOnly());
    await expect.poll(contentNote).toBe('This section has no settings of its own: its content is part of its design.');
    // Style still shows, read-only, so the header still goes there (#5243).
    expect(
      await page
        .locator('#dock-panel-inspect .insp-head')
        .getByRole('button', { name: /^Style/ })
        .count()
    ).toBe(1);
    expect(
      await page
        .locator('#dock-panel-inspect .insp-head')
        .getByRole('button', { name: /^Edit everywhere/ })
        .count()
    ).toBe(0);
  });

  const set = (patch: Record<string, unknown>) =>
    page.evaluate((p) => (globalThis as unknown as { set: (p: unknown) => void }).set(p), patch);
  const developer = (on: boolean) => set({ settings: { developerMode: on, ai: { enabled: true } } });

  it('offers Edit code in the header of a selected code component of the project’s own, in Developer mode (#4120)', async () => {
    let r = applyOperations(s, [{ type: 'component.createCode', name: 'Ticker', source: '<p>Tick</p>\n' }]);
    const ticker = r.results[0].definitionId as string;
    r = applyOperations(r.state, [{ type: 'node.insert', owner: { kind: 'page', id: about }, parentId: null, definitionId: ticker }]);
    const nodeId = r.results[0].nodeId as string;
    await show(r.state, { selection: { owner: { kind: 'page', id: about }, instancePath: [], nodeId } });
    const head = page.locator('#dock-panel-inspect .insp-head');
    const editCode = page.getByRole('button', { name: 'Edit code', exact: true });
    await developer(false);
    expect(await editCode.count()).toBe(0);

    await developer(true);
    await expect.poll(() => head.getByRole('button', { name: 'Edit code', exact: true }).count()).toBe(1);
    // One button, with the Component section open too.
    const section = page.locator('#dock-panel-inspect .section').filter({ has: page.locator('.section-head', { hasText: /^Component/ }) });
    await section.locator('.section-head').first().click();
    expect(await editCode.count()).toBe(1);
    await editCode.press('Enter');
    expect((await view()).modal).toEqual({ kind: 'source', definitionId: ticker });

    // Nor to change from a read-only project's header, where the Component section keeps the way to read it.
    await set({ modal: null, snapshot: { workspaceKey: 'w', revision: 1, state: r.state, readOnly: { reason: 'Held.' } } });
    await expect.poll(() => head.getByRole('button', { name: 'Edit code', exact: true }).count()).toBe(0);
    await set({ snapshot: { workspaceKey: 'w', revision: 1, state: r.state } });

    // A theme's code component is not the project's own.
    const themed = structuredClone(r.state);
    themed.components[ticker] = { ...themed.components[ticker], owner: 'theme' };
    await set({ snapshot: { workspaceKey: 'w', revision: 1, state: themed } });
    await expect.poll(() => head.getByRole('button', { name: 'Edit code', exact: true }).count()).toBe(0);
    await set({ snapshot: { workspaceKey: 'w', revision: 1, state: r.state } });

    // A design of elements has no code to edit there.
    await set({ modal: null, selection: aboutRef });
    await expect.poll(() => editCode.count()).toBe(0);
  });

  it('offers Edit code on a code component placed in a design, selected in Component Studio (#4120)', async () => {
    let r = applyOperations(s, [{ type: 'component.createCode', name: 'Ticker', source: '<p>Tick</p>\n' }]);
    const ticker = r.results[0].definitionId as string;
    const owner = { kind: 'component' as const, id: definitionId };
    const design = r.state.components[definitionId];
    if (design.kind !== 'managed') throw new Error('a design of elements');
    r = applyOperations(r.state, [
      { type: 'node.insert', owner, parentId: design.tree!.rootIds[0], slot: 'content', definitionId: ticker }
    ]);
    const nodeId = r.results[0].nodeId as string;
    await show(r.state, { definitionMode: { definitionId, returnPageId: about }, selection: { owner, instancePath: [], nodeId } });
    await developer(true);
    await page.locator('#dock-panel-inspect .insp-head').getByRole('button', { name: 'Edit code', exact: true }).click();
    expect((await view()).modal).toEqual({ kind: 'source', definitionId: ticker });
  });

  it('offers New code component in Create component, in Developer mode (#4120)', async () => {
    await show(s, { modal: { kind: 'new-component' } });
    const dialog = page.getByRole('dialog', { name: 'Create component' });
    await dialog.waitFor();
    await developer(false);
    expect(await dialog.getByRole('button', { name: 'New code component' }).count()).toBe(0);
    expect(await dialog.getByText('Writing the Svelte yourself?').count()).toBe(0);
    await developer(true);
    await dialog.getByRole('button', { name: 'New code component' }).click();
    expect(((await view()).modal as { kind: string }).kind).toBe('new-code');
  });
});

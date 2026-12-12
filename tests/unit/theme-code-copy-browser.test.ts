/**
 * An editable copy of a theme code component (#3463), as the editor offers it: from a placement in the Inspector (that
 * placement switches), for every placement (a choice that names how many), and from a theme section in Insert that the
 * project hasn't placed (nothing switches). Each copy opens in the code workspace, and without Developer mode each says
 * what it needs and offers Settings at its switch. The real Inspector, Insert panel, dialogs and store run in a real
 * browser, over a project the engine made.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import { getTheme, listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
// Bundled from a string below, which Vitest's import graph can't see: these let a change to them pick this test.
import '../../src/renderer/src/panels/Inspector.tsx?raw';
import.meta.glob('../../src/renderer/src/panels/inspector/*', { query: '?raw', eager: true });
import '../../src/renderer/src/panels/InsertPanel.tsx?raw';
import '../../src/renderer/src/panels/Dialogs.tsx?raw';
import '../../src/renderer/src/lib/editable-copy.ts?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://theme-code-copy.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { InsertPanel } from ${renderer('panels/InsertPanel')};`,
  `import { DuplicateComponentModal, EditDefinitionModal, MakeUniqueModal } from ${renderer('panels/Dialogs')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { keepViewValid } from ${JSON.stringify(resolve('src/shared/model'))};`,
  `import { applyOperations } from ${JSON.stringify(resolve('src/pipeline/apply'))};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'window.packs = (list) => registerPacks(list);',
  "const root = createRoot(document.getElementById('root'));",
  // The dialogs, opened as the Inspector and Insert open them.
  'function Modals() {',
  '  const m = useStore((s) => s.modal);',
  "  if (m?.kind === 'make-unique') return h(MakeUniqueModal, m);",
  "  if (m?.kind === 'edit-definition') return h(EditDefinitionModal, { target: m.ref });",
  "  if (m?.kind === 'duplicate-component') return h(DuplicateComponentModal, { definitionId: m.definitionId, openedIn: m.workspaceKey });",
  '  return null;',
  '}',
  'window.view = () => { const s = useStore.getState(); return { modal: s.modal, state: s.snapshot.state }; };',
  'window.engineApply = async ({ operations }) => {',
  '  const r = applyOperations(useStore.getState().snapshot.state, operations);',
  '  const s = useStore.getState();',
  '  const revision = s.snapshot.revision + 1;',
  '  flushSync(() => useStore.setState({ snapshot: { ...s.snapshot, revision, state: r.state }, ...keepViewValid(r.state, s) }));',
  '  return { ok: true, revision, results: r.results };',
  '};',
  'window.show = (state, patch, panel) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', revision: 1, state }, pageId: state.site.homePageId, selection: null, leftTab: 'insert', mode: 'edit', ...patch }));",
  "  flushSync(() => root.render(h('div', null, panel === 'insert' ? h('div', { id: 'dock-panel-insert' }, h(InsertPanel)) : h('div', { id: 'dock-panel-inspect' }, h(Inspector)), h(Modals))));",
  '};'
].join('\n');

/** The preload bridge: an edit goes to the engine, and every other call is a promise that never settles. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'project.apply' ? window.engineApply(args[0]) : new Promise(() => {}))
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
        name: 'theme-code-copy',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The editor did not bundle');
  return chunk.code;
}

/** A business site whose Home page places its first theme code section three times. */
function project() {
  const start = createStarterState('business', 'Copies', false);
  const owner = { kind: 'page' as const, id: start.site.homePageId };
  const home = start.pages[owner.id];
  const first = home.rootIds
    .map((id) => home.nodes[id])
    .find(
      (n): n is InstanceNode =>
        n.kind === 'instance' &&
        start.components[n.definitionId]?.owner === 'theme' &&
        start.components[n.definitionId]?.kind === 'code' &&
        start.components[n.definitionId]?.category !== 'shell'
    )!;
  const s: ProjectState = applyOperations(start, [
    { type: 'node.duplicate', owner, nodeId: first.id },
    { type: 'node.duplicate', owner, nodeId: first.id }
  ]).state;
  const definitionId = first.definitionId;
  const placements = () =>
    Object.values(s.pages[owner.id].nodes).filter((n): n is InstanceNode => n.kind === 'instance' && n.definitionId === definitionId);
  // A section of the theme the starter never placed: in Insert, not in the project.
  const unplaced = getTheme(s.site.themeId).components.find(
    (d) => d.kind === 'code' && d.category !== 'shell' && !Object.hasOwn(s.components, d.id)
  )!;
  return { s, owner, node: first, definitionId, name: s.components[definitionId].name, count: placements().length, unplaced };
}

describe.skipIf(!browserInstalled)('an editable copy of a theme code component (#3463)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { s, owner, node, definitionId, name, count, unplaced } = project();
  const selection = { owner, instancePath: [], nodeId: node.id };

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 900, height: 1000 } });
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

  type View = { modal: { kind: string; definitionId?: string; focus?: string } | null; state: ProjectState };
  const view = () => page.evaluate(() => (globalThis as unknown as { view: () => View }).view());
  const show = (patch: Record<string, unknown>, panel: 'inspect' | 'insert' = 'inspect', developerMode = true) =>
    page.evaluate(
      ([state, p, panelName]) => (globalThis as unknown as { show: (s: unknown, p: unknown, n: string) => void }).show(state, p, panelName),
      [s, { settings: { developerMode }, ...patch }, panel] as const
    );
  const homeUses = (st: ProjectState, id: string) =>
    Object.values(st.pages[owner.id].nodes)
      .filter((n) => n.kind === 'instance' && n.definitionId === id)
      .map((n) => n.id);

  it('offers a copy for this placement and one for every placement in the Inspector while Developer mode is off', async () => {
    await show({ selection }, 'inspect', false);
    const actions = page.locator('#dock-panel-inspect');
    await actions
      .locator('.section-head', { hasText: /^Component/ })
      .first()
      .click();
    const all = actions.getByRole('button', { name: `Switch ${count === 2 ? 'both' : `all ${count}`} to a copy…` });
    await expect.poll(() => all.count()).toBe(1);
    // A copy made from a placement switches it: a copy that moves nothing is made from Insert, not offered here.
    expect(await actions.getByRole('button', { name: /Duplicate component…|Make an editable copy…/ }).count()).toBe(0);
    await all.click();
    expect((await view()).modal).toMatchObject({ kind: 'edit-definition', ref: selection });
    await expect
      .poll(() =>
        page
          .getByRole('dialog')
          .getByText(/which needs Developer mode\.$/)
          .count()
      )
      .toBe(1);
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    await actions.getByRole('button', { name: 'Make unique…' }).click();
    expect((await view()).modal).toMatchObject({ kind: 'make-unique', owner, nodeId: node.id, definitionId });
  });

  it('says what a copy needs without Developer mode, and opens Settings at its switch', async () => {
    await show({ selection, modal: { kind: 'make-unique', owner, nodeId: node.id, definitionId } }, 'inspect', false);
    const dialog = page.getByRole('dialog', { name: 'Make unique' });
    await expect
      .poll(() =>
        dialog
          .getByText(
            `“${name}” is a code component. A copy of it is a new code component whose Svelte source you edit, which needs Developer mode.`
          )
          .count()
      )
      .toBe(1);
    expect(await dialog.getByRole('button', { name: 'Make unique', exact: true }).count()).toBe(0);
    await dialog.getByRole('button', { name: 'Open Developer mode settings' }).click();
    expect((await view()).modal).toEqual({ kind: 'settings', tab: 'general', focus: 'developer-mode' });
    expect(Object.keys((await view()).state.components)).toEqual(Object.keys(s.components));
  });

  it('switches only this placement to a copy made from it, and opens the copy in the code workspace', async () => {
    await show({ selection, modal: { kind: 'make-unique', owner, nodeId: node.id, definitionId } });
    const dialog = page.getByRole('dialog', { name: 'Make unique' });
    await dialog.getByLabel('Name for the copy').fill('My hero');
    await dialog.getByRole('button', { name: 'Make unique', exact: true }).click();
    await expect.poll(async () => (await view()).modal?.kind).toBe('source');
    const { modal, state } = await view();
    const copy = state.components[modal!.definitionId!];
    expect(copy).toMatchObject({ name: 'My hero', kind: 'code', owner: 'project', provenance: { forkedFrom: definitionId } });
    expect(homeUses(state, copy.id)).toEqual([node.id]);
    expect(homeUses(state, definitionId)).toHaveLength(count - 1);
  });

  it('names how many placements switch to a copy for every placement, then opens it in the code workspace', async () => {
    await show({ selection, modal: { kind: 'edit-definition', ref: selection } });
    // Two are "both", never "all 2".
    const every = count === 2 ? 'both' : `all ${count}`;
    const dialog = page.getByRole('dialog', { name: `Switch ${every} placements to a copy of ${name}?` });
    const lead = `${every.charAt(0).toUpperCase()}${every.slice(1)} placements switch to it.`;
    await expect.poll(() => dialog.getByText(lead, { exact: false }).count()).toBe(1);
    await dialog.getByRole('button', { name: `Switch ${every} and edit` }).click();
    await expect.poll(async () => (await view()).modal?.kind).toBe('source');
    const { modal, state } = await view();
    const copy = state.components[modal!.definitionId!];
    expect(copy).toMatchObject({ kind: 'code', owner: 'project', provenance: { forkedFrom: definitionId } });
    expect(homeUses(state, copy.id)).toHaveLength(count);
    expect(homeUses(state, definitionId)).toEqual([]);
  });

  it('copies a theme section the project has not placed from Insert, moving nothing, and opens it in the code workspace', async () => {
    await show({}, 'insert');
    const tile = page.locator('#dock-panel-insert .insert-tile.section', { hasText: unplaced.name }).first();
    await tile.click({ button: 'right' });
    await page.getByRole('menuitem', { name: /Make an editable copy…/ }).dispatchEvent('click');
    const dialog = page.getByRole('dialog', { name: 'Make an editable copy' });
    await dialog.getByRole('button', { name: 'Make a copy', exact: true }).click();
    await expect.poll(async () => (await view()).modal?.kind).toBe('source');
    const { modal, state } = await view();
    const copy = state.components[modal!.definitionId!];
    expect(copy).toMatchObject({ name: `${unplaced.name} copy`, kind: 'code', owner: 'project', provenance: { forkedFrom: unplaced.id } });
    expect(state.components[unplaced.id]).toMatchObject({ owner: 'theme' });
    expect(homeUses(state, copy.id)).toEqual([]);
    expect(state.pages).toEqual(s.pages);
  });

  it('says in Insert that a copy needs Developer mode while it is off', async () => {
    await show({}, 'insert', false);
    await page.locator('#dock-panel-insert .insert-tile.section', { hasText: unplaced.name }).first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: /Make an editable copy…/ }).dispatchEvent('click');
    const dialog = page.getByRole('dialog', { name: 'Make an editable copy' });
    await expect.poll(() => dialog.getByText(/which needs Developer mode\.$/).count()).toBe(1);
    expect(await dialog.getByRole('button', { name: 'Make a copy', exact: true }).count()).toBe(0);
    await dialog.getByRole('button', { name: 'Open Developer mode settings' }).click();
    const after = await view();
    expect(after.modal).toEqual({ kind: 'settings', tab: 'general', focus: 'developer-mode' });
    // Nothing was installed or copied.
    expect(Object.keys(after.state.components)).toEqual(Object.keys(s.components));
  });
});

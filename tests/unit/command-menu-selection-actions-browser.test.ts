/**
 * The selection's actions in the Command menu (#4196): Duplicate, Delete, Move up and down, Wrap in a Stack and Ungroup
 * run what their shortcuts run, on the selection or the layers selected together, and say why when they can't; and a
 * command shows the Inspector in the right panel.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { EditOperation } from '@shared/ops';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://command-menu-selection-actions.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

/** A blank site: a Section on Home holding a heading, a Stack of two buttons and a paragraph, then a second Section. */
function project() {
  const state = createStarterState('blank', 'Blank', false);
  const owner = { kind: 'page' as const, id: state.site.homePageId };
  const inside = { type: 'node.insert' as const, owner, parentId: 'n_section', slot: 'content' };
  const ops: EditOperation[] = [
    { type: 'node.insert', newNodeId: 'n_section', owner, componentId: 'layout.section' },
    { ...inside, newNodeId: 'n_heading', primitive: 'heading', text: 'Visit us' },
    { ...inside, newNodeId: 'n_book', primitive: 'button', text: 'Book' },
    { ...inside, newNodeId: 'n_call', primitive: 'button', text: 'Call' },
    { ...inside, newNodeId: 'n_after', primitive: 'paragraph', text: 'Open daily' },
    { type: 'node.insert', newNodeId: 'n_other', owner, componentId: 'layout.section' }
  ];
  const built = applyOperations(state, ops).state;
  const wrapped = applyOperations(built, [{ type: 'node.wrap', owner, nodeIds: ['n_book', 'n_call'], primitive: 'stack' }]);
  return { state: wrapped.state, stack: wrapped.results[0].nodeId as string };
}

// The menu over a toolbar button and a Layers row it can be opened from.
const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { CommandMenu } from ${renderer('panels/CommandMenu')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'const state = window.__project;',
  'window.__store = useStore;',
  'const home = state.site.homePageId;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', pageId: home, rightTab: 'inspect', dockOpen: true, keptSamples: [], snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [], history: { canUndo: false, canRedo: false, entries: [] } } }));",
  "function Modals() { const kind = useStore((s) => s.modal?.kind); return kind === 'cmdk' ? h(CommandMenu) : null; }",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', { className: 'editor' }, h('button', { id: 'opener' }, 'Home'), h('div', { className: 'layers-tree' }, h('div', { id: 'row', role: 'treeitem', tabIndex: 0 }, 'Button'), h('div', { id: 'made', role: 'treeitem', tabIndex: -1, 'data-primary': 'true' }, 'Stack')), h(Modals))));"
].join('\n');

/** The preload bridge: every call answers nothing, but an edit, which is kept and answered as landed. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__applies = [];
  const project = new Proxy({}, { get: (_, key) =>
    key === 'apply' ? async (batch) => {
      window.__applies.push(batch);
      return { ok: true, revision: 2, entryId: 'e' + window.__applies.length, results: batch.operations.map(() => ({ nodeId: 'n_made' })) };
    }
    : any('project.' + String(key)) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' ? undefined : any(String(key))) });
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
        name: 'command-menu-selection-actions',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the command menu did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

describe.skipIf(!browserInstalled)('the selection’s actions in the command menu (#4196)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  const errors: string[] = [];
  const fixture = project();
  const json = JSON.stringify(fixture.state).replace(/</g, '\\u003c');
  const packs = JSON.stringify(listThemes()).replace(/</g, '\\u003c');
  const owner = { kind: 'page', id: fixture.state.site.homePageId };

  beforeAll(async () => {
    [built] = await Promise.all([bundle(), chromium.launch({ headless: true }).then((b) => (browser = b))]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    errors.length = 0;
    await page?.context().close();
    page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })).newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json}; window.__packs = ${packs};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
  });

  const search = () => page.getByRole('combobox', { name: 'Search pages, sections, content and commands' });
  const set = (patch: object) => page.evaluate(`window.__store.setState(${JSON.stringify(patch)})`);
  /** Select a layer, or several side by side with the first leading. */
  const select = (...ids: string[]) =>
    set({
      selection: { owner, instancePath: [], nodeId: ids[0] },
      layerSet: ids.length > 1 ? { owner, ids, anchor: ids[0] } : null
    });
  const open = async (query: string, from = '#opener') => {
    await page.locator(from).focus();
    await set({ modal: { kind: 'cmdk' } });
    await search().fill(query);
  };
  /** The row labelled exactly `label`. */
  const row = (label: string) =>
    page.getByRole('option').filter({ has: page.locator('.cmdk-label', { hasText: new RegExp(`^${label}$`) }) });
  const applies = () => page.evaluate<Array<{ operations: Array<Record<string, unknown>> }>>('window.__applies');
  /** Search `label`, check it is the row Enter runs and shows a shortcut, run it, and answer the change it sent. */
  const run = async (label: string, from?: string) => {
    const before = (await applies()).length;
    await open(label.toLowerCase(), from);
    const target = row(label);
    await target.waitFor();
    expect(await search().getAttribute('aria-activedescendant')).toBe(await target.getAttribute('id'));
    expect(await target.locator('kbd').count()).toBe(1);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await applies()).length).toBe(before + 1);
    return (await applies())[before].operations;
  };
  /** Search `label` and check it is listed unavailable for `reason`, and that Enter and a click send nothing. */
  const refused = async (label: string, reason: string) => {
    await open(label.toLowerCase());
    const target = row(label);
    await target.waitFor();
    await expect.poll(() => target.locator('.hint').allTextContents()).toEqual([reason]);
    expect(await target.getAttribute('aria-disabled')).toBe('true');
    const before = (await applies()).length;
    await target.click({ force: true });
    expect((await applies()).length).toBe(before);
    await set({ modal: null });
    await search().waitFor({ state: 'detached' });
  };
  const ALL = ['Duplicate', 'Delete', 'Move up', 'Move down', 'Wrap in a Stack', 'Ungroup'];

  it('moves the selection up and down as its keys do', async () => {
    await select('n_heading');
    await refused('Move up', 'Already first');
    expect(await run('Move down')).toMatchObject([{ type: 'node.move', nodeId: 'n_heading', index: 1 }]);
    await select('n_after');
    await refused('Move down', 'Already last');
  });

  it('duplicates and deletes the layers selected together, each as one change', async () => {
    await select('n_heading');
    expect(await run('Duplicate')).toMatchObject([{ type: 'node.duplicate', nodeId: 'n_heading' }]);
    await select('n_heading', fixture.stack);
    expect((await run('Duplicate')).map((op) => op.type)).toEqual(['node.duplicate', 'node.duplicate']);
    await select('n_heading', fixture.stack);
    expect(await run('Delete')).toMatchObject([
      { type: 'node.remove', nodeId: expect.any(String) },
      { type: 'node.remove', nodeId: expect.any(String) }
    ]);
    expect(errors).toEqual([]);
  });

  it('wraps and ungroups from the menu', async () => {
    await select('n_heading');
    expect(await run('Wrap in a Stack')).toMatchObject([{ type: 'node.wrap', nodeIds: ['n_heading'], primitive: 'stack' }]);
    await select(fixture.stack);
    expect(await run('Ungroup')).toMatchObject([{ type: 'node.unwrap', nodeIds: [fixture.stack] }]);
    await select('n_heading');
    await refused('Ungroup', 'Nothing to ungroup');
    await select('n_section');
    await refused('Wrap in a Stack', 'Not for a whole section');
    expect(errors).toEqual([]);
  });

  it('hands focus on to what it made when opened from Layers', async () => {
    await select('n_heading');
    await run('Wrap in a Stack', '#row');
    await expect.poll(() => page.evaluate('document.activeElement?.id')).toBe('made');
  });

  it('lists each action unavailable, with the reason, where it cannot apply', async () => {
    for (const label of ALL) await refused(label, 'Nothing selected');
    await select('n_heading');
    await set({ mode: 'preview' });
    for (const label of ALL) await refused(label, 'Edit mode only');
    await set({ mode: 'edit', workspace: 'seo' });
    await refused('Duplicate', 'Not in the SEO view');
    await set({ workspace: null });
    await page.evaluate(`window.__store.setState((s) => ({ snapshot: { ...s.snapshot, readOnly: { reason: 'Elsewhere' } } }))`);
    await refused('Delete', 'Read-only');
    await page.evaluate(
      `window.__store.setState((s) => ({ snapshot: { ...s.snapshot, readOnly: undefined, state: { ...s.snapshot.state, manifest: { ...s.snapshot.state.manifest, editingMode: 'content' } } } }))`
    );
    for (const label of ALL) await refused(label, 'Locked in Content mode');
    expect(errors).toEqual([]);
  });

  it('shows the Inspector from Site styles and from a hidden panel', async () => {
    const right = () => page.evaluate('[window.__store.getState().rightTab, window.__store.getState().dockOpen]');
    for (const from of [
      { rightTab: 'styles', dockOpen: true },
      { rightTab: 'inspect', dockOpen: false }
    ]) {
      await set(from);
      await open('inspector');
      await row('Inspector').waitFor();
      await page.keyboard.press('Enter');
      await expect.poll(right).toEqual(['inspect', true]);
    }
    await open('inspector');
    await expect.poll(() => row('Inspector').locator('.hint').allTextContents()).toEqual(['Already open']);
    expect(errors).toEqual([]);
  });
});

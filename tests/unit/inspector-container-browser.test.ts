/**
 * A basic container's Inspector leads with how to fill it (#4942): an empty column a 2 columns layout makes opens with
 * Add element, which opens Insert with the column still selected, while its HTML tag and Interaction group wait under
 * Advanced, whose summary names a tag other than a plain container's. A tag that needs putting right stays in Content.
 * The real Inspector and store run in a real browser, over a project the engine made.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ElementNode, ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { insertOps, insertSelection } from '@shared/insert-at';
import { projectDesign } from './fixtures/packs';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://inspector-container.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  // As the editor does before it first renders.
  'window.packs = (list) => registerPacks(list);',
  'window.leftTab = () => useStore.getState().leftTab;',
  'window.selected = () => useStore.getState().selection?.nodeId ?? null;',
  "const root = createRoot(document.getElementById('root'));",
  'window.show = (state, patch, snap) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', state, ...snap }, pageId: state.site.homePageId, selection: null, leftTab: 'posts', postView: 'write', mode: 'edit', post: null, postPreviewAt: null, seoSubject: null, ...patch }));",
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-inspect' }, h(Inspector))));",
  '};'
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  window.sent = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => { if (path === 'project.apply') window.sent.push(JSON.stringify(args)); return any(''); }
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
        name: 'inspector-container',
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

/** A section on Home holding a 2 columns layout as Insert makes it, a section holding a list, and a container whose tag
 *  a hand edit broke. */
function project() {
  const s0 = createStarterState('business', 'Test Studio', false);
  const home = s0.site.homePageId;
  const owner = { kind: 'page' as const, id: home };
  const r = applyOperations(s0, [
    { type: 'node.insert', newNodeId: 'n_section1', owner, parentId: null, index: 0, componentId: 'layout.section' }
  ]);
  const ops = insertOps({ owner, parentId: 'n_section1', slot: 'content' }, { primitive: 'grid', columns: 2 }, 'element', 'n_columns');
  const s: ProjectState = applyOperations(r.state, ops).state;
  const column = insertSelection(ops, 'n_columns');
  const nodes = s.pages[home].nodes;
  nodes.n_list = { id: 'n_list', kind: 'element', tag: 'ul', children: [], interactionGroup: true } as ElementNode;
  nodes.n_broken = { id: 'n_broken', kind: 'element', tag: 'blink', children: [] } as unknown as ElementNode;
  nodes.n_untagged = { id: 'n_untagged', kind: 'element', children: [] } as unknown as ElementNode;
  s.pages[home].rootIds.push('n_list', 'n_broken', 'n_untagged');
  // A design of two empty columns, as Component Studio edits it.
  const design = projectDesign(s, {
    componentId: 'project.two-columns',
    name: 'Two columns',
    category: 'layout',
    properties: {},
    parts: { root: { nodeId: 'root', label: 'Columns' } },
    build: (b) =>
      b.el('root', 'div', { name: 'Columns', styles: { layout: 'grid' } }, [
        b.el('col1', 'div', { name: 'Column 1', styles: { layout: 'stack' } }, []),
        b.el('col2', 'section', { name: 'Column 2', styles: { layout: 'stack' } }, [])
      ])
  });
  return { s, home, column, design: design.id };
}

describe.skipIf(!browserInstalled)('a basic container’s Inspector (#4942)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { s, home, column, design } = project();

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

  type Win = { show: (a: unknown, b: unknown, c: unknown) => void; leftTab: () => string | null; selected: () => string | null };
  const onPage = async (nodeId: string, snap: Record<string, unknown> = {}, st: ProjectState = s) => {
    await page.evaluate(([st, p, sn]) => (globalThis as unknown as Win).show(st, p, sn), [
      st,
      { leftTab: null, selection: { owner: { kind: 'page', id: home }, instancePath: [], nodeId } },
      snap
    ] as const);
    await page.locator('#dock-panel-inspect .panel-body.insp').waitFor();
  };
  const section = (id: string) => page.locator(`#dock-panel-inspect [data-section="${id}"]`);
  const tag = () => page.locator('#dock-panel-inspect .tag-field select');
  const group = () => page.getByRole('switch', { name: 'Interaction group', exact: true });
  const advancedSummary = () => section('prim-advanced').locator('.section-head').innerText();

  it('leads an empty column’s Content with Add element, and keeps Tag and Interaction group under Advanced', async () => {
    await onPage(column);
    const content = section('prim-content');
    const add = content.getByRole('button', { name: 'Add element', exact: true });
    await add.waitFor();
    // Add element comes first, before any other control in Content.
    expect(await content.locator('.section-body').locator('button, select, input, [role="switch"]').first().textContent()).toContain(
      'Add element'
    );
    // The button comes before the note that says what the container holds.
    expect(await content.locator('.section-body > *').first().textContent()).toContain('Add element');
    expect(await content.innerText()).toContain('A container with 0 items.');
    expect(await content.innerText()).not.toContain('from Insert');
    expect(await tag().count()).toBe(0);
    expect(await group().count()).toBe(0);
    // Advanced, opened, holds both.
    await section('prim-advanced').locator('.section-head').click();
    expect(await section('prim-advanced').locator('.tag-field select').inputValue()).toBe('div');
    expect(await section('prim-advanced').getByRole('switch', { name: 'Interaction group', exact: true }).count()).toBe(1);
    // A plain container's tag goes unsaid in the summary.
    expect(await advancedSummary()).not.toContain('(div)');
  });

  it('opens Insert with the column still selected, for what is added to go inside it', async () => {
    await onPage(column);
    await section('prim-content').getByRole('button', { name: 'Add element', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as Win).leftTab())).toBe('insert');
    expect(await page.evaluate(() => (globalThis as unknown as Win).selected())).toBe(column);
    expect(await page.evaluate(() => (globalThis as unknown as { sent: string[] }).sent.length)).toBe(0);
  });

  it('offers no Add element in a read-only project, and says to use Insert instead', async () => {
    await onPage(column, { readOnly: true });
    const content = section('prim-content');
    expect(await content.getByRole('button', { name: 'Add element', exact: true }).count()).toBe(0);
    expect(await content.innerText()).toContain('add elements inside it from Insert');
  });

  it('offers no Add element in Content mode, where nothing is inserted', async () => {
    await onPage(column, {}, { ...s, manifest: { ...s.manifest, editingMode: 'content' } });
    await section('prim-content').waitFor();
    expect(await section('prim-content').getByRole('button', { name: 'Add element', exact: true }).count()).toBe(0);
  });

  it('names a tag other than a plain container’s, and an Interaction group, in the Advanced summary', async () => {
    await onPage('n_list');
    expect(await section('prim-content').getByRole('button', { name: 'Add element', exact: true }).count()).toBe(0);
    expect(await tag().count()).toBe(0);
    const summary = await advancedSummary();
    expect(summary).toContain('Bulleted list (ul)');
    expect(summary).toContain('Interaction group');
  });

  describe('in Component Studio', () => {
    const inDesign = async (nodeId: string) => {
      await page.evaluate(([st, p]) => (globalThis as unknown as Win).show(st, p, {}), [
        s,
        {
          leftTab: null,
          definitionMode: { definitionId: design },
          selection: { owner: { kind: 'component', id: design }, instancePath: [], nodeId }
        }
      ] as const);
      await page.locator('#dock-panel-inspect .panel-body.insp').waitFor();
    };

    it('leads a column of the design with Add element, its tag and Interaction group under Advanced', async () => {
      await inDesign('col1');
      const content = section('def-content');
      await content.getByRole('button', { name: 'Add element', exact: true }).waitFor();
      // Nothing here is filled in per placement or per item, so the header says neither.
      expect(await content.locator('.section-head').innerText()).not.toMatch(/Each|placement/);
      expect(await content.locator('.tag-field select').count()).toBe(0);
      expect(await tag().count()).toBe(0);
      await section('def-advanced').locator('.section-head').click();
      expect(await section('def-advanced').locator('.tag-field select').inputValue()).toBe('div');
      expect(await section('def-advanced').getByRole('switch', { name: 'Interaction group', exact: true }).count()).toBe(1);
      await content.getByRole('button', { name: 'Add element', exact: true }).click();
      await expect.poll(() => page.evaluate(() => (globalThis as unknown as Win).leftTab())).toBe('insert');
      expect(await page.evaluate(() => (globalThis as unknown as Win).selected())).toBe('col1');
      await section('def-advanced').locator('.tag-field select').selectOption('section');
      await expect
        .poll(() => page.evaluate(() => (globalThis as unknown as { sent: string[] }).sent.map((a) => JSON.parse(a)[0].operations)))
        .toEqual([[{ type: 'node.setContent', owner: { kind: 'component', id: design }, nodeId: 'col1', field: 'tag', value: 'section' }]]);
    });

    it('names a column’s tag other than a plain container’s in the Advanced summary', async () => {
      await inDesign('col2');
      expect(await section('def-content').getByRole('button', { name: 'Add element', exact: true }).count()).toBe(0);
      expect(await section('def-advanced').locator('.section-head').innerText()).toContain('Section (section)');
    });
  });

  it('keeps a tag that needs putting right in Content, where it can be seen', async () => {
    await onPage('n_broken');
    expect(await section('prim-content').locator('.tag-field select').count()).toBe(1);
    expect(await section('prim-content').innerText()).toContain('isn’t a tag this container can use');
    // And a container with no tag at all.
    await onPage('n_untagged');
    expect(await section('prim-content').locator('.tag-field select').count()).toBe(1);
    expect(await section('prim-content').innerText()).toContain('This has no tag.');
  });
});

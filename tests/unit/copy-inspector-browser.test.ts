/**
 * A live session's copy editor's Inspector (#1318): only the words of a page's own text, and the copy and pictures of
 * a placed section the host grants, with nothing structural, no styles, and no way to add, remove or mark a picture
 * decorative. The real Inspector and store run in a real browser, over a project the engine made.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ElementRef, InstanceNode, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { copyEditableProps } from '@engine/copy-editor';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://copy-inspector.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { openContentMatch } from ${renderer('panels/FindReplace')};`,
  `import { findContent } from ${JSON.stringify(resolve('src/shared/find-content'))};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  // As the editor does before it first renders.
  'window.packs = (list) => registerPacks(list);',
  "const root = createRoot(document.getElementById('root'));",
  'window.show = (state, patch) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', state }, pageId: state.site.homePageId, selection: null, leftTab: 'posts', postView: 'write', mode: 'edit', post: null, postPreviewAt: null, seoSubject: null, ...patch }));",
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-inspect' }, h(Inspector))));",
  '};',
  // Find and replace's Open, for the first match of `query` in a table field of `kind` (#3458).
  'window.reveal = (query, kind) => {',
  '  const match = findContent(useStore.getState().snapshot.state, query).find((m) => m.field.source?.kind === kind);',
  '  if (!match) throw new Error(`No ${kind} match for ${query}`);',
  '  openContentMatch(match.field);',
  '};',
  // The host's project changing while the guest types, as a live session sends it.
  'window.hostChanged = (state, revision) => useStore.setState((s) => ({ snapshot: { ...s.snapshot, state, revision } }));',
  'window.held = () => useStore.getState().heldEdits.map((h) => ({ phase: h.phase, label: h.label }));',
  // The edits the editor sends, and an answer that changes nothing.
  'window.sent = [];',
  'const bridge = window.builder;',
  "const project = new Proxy(bridge.project, { get: (t, k) => (k === 'apply' ? (batch, opts) => (window.sent.push({ batch, opts }), Promise.resolve({ ok: false, revision: 7, error: { code: 'CANCELLED', message: 'Not sent.', recoverable: false } })) : bridge.project[k]) });",
  "window.builder = new Proxy(bridge, { get: (t, k) => (k === 'project' ? project : bridge[k]) });"
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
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
        name: 'copy-inspector',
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

/** The business starter with a paragraph of the page's own on top, and its Split hero showing a library picture. */
function project() {
  const s0 = createStarterState('business', 'Test Studio', false);
  s0.assets.assets.pic1 = {
    id: 'pic1',
    name: 'Studio',
    file: 'static/assets/pic1.png',
    mime: 'image/png',
    bytes: 1,
    hash: 'pic1',
    kind: 'image',
    createdAt: '2026-01-01T00:00:00.000Z'
  };
  const home = s0.site.homePageId;
  const owner = { kind: 'page' as const, id: home };
  const hero = s0.pages[home].rootIds.find(
    (id) => s0.components[(s0.pages[home].nodes[id] as InstanceNode).definitionId]?.componentId === 'hero.split'
  )!;
  const picture = 'pic1';
  const r = applyOperations(s0, [
    { type: 'node.insert', owner, parentId: null, index: 0, primitive: 'paragraph', text: 'Opening hours vary.' },
    { type: 'instance.setProp', owner, nodeId: hero, prop: 'image', value: { assetId: picture, alt: 'The studio' } },
    { type: 'node.insert', owner, parentId: null, index: 1, primitive: 'richtext' },
    { type: 'node.insert', owner, parentId: null, componentId: 'hero.split' },
    { type: 'node.insert', owner, parentId: null, componentId: 'faq.list' }
  ]);
  const rich = r.results[2].nodeId as string;
  let state: ProjectState = applyOperations(r.state, [
    { type: 'node.setContent', owner, nodeId: rich, field: 'text', value: 'Call us or [read the FAQ](https://example.com/faq).' }
  ]).state;
  // A design of the project's own that passes its table, shown in full and offered to Copy Editors, to Foundation's Table block (#3458).
  const step = (ops: EditOperation[]) => {
    const done = applyOperations(state, ops);
    state = done.state;
    return done.results;
  };
  const { definitionId: design, rootNodeId } = step([{ type: 'component.create', name: 'Hours' }])[0] as {
    definitionId: string;
    rootNodeId: string;
  };
  const comp = { kind: 'component' as const, id: design };
  const hours = {
    columns: [
      { id: 'col_day', label: 'Day' },
      { id: 'col_open', label: 'Opens', align: 'end' as const }
    ],
    rows: [
      { id: 'row_mon', cells: { col_day: [{ text: 'Monday' }], col_open: [{ text: '9am' }] } },
      {
        id: 'row_sat',
        cells: {
          col_day: [{ text: 'Saturday' }],
          col_open: [{ text: 'Call to ' }, { text: 'book', link: { type: 'url' as const, target: 'https://example.com/book' } }]
        }
      }
    ]
  };
  const block = step([
    {
      type: 'component.setPropSchema',
      definitionId: design,
      prop: 'hours',
      schema: { type: 'table', label: 'Hours', default: hours, copyEditable: true, published: true }
    },
    { type: 'node.insert', owner: comp, parentId: rootNodeId, componentId: 'block.table' }
  ])[1].nodeId as string;
  step([{ type: 'node.setBinding', owner: comp, nodeId: block, field: 'prop', prop: 'table', binding: { $prop: 'hours' } }]);
  const table = step([{ type: 'node.insert', owner, parentId: null, definitionId: design }])[0].nodeId as string;
  return {
    state,
    home,
    hero,
    paragraph: r.results[0].nodeId as string,
    rich,
    bare: r.results[3].nodeId as string,
    faq: r.results[4].nodeId as string,
    table,
    design
  };
}

describe.skipIf(!browserInstalled)('a copy editor’s Inspector (#1318)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { state, home, hero, paragraph, rich, bare, faq, table, design } = project();
  const grant = { props: copyEditableProps(state), paused: false };
  const at = (nodeId: string, extra: Partial<ElementRef> = {}): ElementRef => ({
    owner: { kind: 'page', id: home },
    instancePath: [],
    nodeId,
    ...extra
  });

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

  /** Show the Inspector to a copy editor with `selection` selected, and read its panel. */
  const show = async (selection: ElementRef | null, paused = false) => {
    const snapshot = {
      workspaceKey: 'remote:join-1',
      state,
      revision: 7,
      diagnostics: [],
      missingAssets: [],
      assetUsage: {},
      conflicts: [],
      recoveryNotes: [],
      runtime: { state: 'starting' },
      history: { canUndo: false, canRedo: false, entries: [] },
      readOnly: {
        reason: paused ? 'The host’s AI is making changes.' : 'You’re a copy editor.',
        canUnlock: false,
        copyOnly: { ...grant, paused }
      }
    };
    await page.evaluate(
      ([snap, sel]) =>
        (globalThis as unknown as { show: (a: unknown, b: unknown) => void }).show((snap as { state: unknown }).state, {
          leftTab: null,
          selection: sel,
          snapshot: snap
        }),
      [snapshot, selection] as const
    );
    const panel = page.locator('#dock-panel-inspect');
    await panel.locator('.panel-body').first().waitFor();
    return panel;
  };

  it('offers a placed section only the copy and picture the host grants, with no styles or layout commands', async () => {
    expect(grant.props[(state.pages[home].nodes[hero] as InstanceNode).definitionId]).toEqual(expect.arrayContaining(['heading', 'image']));
    const panel = await show(at(hero));
    const text = await panel.innerText();
    expect(text).toMatch(/copy editing/);
    expect(await panel.getByLabel('Heading', { exact: true }).count()).toBe(1);
    for (const gone of ['Style', 'Advanced', 'Primary button link', 'Heading level', 'Anchor ID']) expect(text, gone).not.toContain(gone);
    // A button's words, but not where it goes (#2191).
    expect(await panel.getByLabel('Primary button label', { exact: true }).count()).toBe(1);
    // The picture: replaced from the library and described, never removed, imported or marked decorative.
    expect(await panel.getByRole('button', { name: 'Change…' }).count()).toBe(1);
    expect(await panel.getByLabel('Image description').count()).toBe(1);
    expect(await panel.getByRole('button', { name: /^Remove/ }).count()).toBe(0);
    expect(await panel.getByText('Decorative image').count()).toBe(0);
    await panel.getByRole('button', { name: 'Change…' }).click();
    await page.getByRole('dialog').waitFor();
    expect(await page.getByRole('button', { name: /Import/ }).count()).toBe(0);
  });

  it('names each granted field by its property, as Find and replace’s Open looks for it (#2189)', async () => {
    const panel = await show(at(hero));
    // The field Open focuses: a text box inside the property's own anchor.
    expect(await panel.locator('[data-field="heading"]').getByLabel('Heading', { exact: true }).count()).toBe(1);
    expect(await panel.locator('[data-field="image"]').count()).toBe(1);
  });

  it('shows the placement’s copy for a part picked inside it, and a page’s own text by its words', async () => {
    const def = state.components[(state.pages[home].nodes[hero] as InstanceNode).definitionId];
    const part = Object.keys(def.parts).find((p) => p !== 'root') ?? 'root';
    expect(
      await (await show(at(def.parts[part].nodeId, { instancePath: [hero], partId: part }))).getByLabel('Heading', { exact: true }).count()
    ).toBe(1);
    const panel = await show(at(paragraph));
    expect(await panel.getByLabel('Text', { exact: true }).inputValue()).toBe('Opening hours vary.');
    expect(await panel.innerText()).not.toContain('Style');
  });

  it('offers the page’s search title and description with nothing selected, and nothing else of its settings (#2187)', async () => {
    const panel = await show(null);
    const text = await panel.innerText();
    expect(text).toMatch(/Search & sharing/);
    expect(text).toMatch(/Select text or a section on the page to change its words and pictures/);
    for (const label of ['Search title', 'Description'])
      expect(await panel.getByLabel(label, { exact: true }).getAttribute('readonly'), label).toBeNull();
    // Whether search engines list it, its canonical address and its sharing image stay the host's.
    expect(await panel.getByRole('switch', { name: 'Hide from search engines' }).isDisabled()).toBe(true);
    expect(await panel.getByRole('switch', { name: 'Hide from site search' }).isDisabled()).toBe(true);
    for (const gone of ['Title', 'Address', 'Structured data']) expect(await panel.getByLabel(gone, { exact: true }).count(), gone).toBe(0);
    // Paused, they lock too.
    expect(await (await show(null, true)).getByLabel('Search title', { exact: true }).getAttribute('readonly')).not.toBeNull();
  });

  it('says what a copy editor can do with nothing selected, and that the rest is the host’s', async () => {
    expect(await (await show(null)).innerText()).toMatch(/Select text or a section on the page to change its words and pictures/);
    const header = state.site.shell.header.rootIds[0];
    expect(await (await show({ owner: { kind: 'shell', id: 'header' }, instancePath: [], nodeId: header })).innerText()).toMatch(
      /Only the host can change this/
    );
  });

  it('rewords rich text with bold, italic and lists, never its links, headings or quotes (#2191)', async () => {
    const panel = await show(at(rich));
    const tools = panel.getByRole('toolbar', { name: 'Text formatting' });
    for (const offered of ['Bold', 'Italic', 'Bulleted list', 'Numbered list'])
      expect(await tools.getByRole('button', { name: offered }).count(), offered).toBe(1);
    for (const gone of [/link/i, /heading/i, /quote/i])
      expect(await tools.getByRole('button', { name: gone }).count(), gone.source).toBe(0);
  });

  it('rewords each item of a section’s list, in order, but never adds, removes or moves one (#2191)', async () => {
    const node = state.pages[home].nodes[faq] as InstanceNode;
    const items = node.props.items as { id: string; question: string }[];
    expect(grant.props[node.definitionId]).toEqual(expect.arrayContaining(['items.question', 'items.answer']));
    const panel = await show(at(faq));
    // Each item's fields, where Find and replace's Open and a double-click on the page look for them.
    for (const item of items) {
      const row = panel.locator(`[data-field="items"] #list-item-${item.id}`);
      // Foundation's FAQ rows are any heading that opens to formatted text, so the question's field is its Heading.
      expect(
        await row
          .locator('[data-field="question"]')
          .getByLabel(/^Heading/)
          .inputValue()
      ).toBe(item.question);
      expect(await row.locator('[data-field="answer"]').count()).toBe(1);
    }
    // Each answer is rich text, whose own formatting toolbar rewords a list inside it (#2191): none of its buttons adds,
    // removes or moves one of the section's items, and nothing else in the panel does either.
    const sectionButtons = (name: RegExp) =>
      panel
        .getByRole('button', { name })
        .evaluateAll(
          (els) =>
            els.filter(
              (e) => !(e as unknown as { closest: (selector: string) => unknown }).closest('[role="toolbar"][aria-label="Text formatting"]')
            ).length
        );
    for (const gone of [/^Add/, /^Remove/, /Move/, /Duplicate/]) expect(await sectionButtons(gone), gone.source).toBe(0);
  });

  it('never offers a picture where a section has none: adding one changes the layout', async () => {
    const panel = await show(at(bare));
    expect(await panel.getByRole('button', { name: /Choose image/ }).count()).toBe(0);
    await panel.locator('.insp-image-thumb').first().click();
    expect(await page.getByRole('dialog').count()).toBe(0);
  });

  it('offers a granted table’s cell words and column names, and nothing of its shape (#3458)', async () => {
    expect(grant.props[design]).toEqual(['hours']);
    const panel = await show(at(table));
    const editor = panel.locator('[data-field="hours"] [data-table="hours"]');
    expect(await editor.count()).toBe(1);
    expect(await editor.innerText()).toContain('Only the host can add, remove, move or align its rows and columns.');
    // The table's shape is the host's: nothing adds, imports, moves, removes or aligns a row or column.
    for (const gone of [/^Add row/, /^Import/, /^Add column/, /^Remove/, /^Move/, /^Duplicate/])
      expect(await editor.getByRole('button', { name: gone }).count(), gone.source).toBe(0);
    expect(await editor.getByRole('combobox').count()).toBe(0);
    // A column's name is typed in place, and sent as that one column's new name.
    const name = editor.getByLabel('Column 2 name');
    expect(await name.inputValue()).toBe('Opens');
    await name.fill('Doors open');
    await name.blur();
    const sent = () =>
      page.evaluate(() => (globalThis as unknown as { sent: Array<{ batch: { operations: unknown[] }; opts?: { label?: string } }> }).sent);
    await expect.poll(async () => (await sent()).length).toBe(1);
    const owner = { kind: 'page', id: home };
    expect((await sent())[0].batch.operations).toEqual([
      { type: 'instance.editTable', owner, nodeId: table, prop: 'hours', action: 'renameColumn', columnId: 'col_open', value: 'Doors open' }
    ]);
    // A cell opens its row, whose fields are its words, its link's address kept as it is; and nothing else of the row.
    await editor.locator('td[data-cell="row_sat col_open"]').click();
    const row = editor.locator('[data-row="row_sat"]');
    const cell = row.locator('[data-cell-field="col_open"] textarea');
    await expect.poll(() => cell.evaluate((el) => (el as unknown as { matches: (s: string) => boolean }).matches(':focus'))).toBe(true);
    expect(await cell.inputValue()).toBe('Call to [book](https://example.com/book)');
    expect(await row.innerText()).toContain('A link keeps where it goes');
    expect(await row.getByRole('button').count()).toBe(0);
    await cell.fill('Phone or [book](https://example.com/book)');
    await cell.blur();
    await expect.poll(async () => (await sent()).length).toBe(2);
    expect((await sent())[1].batch.operations).toEqual([
      {
        type: 'instance.editTable',
        owner,
        nodeId: table,
        prop: 'hours',
        action: 'setCell',
        rowId: 'row_sat',
        columnId: 'col_open',
        value: 'Phone or [book](https://example.com/book)'
      }
    ]);
    expect((await sent())[1].opts?.label).toMatch(/Hours/);
  });

  it('holds a stale cell, edited after the host changed it, and sends one typed while the host edited another (#3458)', async () => {
    const owner = { kind: 'page' as const, id: home };
    const hostEdit = (s: ProjectState, value: string, rowId = 'row_mon'): ProjectState =>
      applyOperations(s, [
        { type: 'instance.editTable', owner, nodeId: table, prop: 'hours', action: 'setCell', rowId, columnId: 'col_open', value }
      ]).state;
    const sent = () =>
      page.evaluate(() => (globalThis as unknown as { sent: Array<{ batch: { operations: unknown[]; expectedRevision?: number } }> }).sent);
    const held = () => page.evaluate(() => (globalThis as unknown as { held: () => Array<{ phase: string }> }).held());
    const changed = (s: ProjectState, revision: number) =>
      page.evaluate(([st, r]) => (globalThis as unknown as { hostChanged: (a: unknown, b: number) => void }).hostChanged(st, r), [
        s,
        revision
      ] as const);
    const panel = await show(at(table));
    const editor = panel.locator('[data-table="hours"]');
    const cellOf = async (rowId: string) => {
      await editor.locator(`td[data-cell="${rowId} col_open"]`).click();
      return editor.locator(`[data-row="${rowId}"] [data-cell-field="col_open"] textarea`);
    };
    // The guest types in Monday's cell; the host rewords it (revision 8) before the guest leaves it: nothing is sent,
    // and the guest's words are held beside the host's.
    const monday = await cellOf('row_mon');
    await monday.fill('10am');
    const hosted = hostEdit(state, '9:30am');
    await changed(hosted, 8);
    await monday.blur();
    await expect.poll(held).toEqual([expect.objectContaining({ phase: 'changed' })]);
    expect(await sent()).toEqual([]);
    // The guest types in Saturday's cell while the host rewords Monday's again (revision 9): sent on the host's latest
    // revision, beside it.
    const saturday = await cellOf('row_sat');
    await saturday.fill('Phone or [book](https://example.com/book)');
    await changed(hostEdit(hosted, '8am'), 9);
    await saturday.blur();
    await expect.poll(async () => (await sent()).length).toBe(1);
    expect((await sent())[0].batch).toMatchObject({
      expectedRevision: 9,
      operations: [{ action: 'setCell', rowId: 'row_sat', columnId: 'col_open', value: 'Phone or [book](https://example.com/book)' }]
    });
  });

  it('opens a granted table’s cell and column name from Find and replace (#3458)', async () => {
    const panel = await show(null);
    // A cell: the placement is selected, the cell's row opens, and its field takes focus.
    await page.evaluate(() => (globalThis as unknown as { reveal: (q: string, k: string) => void }).reveal('book', 'tableCell'));
    const cell = panel.locator('[data-table="hours"] [data-row="row_sat"] [data-cell-field="col_open"] textarea');
    await expect
      .poll(() => cell.evaluate((el) => (el as unknown as { matches: (s: string) => boolean }).matches(':focus')).catch(() => false))
      .toBe(true);
    expect(await cell.inputValue()).toContain('book');
    // A column's name: its field in Columns takes focus.
    await page.evaluate(() => (globalThis as unknown as { reveal: (q: string, k: string) => void }).reveal('Opens', 'tableColumn'));
    const name = panel.locator('[data-table="hours"] [data-column="col_open"] textarea');
    await expect
      .poll(() => name.evaluate((el) => (el as unknown as { matches: (s: string) => boolean }).matches(':focus')).catch(() => false))
      .toBe(true);
  });

  it('locks its fields while editing is paused, saying why', async () => {
    const panel = await show(at(paragraph), true);
    expect(await panel.innerText()).toContain('The host’s AI is making changes.');
    expect(await panel.getByLabel('Text', { exact: true }).getAttribute('readonly')).not.toBeNull();
    // Nor can a picture be chosen meanwhile.
    expect(await (await show(at(hero), true)).getByRole('button', { name: 'Change…' }).isDisabled()).toBe(true);
  });
});

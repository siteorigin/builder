/**
 * Paste style onto layers selected together (#2306), in a real browser: Layers' menu for them offers Paste style (and
 * no Copy style, which takes one layer's style), and one review lists what the copy changes on each of them, under each
 * one's name, with checkboxes of their own, then applies exactly the reviewed changes as one edit.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { getTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://style-paste-group.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { LayersPanel } from ${renderer('panels/LayersPanel')};`,
  `import { PasteStyleModal } from ${renderer('panels/StylePaste')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  // The theme, as the editor has it once its catalogue has arrived: what planning a paste reads tokens and designs from.
  'registerPacks(window.__packs);',
  'const state = window.__project;',
  // The review, where the editor shows it.
  "const Modals = () => { const m = useStore((s) => s.modal); return m && m.kind === 'paste-style' ? h(PasteStyleModal, { targets: m.refs, label: m.label, opening: m.opening }) : null; };",
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'layers', layersView: 'layers', pageId: state.site.homePageId, snapshot: { state, revision: 1, workspaceKey: 'w1' }, selection: null }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h('div', { className: 'side-panel-view' }, h(LayersPanel)), h(Modals))));",
  'window.store = useStore;',
  // A change to the project landing while the review is open (the AI, a live host): the next snapshot.
  `import { applyOperations } from ${JSON.stringify(resolve('src/pipeline/apply'))};`,
  'window.change = (ops, manifest) => { const snap = useStore.getState().snapshot; const next = applyOperations(snap.state, ops).state; useStore.setState({ snapshot: { ...snap, state: manifest ? { ...next, manifest: { ...next.manifest, ...manifest } } : next, revision: snap.revision + 1 } }); };'
].join('\n');

/** The preload bridge: every call answers nothing, but each edit sent is recorded, and lands. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.applied = [];
  const project = new Proxy({}, {
    get: (_, key) => key === 'apply' ? (batch, opts) => (window.applied.push({ operations: batch.operations, expectedRevision: batch.expectedRevision, label: opts && opts.label }), Promise.resolve({ ok: true, results: [] })) : typeof key === 'symbol' || key === 'then' ? undefined : any('project.' + key)
  });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : typeof key === 'symbol' || key === 'then' ? undefined : any(key)) });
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
        name: 'style-paste-group',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('Paste style did not bundle');
  return chunk.code;
}

/**
 * Business's Home with the Split hero padded (72px at all sizes), and Content with image duplicated, so two sections
 * of the same name sit side by side: one with 96px of its own on desktops, its copy without.
 */
function fixture() {
  let s: ProjectState = createStarterState('business', 'Test Studio', false);
  const homeId = s.site.homePageId;
  const owner = { kind: 'page' as const, id: homeId };
  const find = (st: ProjectState, componentId: string) => {
    const p = st.pages[homeId];
    return p.rootIds.map((id) => p.nodes[id] as InstanceNode).find((n) => st.components[n.definitionId]?.componentId === componentId)!;
  };
  const hero = find(s, 'hero.split').id;
  const media = find(s, 'content.media').id;
  const set = (nodeId: string, scope: 'base' | 'desktop', value: string): EditOperation => ({
    type: 'node.setStyle',
    owner,
    nodeId,
    partId: 'root',
    scope,
    property: 'paddingBlock',
    value
  });
  // Duplicated first, so only the original has the desktop padding of its own.
  // And an empty layout section at the end, for a layer to be moved into.
  s = applyOperations(s, [
    set(hero, 'base', '72px'),
    { type: 'node.duplicate', owner, nodeId: media },
    set(media, 'desktop', '96px'),
    { type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }
  ]).state;
  const roots = s.pages[homeId].rootIds;
  const copy = roots[roots.indexOf(media) + 1];
  return { state: s, hero, media, copy, holder: roots[roots.length - 1] };
}

describe.skipIf(!browserInstalled)('Paste style onto layers selected together (#2306)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const { state, hero, media, copy, holder } = fixture();
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
  const project = json(state);
  const packs = json([getTheme(state.site.themeId)]);

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project}; window.__packs = ${packs};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('.layers-tree [role="treeitem"][data-owner^="page:"]').first().waitFor();
  });
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const row = (node: string) => page.locator(`.layers-tree [role="treeitem"][data-node="${node}"]`);
  const item = (name: string | RegExp) => page.locator('[role="menu"] [role="menuitem"]', { hasText: name });
  const menuLabels = () =>
    page.evaluate<string[]>(
      `[...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map((r) => r.textContent.replace(/\\s+/g, ' ').trim())`
    );
  const applied = () =>
    page.evaluate<
      Array<{
        operations: Array<{ type: string; nodeId: string; scope: string; property: string; value: unknown }>;
        expectedRevision?: number;
      }>
    >('window.applied');

  /** Copy the hero's style from its row's menu, then select the two sections named Content with image together. */
  async function copyThenPick() {
    await row(hero).click({ button: 'right' });
    await item('Copy style').click();
    await row(media).click();
    await row(copy).click({ modifiers: ['Shift'] });
    await page.locator('.layers-picked-actions').waitFor();
  }

  it('offers Paste style, not Copy style, for the layers selected together, and reviews each under its own name', async () => {
    await copyThenPick();
    await page.locator('.layers-picked-actions').click();
    await item(/^Paste style…/).waitFor();
    const labels = await menuLabels();
    expect(labels.some((l) => l.startsWith('Paste style…') && l.includes('From Split hero'))).toBe(true);
    expect(labels.some((l) => l.startsWith('Copy style'))).toBe(false);
    await item(/^Paste style…/).click();
    const dialog = page.getByRole('dialog', { name: 'Paste style' });
    await dialog.waitFor();
    // The route names the layers as the menu did; each one's changes sit under its name, told apart by position.
    expect(await dialog.locator('.paste-route').innerText()).toMatch(/Split hero[\s\S]*2 sections/);
    expect(await dialog.locator('.paste-dest-name').allInnerTexts()).toEqual([
      'Content with image (1 of 2)',
      'Content with image (2 of 2)'
    ]);
    const dests = dialog.locator('.paste-dest');
    // The first has 96px of its own on desktops, which Match the copy clears; its copy has nothing there to clear.
    expect(await dests.nth(0).innerText()).toMatch(/Desktop\s*96px\s*becomes\s*cleared/);
    expect(await dests.nth(1).innerText()).not.toMatch(/Desktop/);
  });

  it('leaves a style out on one layer only, and pastes exactly what was reviewed as one edit', async () => {
    await copyThenPick();
    await page.locator('.layers-picked-actions').click();
    await item(/^Paste style…/).click();
    const dialog = page.getByRole('dialog', { name: 'Paste style' });
    await dialog.waitFor();
    const boxes = (i: number) => dialog.locator('.paste-dest').nth(i).locator('input[type="checkbox"]');
    expect(await boxes(0).count()).toBeGreaterThan(0);
    // Leaving the vertical padding out on the first leaves the second's checked.
    const first = dialog
      .locator('.paste-dest')
      .nth(0)
      .locator('.paste-row', { hasText: 'Vertical padding' })
      .locator('input[type="checkbox"]');
    const second = dialog
      .locator('.paste-dest')
      .nth(1)
      .locator('.paste-row', { hasText: 'Vertical padding' })
      .locator('input[type="checkbox"]');
    await first.uncheck();
    expect(await first.isChecked()).toBe(false);
    expect(await second.isChecked()).toBe(true);
    await dialog.getByRole('button', { name: /^Paste \d+ styles?$/ }).click();
    await expect.poll(async () => (await applied()).length).toBe(1);
    const [edit] = await applied();
    const padding = edit.operations.filter((o) => o.type === 'node.setStyle' && o.property === 'paddingBlock');
    // Only the second layer's padding: at all sizes, and nothing on the first.
    expect(padding.map((o) => [o.nodeId, o.scope, o.value])).toEqual([[copy, 'base', '72px']]);
    expect(edit.expectedRevision).toBe(1);
    // The notice names the one it changed as the review did, telling the two apart.
    await expect
      .poll(() => page.evaluate<string[]>('window.store.getState().toasts.map((t) => t.text)'))
      .toContain('Pasted the style of Split hero onto Content with image (2 of 2).');
  });

  it('ends the review when one of the layers moves out of their list while it is open', async () => {
    await copyThenPick();
    await page.locator('.layers-picked-actions').click();
    await item(/^Paste style…/).click();
    const dialog = page.getByRole('dialog', { name: 'Paste style' });
    await dialog.getByRole('button', { name: /^Paste \d+ styles?$/ }).waitFor();
    await page.evaluate(
      `window.change([{ type: 'node.move', owner: { kind: 'page', id: '${state.site.homePageId}' }, nodeId: '${copy}', parentId: '${holder}', slot: 'content', index: 0 }])`
    );
    await dialog.locator('.paste-gone', { hasText: 'The layers selected have changed place since this opened.' }).waitFor();
    expect(await dialog.getByRole('button', { name: /^Paste/ }).count()).toBe(0);
    expect(await applied()).toEqual([]);
  });

  it('offers no style items in Content mode, and holds a review opened before it was turned on', async () => {
    await copyThenPick();
    await page.locator('.layers-picked-actions').click();
    await item(/^Paste style…/).click();
    const dialog = page.getByRole('dialog', { name: 'Paste style' });
    const paste = dialog.getByRole('button', { name: /^Paste \d+ styles?$/ });
    await paste.waitFor();
    await page.evaluate(`window.change([], { editingMode: 'content' })`);
    await dialog.locator('.paste-foot-note', { hasText: 'Styles are protected in Content mode.' }).waitFor();
    expect(await paste.isDisabled()).toBe(true);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await row(hero).click({ button: 'right' });
    await item('Inspect').waitFor();
    expect((await menuLabels()).some((l) => /^(Copy|Paste) style/.test(l))).toBe(false);
  });

  it('pastes onto every layer selected together in one edit', async () => {
    await copyThenPick();
    await page.locator('.layers-picked-actions').click();
    await item(/^Paste style…/).click();
    const dialog = page.getByRole('dialog', { name: 'Paste style' });
    await dialog.waitFor();
    await dialog.getByRole('button', { name: /^Paste \d+ styles?$/ }).click();
    await expect.poll(async () => (await applied()).length).toBe(1);
    const padding = (await applied())[0].operations
      .filter((o) => o.property === 'paddingBlock')
      .map((o) => [o.nodeId, o.scope, o.value ?? null]);
    expect(padding).toEqual(
      expect.arrayContaining([
        [media, 'base', '72px'],
        [media, 'desktop', null],
        [copy, 'base', '72px']
      ])
    );
    expect(padding).toHaveLength(3);
  });
});

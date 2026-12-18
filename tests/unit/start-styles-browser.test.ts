/**
 * A basic element's starting styles in the Inspector (#4172): a Heading and a 2 columns layout straight from Insert
 * show no style changes (no count on Style, no marks on the sizes, no reset arrows) while their starting values show
 * in effect; an author's change is the one counted and offered for reset, and resetting it brings the starting value
 * back. The real Inspector and store run in a real browser, over a project the engine made.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import { CONTAINER_SCOPES, type ElementNode, type InstanceNode, type OwnerRef, type ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { BASICS, basicSpec } from '@shared/insert-search';
import { insertOps } from '@shared/insert-at';
import { isGridChild, isOrderedChild } from '../../src/renderer/src/lib/grid-child';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://start-styles.test';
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
  'window.packs = (list) => registerPacks(list);',
  "const root = createRoot(document.getElementById('root'));",
  // Every edit the Inspector sends is recorded and applied by the engine, as the editor's project process does.
  'window.sent = [];',
  'window.engineApply = async ({ operations }) => {',
  '  window.sent.push(...operations);',
  '  const r = applyOperations(useStore.getState().snapshot.state, operations);',
  '  const s = useStore.getState();',
  '  const revision = s.snapshot.revision + 1;',
  '  flushSync(() => useStore.setState({ snapshot: { ...s.snapshot, revision, state: r.state }, ...keepViewValid(r.state, s) }));',
  '  return { ok: true, revision, results: r.results };',
  '};',
  'window.project = () => useStore.getState().snapshot.state;',
  'window.scope = () => useStore.getState().styleScope;',
  'window.show = (state, selection) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', revision: 1, state }, pageId: state.site.homePageId, selection, mode: 'edit', styleScope: 'base', styleState: null, viewport: 1280 }));",
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-inspect' }, h(Inspector))));",
  '};'
].join('\n');

/** The preload bridge: an edit goes to the engine, and every other call answers nothing. Style sections start open. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'project.apply' ? window.engineApply(args[0]) : any(''))
  });
  window.builder = any('');
  for (const id of ['style', 'prim-style', 'part-style']) localStorage.setItem('section:' + id, '1');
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
        name: 'start-styles',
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

/** Home with one Section holding a 2 columns layout, and a Heading in its first column, each inserted as Insert does. */
function fixture() {
  const blank = createStarterState('blank', 'Test Studio', false, 'foundation');
  const owner: OwnerRef = { kind: 'page', id: blank.site.homePageId };
  const at = { owner, parentId: 'n_section01', slot: 'content' };
  const columns = BASICS.find((b) => b.id === 'columns-2')!;
  let s = applyOperations(blank, [
    { type: 'node.insert', newNodeId: 'n_section01', owner, parentId: null, componentId: 'layout.section' },
    ...insertOps(at, basicSpec(columns), 'element', 'n_columns01')
  ]).state;
  const column = (s.pages[s.site.homePageId].nodes.n_columns01 as ElementNode).children[0];
  const heading = BASICS.find((b) => b.id === 'heading')!;
  s = applyOperations(s, insertOps({ owner, parentId: column }, basicSpec(heading), 'element', 'n_heading01')).state;
  return { s, owner, column };
}

describe('Order on content placed straight in Foundation’s code Section (#4134)', () => {
  const { s, owner } = fixture();
  const ref = { owner, instancePath: [], nodeId: 'n_columns01' };
  const container = (state: ProjectState, scope: 'phone' | 'desktop', value: string) =>
    applyOperations(state, [{ type: 'node.setStyle', owner, nodeId: 'n_section01', partId: 'container', scope, property: 'layout', value }])
      .state;

  it('follows the stack the Section ships and what its Container is set to at each size', () => {
    expect(isOrderedChild(s, ref, 'phone')).toBe(true);
    expect(isGridChild(s, ref, 'phone')).toBe(false);
    const set = container(container(s, 'desktop', 'grid'), 'phone', 'block');
    expect(isOrderedChild(set, ref, 'phone')).toBe(false);
    expect(isOrderedChild(set, ref, 'tablet')).toBe(true);
    expect(isGridChild(set, ref, 'desktop')).toBe(true);
  });

  it('counts a Container that only a container width stacks', () => {
    const flow = container(s, 'phone', 'block');
    expect(isOrderedChild(flow, ref, 'phone')).toBe(false);
    const set = applyOperations(flow, [
      {
        type: 'node.setStyle',
        owner,
        nodeId: 'n_section01',
        partId: 'container',
        scope: CONTAINER_SCOPES[0],
        property: 'layout',
        value: 'stack'
      }
    ]).state;
    expect(isOrderedChild(set, ref, 'phone')).toBe(true);
  });

  it('is not guessed for a Section whose code is not the one the app ships', () => {
    const changed = structuredClone(s);
    const section = changed.pages[owner.id].nodes.n_section01 as InstanceNode;
    changed.components[section.definitionId].source += '<!-- changed -->';
    expect(isOrderedChild(changed, ref, 'phone')).toBe(false);
  });
});

describe.skipIf(!browserInstalled)('starting styles in the Inspector (#4172)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { s, owner, column } = fixture();

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 420, height: 1600 } });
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

  type Editor = { show: (s: unknown, sel: unknown) => void; project: () => ProjectState; sent: EditOperation[] };
  const show = (nodeId: string) =>
    page.evaluate(([state, sel]) => (globalThis as unknown as Editor).show(state, sel), [s, { owner, instancePath: [], nodeId }] as const);
  const project = () => page.evaluate(() => (globalThis as unknown as Editor).project());
  const sent = () => page.evaluate(() => (globalThis as unknown as Editor).sent);
  const home = (p: ProjectState) => p.pages[p.site.homePageId];
  const scopes = () => page.getByRole('radiogroup', { name: 'Edit styles for' });
  const row = (prop: string) => page.locator(`.style-row[data-prop="${prop}"]`);
  const count = () => page.locator('[data-section="prim-style"] .scope');

  it('shows a new Heading, a new 2 columns layout and its column with no changes, their starting values in effect', async () => {
    for (const id of ['n_heading01', 'n_columns01', column]) {
      await show(id);
      await expect.poll(() => row('layout').or(row('textStyle')).count(), { message: id }).toBeGreaterThan(0);
      expect(await count().count(), id).toBe(0);
      expect(await scopes().locator('.style-scope-dot').count(), id).toBe(0);
      expect(await page.locator('.style-state-trigger .style-scope-dot').count(), id).toBe(0);
      expect(await page.locator('.reset-dot').count(), id).toBe(0);
      // Its starting values read plainly, without the tint of a change.
      expect(await page.locator('.style-select.is-set, .style-input.is-set').count(), id).toBe(0);
      expect(await page.locator('.style-row.set').count(), id).toBe(0);
      expect(await page.getByRole('button', { name: /^Reset .*change/ }).count(), id).toBe(0);
    }
    // The values in effect still show: the layout is a grid, two columns on desktop.
    await show('n_columns01');
    await expect.poll(() => row('layout').getByRole('combobox', { name: 'Arrange' }).inputValue()).toBe('grid');
    await scopes().getByRole('radio', { name: 'Desktop', exact: true }).click();
    await expect.poll(() => row('columns').locator('input, select').first().inputValue()).toBe('2');
    expect(await page.locator('.reset-dot').count()).toBe(0);
  });

  it('counts an author’s change alone, and its reset brings the starting value back', async () => {
    await show('n_heading01');
    const textStyle = row('textStyle').getByRole('combobox').first();
    await expect.poll(() => textStyle.inputValue()).toBe('token:text.h2');
    await textStyle.selectOption('token:text.h3');
    await expect.poll(async () => home(await project()).nodes.n_heading01.styles).toEqual({ base: { textStyle: { token: 'text.h3' } } });
    await expect.poll(() => count().textContent()).toBe('1 change');
    await expect.poll(() => row('textStyle').getAttribute('class')).toMatch(/\bset\b/);
    expect(await row('textStyle').locator('.style-select.is-set').count()).toBe(1);
    expect(
      await scopes()
        .getByRole('radio', { name: /^All sizes/ })
        .locator('.style-scope-dot')
        .count()
    ).toBe(1);
    // The row's reset goes back to Heading 2, as the element started.
    await row('textStyle')
      .getByRole('button', { name: /^Reset Text style to Heading 2/ })
      .click();
    await expect.poll(async () => home(await project()).nodes.n_heading01.styles).toEqual({ base: { textStyle: { token: 'text.h2' } } });
    expect((await sent()).at(-1)).toMatchObject({
      type: 'node.setStyle',
      nodeId: 'n_heading01',
      property: 'textStyle',
      value: { token: 'text.h2' }
    });
    await expect.poll(() => count().count()).toBe(0);
    expect(await page.locator('.reset-dot').count()).toBe(0);
  });

  it('resets a 2 columns layout’s changes back to its columns, not to plain flow', async () => {
    await show('n_columns01');
    await scopes().getByRole('radio', { name: 'Desktop', exact: true }).click();
    const columns = row('columns').locator('input, select').first();
    await expect.poll(() => columns.inputValue()).toBe('2');
    await columns.fill('4');
    await columns.press('Enter');
    await expect.poll(async () => home(await project()).nodes.n_columns01.styles?.desktop).toEqual({ columns: 4 });
    await expect.poll(() => count().textContent()).toBe('1 change');
    // Marked, Desktop says so in its name too.
    expect(await scopes().getByRole('radio', { name: 'Desktop, has its own changes' }).locator('.style-scope-dot').count()).toBe(1);
    await page.getByRole('button', { name: 'Reset the change for Desktop' }).click();
    expect((await sent()).at(-1)).toEqual({ type: 'node.resetStyles', owner, nodeId: 'n_columns01', scope: 'desktop' });
    // Desktop's two columns come back, and Tablet keeps its own starting two (#4136).
    await expect
      .poll(async () => home(await project()).nodes.n_columns01.styles)
      .toEqual({ base: { layout: 'grid', columns: 1, gap: { token: 'space.lg' } }, tablet: { columns: 2 }, desktop: { columns: 2 } });
    await expect.poll(() => count().count()).toBe(0);
  });

  it('marks a starting rule taken away as a change, with a reset that brings it back', async () => {
    await show(column);
    const arrange = row('layout').getByRole('combobox', { name: 'Arrange' });
    await expect.poll(() => arrange.inputValue()).toBe('stack');
    // Gap cleared from its field: the column no longer has its starting gap.
    const gap = row('gap').getByRole('combobox').first();
    await gap.selectOption('');
    await expect.poll(async () => home(await project()).nodes[column].styles?.base).toEqual({ layout: 'stack' });
    await expect.poll(() => count().textContent()).toBe('1 change');
    await row('gap').locator('.reset-dot').click();
    await expect
      .poll(async () => home(await project()).nodes[column].styles?.base)
      .toEqual({ layout: 'stack', gap: { token: 'space.md' } });
    await expect.poll(() => count().count()).toBe(0);
  });

  it('offers Order on a column for Phone alone, with the per-size marks and reset, and not outside a grid or stack (#4134)', async () => {
    const second = (s.pages[owner.id].nodes.n_columns01 as ElementNode).children[1];
    await show(second);
    // Shown with the Layout group closed, and nothing is changed yet.
    const order = row('order').getByRole('textbox', { name: /^Order/ });
    await expect.poll(() => order.count()).toBe(1);
    await scopes().getByRole('radio', { name: 'Phone', exact: true }).click();
    await order.fill('-1');
    await order.press('Enter');
    await expect.poll(async () => home(await project()).nodes[second].styles?.phone?.order).toBe(-1);
    const stored = home(await project()).nodes[second].styles!;
    expect([stored.base?.order, stored.tablet?.order, stored.desktop?.order]).toEqual([undefined, undefined, undefined]);
    await expect
      .poll(() =>
        scopes()
          .getByRole('radio', { name: /^Phone/ })
          .locator('.style-scope-dot')
          .count()
      )
      .toBe(1);
    await row('order')
      .getByRole('button', { name: /^Reset Order/ })
      .click();
    await expect.poll(async () => home(await project()).nodes[second].styles?.phone?.order).toBeUndefined();

    // A column of a box that is no grid or stack: no group of its Style offers it.
    const flow = applyOperations(s, [
      { type: 'node.setStyle', owner, nodeId: 'n_columns01', scope: 'base', property: 'layout', value: 'block' }
    ]).state;
    await page.evaluate(([state, sel]) => (globalThis as unknown as Editor).show(state, sel), [
      flow,
      { owner, instancePath: [], nodeId: second }
    ] as const);
    await expect.poll(() => page.locator('.style-group').count()).toBeGreaterThan(0);
    // Opening a group takes it out of the closed ones, so the first still closed is asked for each time.
    const closed = page.locator(':is(.style-group-toggle, .style-group-more)[aria-expanded="false"]');
    while (await closed.count()) await closed.first().click();
    expect(await row('order').count()).toBe(0);
  });
});

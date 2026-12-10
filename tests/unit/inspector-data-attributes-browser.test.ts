/**
 * The Inspector's Data attributes rows (#5390): an element's own data-* attributes, name then value, on a page's
 * elements and in a component's design. Each change sends the whole list as one node.setContent edit; a name the site
 * uses itself, or one in capitals, is refused beside the field and never sent. The real Inspector and store run in a
 * real browser, over a project the engine made.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ElementNode, ProjectState, TextNode } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://inspector-data-attributes.test';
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
  "const root = createRoot(document.getElementById('root'));",
  'window.show = (state, patch) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', state }, pageId: state.site.homePageId, selection: null, leftTab: 'posts', postView: 'write', mode: 'edit', post: null, postPreviewAt: null, seoSubject: null, ...patch }));",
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
        name: 'inspector-data-attributes',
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

/** Home with a card carrying two data attributes, a bare heading, and a design whose root carries one. */
function project() {
  const s0 = createStarterState('business', 'Test Studio', false);
  const home = s0.site.homePageId;
  const r = applyOperations(s0, [
    {
      type: 'component.upsert',
      name: 'Tracked',
      properties: {},
      nodes: [{ kind: 'element', id: 'root', tag: 'section', children: [], dataAttributes: { 'data-track': 'promo' } }]
    }
  ]);
  const s: ProjectState = r.state;
  const design = r.results[0].definitionId as string;
  const nodes = s.pages[home].nodes;
  nodes.n_card = {
    id: 'n_card',
    kind: 'element',
    tag: 'div',
    children: [],
    dataAttributes: { 'data-track': 'hero', 'data-ready': '' }
  } as ElementNode;
  nodes.n_title = { id: 'n_title', kind: 'text', tag: 'h2', text: 'Hello' } as TextNode;
  s.pages[home].rootIds.push('n_card', 'n_title');
  return { s, home, design };
}

describe.skipIf(!browserInstalled)('the Data attributes of an element (#5390)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { s, home, design } = project();
  const owner = { kind: 'page', id: home };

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
    // Advanced starts closed; open it as a person who opened it before would find it.
    await page.evaluate(() => (localStorage.setItem('section:prim-advanced', '1'), localStorage.setItem('section:def-advanced', '1')));
    await page.evaluate((list) => (globalThis as unknown as { packs: (l: unknown) => void }).packs(list), listThemes() as unknown);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const show = async (patch: Record<string, unknown>) => {
    await page.evaluate(([st, p]) => (globalThis as unknown as { show: (a: unknown, b: unknown) => void }).show(st, p), [
      s,
      { leftTab: null, ...patch }
    ] as const);
    await page.locator('#dock-panel-inspect .panel-body.insp').waitFor();
    return page.getByRole('group', { name: 'Data attributes', exact: true });
  };
  const onPage = (nodeId: string) => show({ selection: { owner, instancePath: [], nodeId } });
  /** The operations of each edit the Inspector has asked the app to make. */
  const sent = () =>
    page.evaluate(() =>
      (globalThis as unknown as { sent: string[] }).sent.map((a) => (JSON.parse(a) as [{ operations: unknown[] }])[0].operations)
    );
  const setTo = (nodeId: string, value: unknown, at: { kind: string; id: string } = owner) => [
    [{ type: 'node.setContent', owner: at, nodeId, field: 'dataAttributes', value }]
  ];

  it('lists each attribute, name then value, and changes a value as one edit of the whole list', async () => {
    const rows = await onPage('n_card');
    expect(await rows.getByLabel('Name of data-track').inputValue()).toBe('data-track');
    expect(await rows.getByLabel('Value of data-track').inputValue()).toBe('hero');
    expect(await rows.getByLabel('Value of data-ready').inputValue()).toBe('');
    await rows.getByLabel('Value of data-track').fill('card');
    await rows.getByLabel('Value of data-track').press('Enter');
    await expect.poll(sent).toEqual(setTo('n_card', { 'data-track': 'card', 'data-ready': '' }));
  });

  it('renames one in its place, and removes one', async () => {
    const rows = await onPage('n_card');
    await rows.getByLabel('Name of data-ready').fill('data-loaded');
    await rows.getByLabel('Name of data-ready').press('Enter');
    await expect.poll(sent).toEqual(setTo('n_card', { 'data-track': 'hero', 'data-loaded': '' }));
    await rows.getByRole('button', { name: 'Remove data-track' }).click();
    await expect
      .poll(sent)
      .toEqual([...setTo('n_card', { 'data-track': 'hero', 'data-loaded': '' }), ...setTo('n_card', { 'data-ready': '' })]);
  });

  it('adds one with an empty value', async () => {
    const rows = await onPage('n_title');
    expect(await rows.getByRole('textbox').count()).toBe(0);
    await rows.getByRole('button', { name: 'Add data attribute' }).click();
    await rows.getByLabel('New data attribute’s name').fill('data-heading');
    await rows.getByLabel('New data attribute’s name').press('Enter');
    await expect.poll(sent).toEqual(setTo('n_title', { 'data-heading': '' }));
  });

  it('adds nothing when Cancel is reached from the new name by the keyboard', async () => {
    const rows = await onPage('n_title');
    await rows.getByRole('button', { name: 'Add data attribute' }).click();
    const name = rows.getByLabel('New data attribute’s name');
    await name.fill('data-heading');
    await name.press('Tab');
    const cancel = rows.getByRole('button', { name: 'Cancel the new data attribute' });
    await expect.poll(() => page.evaluate(`document.activeElement?.getAttribute('aria-label')`)).toBe('Cancel the new data attribute');
    await cancel.click();
    await expect.poll(() => rows.getByLabel('New data attribute’s name').count()).toBe(0);
    expect(await sent()).toEqual([]);
  });

  it('throws the new name away on Escape from Cancel too', async () => {
    const rows = await onPage('n_title');
    await rows.getByRole('button', { name: 'Add data attribute' }).click();
    const name = rows.getByLabel('New data attribute’s name');
    await name.fill('data-heading');
    await name.press('Tab');
    // The first Escape closes Cancel's tooltip, as everywhere; the next is the row's.
    const cancel = rows.getByRole('button', { name: 'Cancel the new data attribute' });
    await cancel.press('Escape');
    await cancel.press('Escape');
    await expect.poll(() => rows.getByLabel('New data attribute’s name').count()).toBe(0);
    expect(await sent()).toEqual([]);
  });

  it('adds the new name when the row is left from Cancel for something else', async () => {
    const rows = await onPage('n_title');
    await rows.getByRole('button', { name: 'Add data attribute' }).click();
    const name = rows.getByLabel('New data attribute’s name');
    await name.fill('data-heading');
    await name.press('Tab');
    await rows.getByRole('button', { name: 'Cancel the new data attribute' }).press('Tab');
    await expect.poll(sent).toEqual(setTo('n_title', { 'data-heading': '' }));
  });

  it('refuses a reserved name, or one in capitals, beside the field and sends nothing', async () => {
    const rows = await onPage('n_title');
    await rows.getByRole('button', { name: 'Add data attribute' }).click();
    const name = rows.getByLabel('New data attribute’s name');
    await name.fill('data-so-node');
    await name.press('Enter');
    await expect.poll(() => page.locator('#dock-panel-inspect').innerText()).toContain('data-so-node is used by the site itself');
    await name.fill('data-Track');
    await name.press('Enter');
    await expect.poll(() => page.locator('#dock-panel-inspect').innerText()).toContain('Data attribute names are lower case: data-track.');
    expect(await sent()).toEqual([]);
  });

  it('refuses a name the element already has', async () => {
    const rows = await onPage('n_card');
    await rows.getByLabel('Name of data-ready').fill('data-track');
    await rows.getByLabel('Name of data-ready').press('Enter');
    await expect.poll(() => page.locator('#dock-panel-inspect').innerText()).toContain('This element already has data-track.');
    expect(await sent()).toEqual([]);
  });

  it('is on an element of a component’s own design too', async () => {
    const rows = await show({
      definitionMode: { definitionId: design },
      selection: { owner: { kind: 'component', id: design }, instancePath: [], nodeId: 'root' }
    });
    expect(await rows.getByLabel('Value of data-track').inputValue()).toBe('promo');
    await rows.getByRole('button', { name: 'Remove data-track' }).click();
    await expect.poll(sent).toEqual(setTo('root', null, { kind: 'component', id: design }));
  });
});

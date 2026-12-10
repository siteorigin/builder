/**
 * Moving a header menu link in the Inspector (#4084): Move up, Move down and dragging a top-level link take the links
 * under it along, past each top-level link with its submenu, as one change held to the revision it was planned on; a
 * submenu link still moves one row; and each top-level link takes a link under it while the top level has room. The
 * real Inspector and store run in a real browser, each change applied by the engine.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ListItem, ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { headerMenu } from '@engine/tree';
// The Inspector is bundled from a string below, which Vitest's import graph can't see: these let a change to it pick this test.
import '../../src/renderer/src/panels/Inspector.tsx?raw';
import.meta.glob('../../src/renderer/src/panels/inspector/*', { query: '?raw', eager: true });
import '../../src/renderer/src/panels/prop-editors/list-editor.tsx?raw';
import '../../src/renderer/src/panels/prop-editors/prop-field.tsx?raw';
import '../../src/renderer/src/lib/list-editor.ts?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://header-menu-moves.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { keepViewValid } from ${JSON.stringify(resolve('src/shared/model'))};`,
  `import { applyOperations } from ${JSON.stringify(resolve('src/pipeline/apply'))};`,
  `import { headerMenu } from ${JSON.stringify(resolve('src/engine/tree'))};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'window.packs = (list) => registerPacks(list);',
  "const root = createRoot(document.getElementById('root'));",
  // Each edit as the engine applies it, refused as main refuses it once the project has moved on from the revision it names.
  'window.applies = [];',
  'window.engineApply = async ({ operations, expectedRevision }) => {',
  '  const s = useStore.getState();',
  '  window.applies.push({ operations, expectedRevision });',
  "  if (expectedRevision !== undefined && expectedRevision !== s.snapshot.revision) return { ok: false, revision: s.snapshot.revision, error: { code: 'STALE_REVISION', message: 'stale' } };",
  '  let r;',
  "  try { r = applyOperations(s.snapshot.state, operations); } catch (e) { return { ok: false, revision: s.snapshot.revision, error: { code: 'INVALID', message: String(e.message) } }; }",
  '  const revision = s.snapshot.revision + 1;',
  '  flushSync(() => useStore.setState({ snapshot: { ...s.snapshot, revision, state: r.state }, ...keepViewValid(r.state, s) }));',
  '  return { ok: true, revision, results: r.results };',
  '};',
  // A change made elsewhere, as an Undo or a collaborator's edit lands.
  'window.change = (operations) => { const s = useStore.getState(); const r = applyOperations(s.snapshot.state, operations); flushSync(() => useStore.setState({ snapshot: { ...s.snapshot, revision: s.snapshot.revision + 1, state: r.state }, ...keepViewValid(r.state, s) })); };',
  // The menu as the website shows it: each link, indented when it shows under another.
  "window.menu = () => { const items = headerMenu(useStore.getState().snapshot.state).node.props.links; return items.map((it, i) => (i > 0 && it.sub ? '  ' : '') + it.label); };",
  'window.show = (state, patch) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', revision: 1, state }, pageId: state.site.homePageId, selection: null, leftTab: null, mode: 'edit', ...patch }));",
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
        name: 'header-menu-moves',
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

/**
 * The business starter whose header menu is the issue's: Contact above Services, with Web under Services, then `more`
 * top-level links after About.
 */
function project(more = 0): { s: ProjectState; nodeId: string } {
  const s = createStarterState('business', 'Studio', false);
  const menu = headerMenu(s)!;
  const link = (id: string, label: string, sub = false): ListItem => ({
    id,
    label,
    link: { type: 'url', target: `https://example.com/${id}` },
    sub
  });
  menu.node.props.links = [
    link('home', 'Home'),
    link('contact', 'Contact'),
    link('services', 'Services'),
    link('web', 'Web', true),
    link('about', 'About'),
    ...Array.from({ length: more }, (_, k) => link(`more${k + 1}`, `More ${k + 1}`))
  ];
  return { s, nodeId: menu.node.id };
}

describe.skipIf(!browserInstalled)('moving a header menu link in the Inspector (#4084)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { s, nodeId } = project();

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 800, height: 1400 } });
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
    await page.evaluate(
      ([state, selection]) => (globalThis as unknown as { show: (s: unknown, p: unknown) => void }).show(state, { selection }),
      [s, { owner: { kind: 'shell', id: 'header' }, instancePath: [], nodeId }] as const
    );
    await page.locator('[data-list="links"] .list-editor-item').first().waitFor();
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  type Win = { menu: () => string[]; applies: Array<{ operations: Array<{ type: string }>; expectedRevision?: number }> };
  const menu = () => page.evaluate(() => (globalThis as unknown as Win).menu());
  const applies = () => page.evaluate(() => (globalThis as unknown as Win).applies);
  const list = () => page.locator('[data-list="links"]');
  const said = () => list().locator('[role="status"]').textContent();
  const focused = () => page.evaluate<string | undefined>('document.activeElement?.id');
  const showMenu = (shown: { s: ProjectState; nodeId: string }) =>
    page.evaluate(
      ([state, selection]) => (globalThis as unknown as { show: (s: unknown, p: unknown) => void }).show(state, { selection }),
      [shown.s, { owner: { kind: 'shell', id: 'header' }, instancePath: [], nodeId: shown.nodeId }] as const
    );

  it('moves Services up with Web still under it, as one change', async () => {
    await list().getByRole('button', { name: 'Move Services up' }).click();
    await expect.poll(menu).toEqual(['Home', 'Services', '  Web', 'Contact', 'About']);
    const sent = await applies();
    expect(sent).toHaveLength(1);
    expect(sent[0].expectedRevision).toBe(1);
    expect(sent[0].operations.map((o) => o.type)).toEqual(['instance.listMove', 'instance.listMove']);
    await expect.poll(said).toBe('Services moved to position 2 of 5, with the link under it');
    // The row shows under Services still, and Move up keeps the focus.
    expect(await list().locator('.list-editor-item.nested').textContent()).toContain('Under Services');
    await expect.poll(focused).toBe('list-up-services');
  });

  it('moves Services down past About with Web, and back up past it, tail first going down', async () => {
    await list().getByRole('button', { name: 'Move Services down' }).click();
    await expect.poll(menu).toEqual(['Home', 'Contact', 'About', 'Services', '  Web']);
    // Already last: focus goes to its disclosure.
    await expect.poll(focused).toBe('list-head-services');
    await list().getByRole('button', { name: 'Move Services up' }).click();
    await expect.poll(menu).toEqual(['Home', 'Contact', 'Services', '  Web', 'About']);
    const [down] = await applies();
    expect(down.operations).toMatchObject([
      { itemId: 'web', index: 4 },
      { itemId: 'services', index: 3 }
    ]);
  });

  it('moves Contact down past Services and its submenu, and back up past them', async () => {
    await list().getByRole('button', { name: 'Move Contact down' }).click();
    await expect.poll(menu).toEqual(['Home', 'Services', '  Web', 'Contact', 'About']);
    await list().getByRole('button', { name: 'Move Contact up' }).click();
    await expect.poll(menu).toEqual(['Home', 'Contact', 'Services', '  Web', 'About']);
  });

  it('still moves a submenu link one row, out of its submenu', async () => {
    await list().getByRole('button', { name: 'Move Web down' }).click();
    await expect.poll(menu).toEqual(['Home', 'Contact', 'Services', 'About', '  Web']);
    await expect.poll(said).toBe('Web moved to position 5 of 5 Web now shows under About.');
    await expect.poll(focused).toBe('list-head-web');
  });

  it('drops a link dragged into a submenu after that submenu, never inside it', async () => {
    await page.locator('#list-head-contact').dragTo(page.locator('#list-head-web'), { targetPosition: { x: 20, y: 2 } });
    await expect.poll(menu).toEqual(['Home', 'Services', '  Web', 'Contact', 'About']);
  });

  it('drags Services above Contact with Web still under it', async () => {
    await page.locator('#list-head-services').dragTo(page.locator('#list-head-contact'), { targetPosition: { x: 20, y: 2 } });
    await expect.poll(menu).toEqual(['Home', 'Services', '  Web', 'Contact', 'About']);
  });

  it('adds a link under Services once the top level is full too', async () => {
    await showMenu(project(6));
    await expect.poll(() => list().getByRole('button', { name: 'Add link', exact: true }).getAttribute('aria-disabled')).toBe('true');
    await list().getByRole('button', { name: 'Add a link under Services' }).click();
    await expect
      .poll(menu)
      .toEqual(['Home', 'Contact', 'Services', '  Web', '  Page', 'About', ...[1, 2, 3, 4, 5, 6].map((k) => `More ${k}`)]);
  });

  it('counts the top level and the whole menu in words, never as bare fractions (#5218)', async () => {
    expect(await list().locator('.insp-count [aria-hidden="true"]').textContent()).toBe('4 of 10 top level, 5 of 40 in all');
    expect(await list().locator('.insp-count .sr-only').textContent()).toBe('4 of 10 at the top level, 5 of 40 items');
  });

  it('adds a link under Services with room at the top level, at the end of its submenu', async () => {
    expect(await list().getByRole('button', { name: 'Add link', exact: true }).getAttribute('aria-disabled')).toBeNull();
    await list().getByRole('button', { name: 'Add a link under Services' }).click();
    await expect.poll(menu).toEqual(['Home', 'Contact', 'Services', '  Web', '  Page', 'About']);
    expect((await applies())[0].expectedRevision).toBe(1);
  });

  it('refuses a move planned on rows the project has moved on from', async () => {
    // A link added under Services lands between the rows being shown and the move being sent.
    await page.evaluate((menuNode) => {
      const w = globalThis as unknown as { engineApply: (b: unknown) => unknown; change: (ops: unknown) => void };
      const apply = w.engineApply;
      w.engineApply = (b: unknown) => {
        w.engineApply = apply;
        w.change([
          {
            type: 'instance.listInsert',
            owner: { kind: 'shell', id: 'header' },
            nodeId: menuNode,
            prop: 'links',
            item: { label: 'Apps', sub: true },
            index: 4
          }
        ]);
        return apply(b);
      };
    }, nodeId);
    await list().getByRole('button', { name: 'Move Services up' }).click();
    await expect.poll(async () => (await applies()).length).toBe(1);
    expect(await menu()).toEqual(['Home', 'Contact', 'Services', '  Web', '  Apps', 'About']);
  });
});

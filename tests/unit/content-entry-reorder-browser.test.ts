/**
 * Reordering a collection's entries in Content (#6718), in the real Content panel and store in a real browser over a
 * stand-in for the preload bridge that applies edits with the engine: an entry's menu moves it to first (turning the
 * list to the collection's own order) or one place up or down, and the collection's options put it back in date order.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { assetUsages } from '@pipeline/apply';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://entry-reorder.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostsPanel } from ${src('renderer/src/panels/PostsPanel')};`,
  `import { ConfirmHost } from ${src('renderer/src/components/ConfirmDialog')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { applyOperations } from ${src('pipeline/apply')};`,
  // `extra` goes into the snapshot: its publishing status (#3068).
  'window.mount = (state, assetUsage, extra) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null, ...extra }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: null, postView: 'write', contentCollection: 'posts'",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h(PostsPanel), h(ConfirmHost))));",
  '};',
  // Main's side of an edit: checked against the revision it was planned for, applied by the engine, the project sent on.
  'window.edit = async (batch) => {',
  '  window.batches.push(batch.operations);',
  '  const s = useStore.getState().snapshot;',
  "  if (batch.expectedRevision !== undefined && batch.expectedRevision !== s.revision) return { ok: false, revision: s.revision, error: { code: 'STALE_REVISION', message: 'Stale' } };",
  '  let r;',
  "  try { r = applyOperations(s.state, batch.operations); } catch (e) { return { ok: false, revision: s.revision, error: { code: 'VALIDATION_FAILED', message: e.message } }; }",
  '  const revision = s.revision + 1;',
  '  useStore.setState({ snapshot: { ...s, state: r.state, revision } });',
  // With History entries when a test asks, so a notice's Undo is offered.
  "  return { ok: true, revision, results: r.results, ...(window.entryIds ? { entryId: 'h' + revision, workspaceKey: s.workspaceKey } : {}) };",
  '};',
  'window.so = {',
  '  notices: () => useStore.getState().toasts.map((t) => ({ text: t.text, action: t.action?.label ?? null })),',
  '  entryIds: () => { window.entryIds = true; },',
  '  snapshot: () => useStore.getState().snapshot,',
  '  toasts: () => useStore.getState().toasts.map((t) => t.text),',
  '  sort: () => useStore.getState().contentSort,',
  '  setSort: (contentSort) => useStore.setState({ contentSort }),',
  // Another edit landing while the dialog is open, as a save or the assistant's would.
  '  apply: (operations) => window.edit({ operations }),',
  '  batches: () => window.batches,',
  '  setPost: (post) => useStore.setState({ post }),',
  // The main list shows the entries, so this sidebar shows the working set’s scopes.
  "  showScopes: () => useStore.setState({ entryListShown: 'w' })",
  '};'
].join('\n');

/** The preload bridge: edits go through `edit` above. */
const BRIDGE = `
  window.batches = [];
  window.refuse = null;
  window.lag = 0;
  const answers = {
    'project.apply': (batch) => window.edit(batch),
    'project.snapshot': () => Promise.resolve(window.so.snapshot())
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (answers[path] ? answers[path](...args) : path === 'on' ? () => {} : Promise.resolve(undefined))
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
        name: 'entry-reorder',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The panels did not bundle');
  return chunk.code;
}

/** Five ready articles, newest first: One to Five. */
function blog(): ProjectState {
  return run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_one', title: 'One', publishedAt: '2026-05-01', draft: false },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_two', title: 'Two', publishedAt: '2026-04-01', draft: false },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_three', title: 'Three', publishedAt: '2026-03-01', draft: false },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_four', title: 'Four', publishedAt: '2026-02-01', draft: false },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_five', title: 'Five', publishedAt: '2026-01-01', draft: false }
  );
}

describe.skipIf(!browserInstalled)('reordering a collection’s entries in Content (#6718)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  const so = <R = unknown>(name: string, arg?: unknown): Promise<R> =>
    page.evaluate(([name, arg]) => (globalThis as unknown as { so: Record<string, (a: unknown) => unknown> }).so[name](arg), [
      name,
      arg
    ] as const) as Promise<R>;
  const project = async () => (await so<{ state: ProjectState }>('snapshot')).state;
  async function mount(state: ProjectState) {
    await page.evaluate(
      ([state, usage]) => (globalThis as unknown as { mount(s: unknown, u: unknown, e: unknown): void }).mount(state, usage, {}),
      [state as unknown, assetUsages(state)] as const
    );
  }
  const row = (title: string) => page.getByRole('option', { name: new RegExp(`^${title}\\b`) });
  const shown = () =>
    page
      .locator('[role="option"][data-post]')
      .evaluateAll((els) => els.map((e) => (e as unknown as { dataset: Record<string, string> }).dataset.post));
  /** The row's menu, opened from the keyboard as Shift+F10 opens it, once it shows its commands. */
  async function rowMenu(title: string) {
    await expect.poll(() => page.getByRole('menu').count()).toBe(0);
    await row(title).press('Shift+F10');
    const menu = page.getByRole('menu');
    await menu.getByRole('menuitem', { name: /^Move to first/ }).waitFor();
    return menu;
  }
  const toasts = async () => (await so<string[]>('toasts')).join(' ');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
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
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('moves an older entry to first from newest first, and turns the list to the collection’s order', async () => {
    await mount(blog());
    await so('setSort', 'newest');
    await expect.poll(shown).toEqual(['en_one', 'en_two', 'en_three', 'en_four', 'en_five']);
    const menu = await rowMenu('Three');
    // Under a date sort one place up or down is not what the list shows, so only first is offered.
    expect(await menu.getByRole('menuitem', { name: /^Move (up|down)/ }).count()).toBe(0);
    await menu.getByRole('menuitem', { name: /^Move to first/ }).click();
    const order = ['en_three', 'en_one', 'en_two', 'en_four', 'en_five'];
    await expect.poll(async () => (await project()).collections.posts.settings.entryOrder).toEqual(order);
    expect(await so<unknown[]>('batches')).toEqual([[{ type: 'entry.reorder', collectionId: 'posts', entryIds: order }]]);
    await expect.poll(() => so('sort')).toBe('order');
    await expect.poll(shown).toEqual(order);
    await expect.poll(toasts).toContain('Moved “Three” to first in Posts. The list now shows the collection’s own order.');
    // Already first, it says so rather than moving.
    const again = await rowMenu('Three');
    expect(await again.getByRole('menuitem', { name: /^Move to first/ }).getAttribute('aria-disabled')).toBe('true');
  });

  it('moves one place up or down under the collection’s order, never past either end', async () => {
    await mount(blog());
    await so('setSort', 'order');
    let menu = await rowMenu('One');
    expect(await menu.getByRole('menuitem', { name: /^Move up/ }).getAttribute('aria-disabled')).toBe('true');
    await menu.getByRole('menuitem', { name: /^Move down/ }).click();
    await expect.poll(shown).toEqual(['en_two', 'en_one', 'en_three', 'en_four', 'en_five']);
    await expect.poll(() => so('batches')).toHaveLength(1);
    menu = await rowMenu('Four');
    await menu.getByRole('menuitem', { name: /^Move up/ }).click();
    await expect.poll(shown).toEqual(['en_two', 'en_one', 'en_four', 'en_three', 'en_five']);
    expect((await project()).collections.posts.settings.entryOrder).toEqual(['en_two', 'en_one', 'en_four', 'en_three', 'en_five']);
    menu = await rowMenu('Five');
    expect(await menu.getByRole('menuitem', { name: /^Move down/ }).getAttribute('aria-disabled')).toBe('true');
  });

  it('moves to first over the whole collection while a find shows only some, with no up or down', async () => {
    // Six, so the list offers its find.
    await mount(
      run(blog(), { type: 'entry.create', collectionId: 'posts', entryId: 'en_six', title: 'Six', publishedAt: '2025-12-01', draft: false })
    );
    await so('setSort', 'order');
    await page.getByRole('textbox', { name: /^Find a post/ }).fill('Four');
    await expect.poll(shown).toEqual(['en_four']);
    const menu = await rowMenu('Four');
    expect(await menu.getByRole('menuitem', { name: /^Move (up|down)/ }).count()).toBe(0);
    await menu.getByRole('menuitem', { name: /^Move to first/ }).click();
    await expect
      .poll(async () => (await project()).collections.posts.settings.entryOrder)
      .toEqual(['en_four', 'en_one', 'en_two', 'en_three', 'en_five', 'en_six']);
  });

  it('offers no up or down while a status filter shows only some of the order', async () => {
    // Six with drafts among them, so the list offers its status filter.
    await mount(
      run(
        blog(),
        { type: 'entry.create', collectionId: 'posts', entryId: 'en_six', title: 'Six', publishedAt: '2025-12-01' },
        { type: 'entry.update', collectionId: 'posts', entryId: 'en_two', draft: true }
      )
    );
    await so('setSort', 'order');
    await page.getByRole('radio', { name: /Drafts/ }).click();
    await expect.poll(shown).toEqual(['en_two', 'en_six']);
    const menu = await rowMenu('Six');
    expect(await menu.getByRole('menuitem', { name: /^Move (up|down)/ }).count()).toBe(0);
    await menu.getByRole('menuitem', { name: /^Move to first/ }).click();
    await expect
      .poll(async () => (await project()).collections.posts.settings.entryOrder)
      .toEqual(['en_six', 'en_one', 'en_two', 'en_three', 'en_four', 'en_five']);
  });

  it('puts the collection back in date order from its options, offered only once it has an order of its own', async () => {
    await mount(blog());
    await page.getByTestId('collection-options-posts').click();
    // Its sorts show, so the menu is drawn: no reset with no order to reset.
    await page.getByRole('menu').getByText('Collection order').waitFor();
    expect(await page.getByRole('menuitem', { name: /Reset to date order/ }).count()).toBe(0);
    await page.keyboard.press('Escape');
    // An order chosen elsewhere, as another window's would be.
    await so('apply', [{ type: 'entry.reorder', collectionId: 'posts', entryIds: ['en_five', 'en_four', 'en_three', 'en_two', 'en_one'] }]);
    await so('setSort', 'order');
    await expect.poll(shown).toEqual(['en_five', 'en_four', 'en_three', 'en_two', 'en_one']);
    await page.getByTestId('collection-options-posts').click();
    await page.getByRole('menuitem', { name: /Reset to date order/ }).click();
    await expect.poll(async () => (await project()).collections.posts.settings.entryOrder).toBeUndefined();
    expect((await so<unknown[]>('batches')).at(-1)).toEqual([{ type: 'entry.reorder', collectionId: 'posts', entryIds: null }]);
    await expect.poll(shown).toEqual(['en_one', 'en_two', 'en_three', 'en_four', 'en_five']);
    await expect.poll(toasts).toContain('Posts is in date order again, newest first.');
  });
});

/**
 * The Posts list of a large blog in a real browser (#4302): only the rows in and near the panel's view are in the page,
 * however many posts the list holds, and the keyboard, type-ahead, picking, Select all, the open post brought into view
 * and the list's place kept while the panel is hidden still reach every post, drawn or not.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations, assetUsages } from '@pipeline/apply';
import { appCss } from './control-heights';
// Imported only so a change to the list reaches this test through the import graph (test:changed runs the tests a
// branch's changes reach). The page bundles them for the browser below.
import '../../src/renderer/src/panels/PostsPanel.tsx?raw';
import '../../src/renderer/src/components/WindowedRows.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://posts-window.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostsPanel } from ${src('renderer/src/panels/PostsPanel')};`,
  `import { ConfirmHost } from ${src('renderer/src/components/ConfirmDialog')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { applyOperations } from ${src('pipeline/apply')};`,
  'window.mount = (state, assetUsage) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: null, postView: 'write', contentCollection: 'posts'",
  '  }));',
  // The sidebar's view: hidden while another panel shows, as the editor hides it (never unmounted).
  "  flushSync(() => createRoot(document.getElementById('root')).render(h('div', { className: 'side-panel-view', id: 'view' }, h(PostsPanel), h(ConfirmHost))));",
  '};',
  // Main's side of an edit: applied by the engine, the project sent on.
  'window.edit = async (batch) => {',
  '  window.batches.push(batch.operations);',
  '  const s = useStore.getState().snapshot;',
  '  const r = applyOperations(s.state, batch.operations);',
  '  const revision = s.revision + 1;',
  '  useStore.setState({ snapshot: { ...s, state: r.state, revision } });',
  '  return { ok: true, revision, results: r.results };',
  '};',
  'window.so = {',
  '  snapshot: () => useStore.getState().snapshot,',
  '  toasts: () => useStore.getState().toasts.map((t) => t.text),',
  '  batches: () => window.batches,',
  '  post: () => useStore.getState().post,',
  '  setPost: (post) => useStore.setState({ post })',
  '};'
].join('\n');

const BRIDGE = `
  window.batches = [];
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

/** The sidebar, as tall as a short window, with the panel's own styles: its body scrolls the list. */
const FRAME = `#root { width: 280px; height: 600px; display: flex; flex-direction: column; } .side-panel-view[hidden] { display: none; }`;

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
        name: 'posts-window',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The panel did not bundle');
  return chunk.code;
}

const POSTS = 520;
const id = (n: number) => `en_p${String(n).padStart(4, '0')}`;
/** A blog of POSTS drafts, post N dated N days into 2020, so the list is newest (the highest N) first. One far down the
 *  list has a title of its own, for type-ahead to find. */
function blog(): ProjectState {
  const ops: EditOperation[] = [{ type: 'collection.create', collectionId: 'posts' } as EditOperation];
  for (let n = 1; n <= POSTS; n++) {
    const day = new Date(Date.UTC(2020, 0, n)).toISOString().slice(0, 10);
    ops.push({
      type: 'entry.create',
      collectionId: 'posts',
      entryId: id(n),
      title: n === 40 ? 'Zebra crossing' : `Post ${n}`,
      publishedAt: day
    } as EditOperation);
  }
  return applyOperations(createStarterState('business', 'Riverside Studio', false), ops).state;
}

describe.skipIf(!browserInstalled)('the Posts list of a large blog (#4302)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const state = blog();

  const so = <R = unknown>(name: string, arg?: unknown): Promise<R> =>
    page.evaluate(([name, arg]) => (globalThis as unknown as { so: Record<string, (a: unknown) => unknown> }).so[name](arg), [
      name,
      arg
    ] as const) as Promise<R>;
  async function mount() {
    await page.evaluate(([state, usage]) => (globalThis as unknown as { mount(s: unknown, u: unknown): void }).mount(state, usage), [
      state as unknown,
      assetUsages(state)
    ] as const);
    await page.locator('[role="option"]').first().waitFor();
  }
  const drawn = () => page.locator('[role="option"]').count();
  /** The post whose row has the focus, and its place in the list. */
  const focused = () =>
    page.evaluate(() => {
      const el = (
        globalThis as unknown as {
          document: { activeElement: { dataset?: Record<string, string>; getAttribute?(n: string): string | null } | null };
        }
      ).document.activeElement;
      return { post: el?.dataset?.post ?? null, pos: el?.getAttribute?.('aria-posinset') ?? null };
    });
  /** Whether a post's row is in the page and inside the list's view. */
  const inView = (post: string) =>
    page.evaluate((post) => {
      const doc = (globalThis as unknown as { document: { querySelector(s: string): { getBoundingClientRect(): DOMRect } | null } })
        .document;
      const row = doc.querySelector(`[data-post="${post}"]`);
      const body = doc.querySelector('.posts-panel > .panel-body');
      if (!row || !body) return false;
      const r = row.getBoundingClientRect();
      const b = body.getBoundingClientRect();
      return r.height > 0 && r.top >= b.top - 1 && r.bottom <= b.bottom + 1;
    }, post);
  const body = () => page.locator('.posts-panel > .panel-body');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    context.setDefaultTimeout(10_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const css = `${appCss('panels/PostsPanel.css')}\n${FRAME}`;
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('draws only the rows near the view, each saying its place in the whole list, as it is found and scrolled', async () => {
    await mount();
    await expect.poll(drawn).toBeLessThan(60);
    const first = page.locator('[role="option"]').first();
    expect(await first.getAttribute('data-post')).toBe(id(POSTS));
    expect(await first.getAttribute('aria-posinset')).toBe('1');
    expect(await first.getAttribute('aria-setsize')).toBe(String(POSTS));
    // The body is as tall as the whole list, so its scrollbar is the whole list's.
    expect(await body().evaluate((el) => el.scrollHeight)).toBeGreaterThan(POSTS * 30);
    // Scrolled to the end: the last posts are drawn, and still only a few dozen rows.
    await body().evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect.poll(() => page.locator(`[data-post="${id(1)}"]`).count()).toBe(1);
    expect(await drawn()).toBeLessThan(60);
    // A find that matches over a hundred posts draws a few dozen of them.
    await body().evaluate((el) => (el.scrollTop = 0));
    // Post 1, 10 to 19 and 100 to 199.
    await page.locator('input[aria-label^="Find "]').fill('Post 1');
    await expect.poll(() => page.locator('[role="option"]').first().getAttribute('aria-setsize')).toBe('111');
    expect(await drawn()).toBeLessThan(60);
  });

  it('moves the focus over every post with the arrows, Home, End and type-ahead, drawn or not', async () => {
    await mount();
    await page.locator('[role="option"]').first().focus();
    await page.keyboard.press('End');
    await expect.poll(focused).toEqual({ post: id(1), pos: String(POSTS) });
    expect(await inView(id(1))).toBe(true);
    await page.keyboard.press('ArrowUp');
    await expect.poll(focused).toEqual({ post: id(2), pos: String(POSTS - 1) });
    await page.keyboard.press('Home');
    await expect.poll(focused).toEqual({ post: id(POSTS), pos: '1' });
    await page.keyboard.press('ArrowDown');
    await expect.poll(focused).toEqual({ post: id(POSTS - 1), pos: '2' });
    // Type-ahead finds a title far below the rows drawn.
    await page.keyboard.press('z');
    await expect.poll(focused).toEqual({ post: id(40), pos: String(POSTS - 39) });
    expect(await inView(id(40))).toBe(true);
    // Focus only: nothing was opened.
    expect(await so('post')).toBe(null);
    expect(await drawn()).toBeLessThan(80);
  });

  it('picks a range past the rows drawn, and Select all picks and changes every post, drawn or not', async () => {
    await mount();
    await page.locator('[role="option"]').first().focus();
    await page.keyboard.press('End');
    await page.keyboard.press('Shift+ArrowUp');
    await page.keyboard.press('Shift+ArrowUp');
    await expect.poll(() => page.getByRole('group', { name: /selected/ }).getAttribute('aria-label')).toBe('3 posts selected');
    await page.keyboard.press('Meta+a');
    await expect.poll(() => page.getByRole('group', { name: /selected/ }).getAttribute('aria-label')).toBe(`${POSTS} posts selected`);
    // Every drawn row is marked picked, wherever the list is scrolled.
    await body().evaluate((el) => (el.scrollTop = el.scrollHeight / 2));
    await expect.poll(() => page.locator('[role="option"][aria-selected="false"]').count()).toBe(0);
    await page.getByTestId('posts-bulk-actions').click();
    await page.getByRole('menuitem', { name: 'Add to next publish' }).click();
    await expect.poll(async () => (await so<unknown[][]>('batches')).length).toBe(1);
    const [batch] = await so<Array<Array<{ entryId: string; draft: boolean }>>>('batches');
    expect(batch).toHaveLength(POSTS);
    expect(new Set(batch.map((op) => op.entryId))).toEqual(new Set(Array.from({ length: POSTS }, (_, i) => id(i + 1))));
    expect(batch.every((op) => op.draft === false)).toBe(true);
  });

  it('brings the open post into view without taking the focus, and keeps its place while the panel is hidden', async () => {
    await mount();
    await so('setPost', { collectionId: 'posts', entryId: id(60) });
    await expect.poll(() => inView(id(60))).toBe(true);
    expect(await page.locator(`[data-post="${id(60)}"]`).getAttribute('aria-current')).toBe('true');
    expect((await focused()).post).toBe(null);
    // Hidden as another panel shows, and shown again: scrolled where it was, with the rows there drawn.
    const top = await body().evaluate((el) => el.scrollTop);
    expect(top).toBeGreaterThan(1000);
    const view = page.locator('#view');
    await view.evaluate((el) => ((el as unknown as { hidden: boolean }).hidden = true));
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await view.evaluate((el) => ((el as unknown as { hidden: boolean }).hidden = false));
    await expect.poll(() => body().evaluate((el) => el.scrollTop)).toBe(top);
    await expect.poll(() => inView(id(60))).toBe(true);
    expect(await drawn()).toBeLessThan(60);
  });
});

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
/** A box on the page, as getBoundingClientRect gives it. */
type Box = { top: number; bottom: number; height: number };
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostsPanel } from ${src('renderer/src/panels/PostsPanel')};`,
  `import { ConfirmHost } from ${src('renderer/src/components/ConfirmDialog')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { Hideable } from ${src('renderer/src/lib/hideable')};`,
  `import { applyOperations } from ${src('pipeline/apply')};`,
  'window.mount = (state, assetUsage) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: null, postView: 'write', contentCollection: 'posts'",
  '  }));',
  // The sidebar's view: hidden while another panel shows, as the editor hides it (never unmounted).
  '  const View = () => {',
  '    const [hidden, setHidden] = useState(false);',
  '    window.setHidden = (v) => flushSync(() => setHidden(v));',
  "    return h('div', { className: 'side-panel-view', id: 'view', hidden }, h(Hideable, { hidden }, h(PostsPanel)), h(ConfirmHost));",
  '  };',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(View)));",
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
/** Every post, newest first, and those a find for “Post 1” keeps: 199 to 100, 19 to 10, and 1. */
const NEWEST = Array.from({ length: POSTS }, (_, i) => id(POSTS - i));
const FOUND = NEWEST.filter((p) => /^en_p0*1\d{0,2}$/.test(p) && Number(p.slice(4)) < 200);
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
      const doc = (globalThis as unknown as { document: { querySelector(s: string): { getBoundingClientRect(): Box } | null } }).document;
      const row = doc.querySelector(`[data-post="${post}"]`);
      const body = doc.querySelector('.posts-panel > .panel-body');
      if (!row || !body) return false;
      const r = row.getBoundingClientRect();
      const b = body.getBoundingClientRect();
      return r.height > 0 && r.top >= b.top - 1 && r.bottom <= b.bottom + 1;
    }, post);
  const body = () => page.locator('.posts-panel > .panel-body');
  /** Scroll the list's body: halfway, to its end, or to a place in px; and where it is scrolled to. */
  const scroll = (to: 'half' | 'end' | number) =>
    body().evaluate((el, to) => {
      const b = el as unknown as { scrollTop: number; scrollHeight: number };
      b.scrollTop = to === 'half' ? b.scrollHeight / 2 : to === 'end' ? b.scrollHeight : to;
    }, to);
  /** Two frames of the page's, so what a frame does has been drawn. */
  const frames = () =>
    page.evaluate(() => {
      const page = globalThis as unknown as { requestAnimationFrame(f: () => void): number };
      return new Promise<void>((r) => page.requestAnimationFrame(() => page.requestAnimationFrame(r)));
    });
  const scrolled = () => body().evaluate((el) => (el as unknown as { scrollTop: number }).scrollTop);
  /** The rows drawn, in the page's order: each one's post, its place in the list and the list's size as it says them,
   *  and whether it is in the list's view. */
  const rows = () =>
    page.locator('[role="option"]').evaluateAll((els) =>
      els.map((el) => {
        const row = el as unknown as {
          dataset: Record<string, string>;
          getAttribute(n: string): string | null;
          getBoundingClientRect(): Box;
          closest(s: string): { getBoundingClientRect(): Box } | null;
        };
        const view = row.closest('.panel-body')!.getBoundingClientRect();
        const r = row.getBoundingClientRect();
        return {
          post: row.dataset.post,
          pos: Number(row.getAttribute('aria-posinset')),
          size: Number(row.getAttribute('aria-setsize')),
          shown: r.height > 0 && r.bottom > view.top + 1 && r.top < view.bottom - 1
        };
      })
    );
  /** Whether every row drawn is the post at its place in `want`, says the list holds `want.length`, and some are in view. */
  const drawsOf = async (want: string[]) => {
    const all = await rows();
    return all.some((r) => r.shown) && all.every((r) => r.size === want.length && want[r.pos - 1] === r.post);
  };
  /** Whether some rows are in the list's view, and all of those are between places `from` and `to`. */
  const inRange = (all: Array<{ pos: number; shown: boolean }>, from: number, to: number) => {
    const shown = all.filter((r) => r.shown);
    return shown.length > 0 && shown.every((r) => r.pos > from && r.pos < to);
  };
  /** The first post in the list's view. */
  const firstShown = async () => (await rows()).find((r) => r.shown)?.post ?? null;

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
    expect(await drawsOf(NEWEST)).toBe(true);
    expect((await rows())[0]).toMatchObject({ post: id(POSTS), pos: 1, size: POSTS });
    expect(await page.locator(`[data-post="${id(1)}"]`).count()).toBe(0);
    // The body is as tall as the whole list, so its scrollbar is the whole list's.
    expect(await body().evaluate((el) => (el as unknown as { scrollHeight: number }).scrollHeight)).toBeGreaterThan(POSTS * 30);
    // Scrolled halfway: the posts there are drawn, at their places, and the first ones are not (but the tab stop's).
    await scroll('half');
    await expect.poll(async () => inRange(await rows(), 200, 320)).toBe(true);
    expect(await drawsOf(NEWEST)).toBe(true);
    expect(await page.locator(`[data-post="${id(POSTS - 1)}"]`).count()).toBe(0);
    expect(await drawn()).toBeLessThan(60);
    // Scrolled to the end: the last posts are drawn, and still only a few dozen rows.
    await scroll('end');
    await expect.poll(() => inView(id(1))).toBe(true);
    expect(await drawsOf(NEWEST)).toBe(true);
    expect(await drawn()).toBeLessThan(60);
    // A find that matches over a hundred posts draws a few dozen of them, at their places in what it found.
    await scroll(0);
    await page.locator('input[aria-label^="Find "]').fill('Post 1');
    expect(FOUND).toHaveLength(111);
    await expect.poll(() => drawsOf(FOUND)).toBe(true);
    expect(await drawn()).toBeLessThan(60);
  });

  it('moves the focus over every post with the arrows, Home, End and type-ahead, drawn or not', async () => {
    await mount();
    await page.locator('[role="option"]').first().focus();
    // Scrolled away from the focused row: the row after it is no longer drawn, and Down still reaches it.
    await scroll('half');
    await expect.poll(() => page.locator(`[data-post="${id(POSTS - 1)}"]`).count()).toBe(0);
    await page.keyboard.press('ArrowDown');
    await expect.poll(focused).toEqual({ post: id(POSTS - 1), pos: '2' });
    expect(await inView(id(POSTS - 1))).toBe(true);
    await page.keyboard.press('End');
    await expect.poll(focused).toEqual({ post: id(1), pos: String(POSTS) });
    expect(await inView(id(1))).toBe(true);
    // Scrolled back to the top: Up still reaches the row before the last, no longer drawn.
    await scroll(0);
    await expect.poll(() => page.locator(`[data-post="${id(2)}"]`).count()).toBe(0);
    await page.keyboard.press('ArrowUp');
    await expect.poll(focused).toEqual({ post: id(2), pos: String(POSTS - 1) });
    await page.keyboard.press('Home');
    await expect.poll(focused).toEqual({ post: id(POSTS), pos: '1' });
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
    const picked = () =>
      page
        .locator('[role="option"][aria-selected="true"]')
        .evaluateAll((els) => els.map((e) => (e as unknown as { dataset: Record<string, string> }).dataset.post));
    await page.locator('[role="option"]').first().focus();
    // Scrolled away from the focused row: Shift+Down picks it and the next, which was not drawn.
    await scroll('half');
    await expect.poll(() => page.locator(`[data-post="${id(POSTS - 1)}"]`).count()).toBe(0);
    await page.keyboard.press('Shift+ArrowDown');
    await expect.poll(picked).toEqual([id(POSTS), id(POSTS - 1)]);
    await expect.poll(focused).toEqual({ post: id(POSTS - 1), pos: '2' });
    // The range runs on from where it started.
    await page.keyboard.press('Shift+ArrowDown');
    await expect.poll(picked).toEqual([id(POSTS), id(POSTS - 1), id(POSTS - 2)]);
    await page.keyboard.press('Meta+a');
    await expect.poll(() => page.getByRole('group', { name: /selected/ }).getAttribute('aria-label')).toBe(`${POSTS} posts selected`);
    // Every drawn row is marked picked, wherever the list is scrolled.
    await scroll('half');
    await expect.poll(() => page.locator('[role="option"][aria-selected="false"]').count()).toBe(0);
    await page.getByTestId('posts-bulk-actions').click();
    await page.getByRole('menuitem', { name: 'Add to next publish' }).click();
    await expect.poll(async () => (await so<unknown[][]>('batches')).length).toBe(1);
    const [batch] = await so<Array<Array<{ entryId: string; draft: boolean }>>>('batches');
    expect(batch).toHaveLength(POSTS);
    expect(new Set(batch.map((op) => op.entryId))).toEqual(new Set(NEWEST));
    expect(batch.every((op) => op.draft === false)).toBe(true);
  });

  it('brings the open post into view without taking the focus, and keeps its place while the panel is hidden', async () => {
    await mount();
    // Another row keeps the list's tab stop, and the focus is in the find.
    await page.locator('[role="option"]').first().focus();
    const find = page.locator('input[aria-label^="Find "]');
    await find.focus();
    expect(await page.locator(`[data-post="${id(60)}"]`).count()).toBe(0);
    await so('setPost', { collectionId: 'posts', entryId: id(60) });
    await expect.poll(() => inView(id(60))).toBe(true);
    expect(await page.locator(`[data-post="${id(60)}"]`).getAttribute('aria-current')).toBe('true');
    expect(
      await find.evaluate((el) => el === (el as unknown as { ownerDocument: { activeElement: unknown } }).ownerDocument.activeElement)
    ).toBe(true);
    // Scrolled on by hand, then hidden as another panel shows, and shown again: scrolled where it was, with the rows
    // there drawn.
    await scroll(8000);
    await expect.poll(async () => inRange(await rows(), 100, POSTS)).toBe(true);
    const top = await scrolled();
    const shown = await firstShown();
    expect(shown).not.toBe(null);
    await page.evaluate(() => (globalThis as unknown as { setHidden(v: boolean): void }).setHidden(true));
    await frames();
    await page.evaluate(() => (globalThis as unknown as { setHidden(v: boolean): void }).setHidden(false));
    await expect.poll(scrolled).toBe(top);
    await expect.poll(firstShown).toBe(shown);
    expect(await drawsOf(NEWEST)).toBe(true);
    expect(await drawn()).toBeLessThan(60);
    // A post opened while the panel is hidden is brought into view once it shows again.
    await page.evaluate(() => (globalThis as unknown as { setHidden(v: boolean): void }).setHidden(true));
    await so('setPost', { collectionId: 'posts', entryId: id(300) });
    await frames();
    await page.evaluate(() => (globalThis as unknown as { setHidden(v: boolean): void }).setHidden(false));
    await expect.poll(() => inView(id(300))).toBe(true);
  });
});

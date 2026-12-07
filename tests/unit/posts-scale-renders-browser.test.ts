/**
 * The Posts list and the writer at scale, in the real panels and store in a real browser over a stand-in for the
 * preload bridge, with React's renders counted through the DevTools hook (as the editor's perf counters read them): a
 * change to the project that leaves the posts alone draws none of the list's rows again, and a change to one post
 * draws only its row; a key in the find leaves each row's options button alone, and that button still opens the menu
 * of the post it sits on; and a run of keys in the writer draws the writer again only when what it shows changes.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { assetUsages } from '@pipeline/apply';
import { run } from './fixtures/seo-site';
// Imported only so a change to either panel reaches this test through the import graph (test:changed runs the tests a
// branch's changes reach). The page bundles them for the browser below.
import '../../src/renderer/src/panels/PostsPanel.tsx?raw';
import '../../src/renderer/src/panels/PostWriter.tsx?raw';
import '../../src/renderer/src/lib/post-draft.ts?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://posts-scale-renders.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const POSTS = 30;

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostsPanel } from ${src('renderer/src/panels/PostsPanel')};`,
  `import { PostWriter } from ${src('renderer/src/panels/PostWriter')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks(window.__packs);',
  'window.mount = (state, post, assetUsage) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: post ? { collectionId: 'posts', entryId: post } : null, postView: 'write', contentCollection: 'posts'",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(post ? h(PostWriter, { hidden: false }) : h('div', { style: { width: '280px' } }, h(PostsPanel))));",
  '};',
  // The project as a snapshot brings it after an edit: what the edit left alone keeps its identity.
  'window.change = (edit) => { const s = useStore.getState().snapshot; flushSync(() => useStore.setState({ snapshot: { ...s, revision: s.revision + 1, state: edit(s.state) } })); };'
].join('\n');

/** React's renders, by component name, as the editor's perf counters read them (src/renderer/src/lib/perf.ts). */
const HOOK = `
  window.renders = {};
  const count = (root) => {
    const top = root && root.current;
    if (!top || (top.alternate && top.child === top.alternate.child)) return;
    const stack = [];
    for (let c = top.child; c; c = c.sibling) stack.push(c);
    while (stack.length) {
      const f = stack.pop();
      if ((f.tag === 0 || f.tag === 11 || f.tag === 15) && (f.flags & 1) === 1) {
        const t = f.type;
        const name = (t && (t.displayName || t.name || (t.render && (t.render.displayName || t.render.name)))) || '?';
        window.renders[name] = (window.renders[name] || 0) + 1;
      }
      if (f.alternate && f.child === f.alternate.child) continue;
      for (let c = f.child; c; c = c.sibling) stack.push(c);
    }
  };
  let renderers = 0;
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, inject: () => ++renderers, onCommitFiberRoot: (_, root) => count(root), onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, setStrictMode() {}, checkDCE() {} };
`;

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => (path === 'on' ? () => {} : Promise.resolve(undefined))
  });
  window.builder = any('');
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
        name: 'posts-scale-renders',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('The panels did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** A blog of POSTS posts, "Post 01" to "Post 30", each with a line of text. */
function site(): ProjectState {
  const ops: EditOperation[] = [{ type: 'collection.create', collectionId: 'posts' } as EditOperation];
  for (let n = 1; n <= POSTS; n++)
    ops.push({
      type: 'entry.create',
      collectionId: 'posts',
      entryId: `en_p${pad(n)}`,
      title: `Post ${pad(n)}`,
      publishedAt: `2026-01-${pad(n)}`,
      draft: false,
      body: [{ type: 'p', spans: [{ text: `The text of post ${n}.` }] }]
    } as EditOperation);
  return run(createStarterState('business', 'Riverside Studio', false), ...ops);
}

describe.skipIf(!browserInstalled)('the Posts list and the writer at scale', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];

  async function open(post?: string, opts: { at?: string } = {}) {
    const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    if (opts.at) await page.clock.install({ time: new Date(opts.at) });
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${built.styles}</style><body><div id="root" style="display:flex;width:900px;height:800px"></div><script>${HOOK}${BRIDGE}window.__packs = ${JSON.stringify(listThemes()).replace(/</g, '\\u003c')};</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
    const state = site();
    await page.evaluate(([state, post, usage]) => (globalThis as unknown as { mount(...a: unknown[]): void }).mount(state, post, usage), [
      state as unknown,
      post ?? null,
      assetUsages(state)
    ] as const);
  }
  const renders = () => page.evaluate(() => (globalThis as unknown as { renders: Record<string, number> }).renders);
  const resetRenders = () => page.evaluate(() => void ((globalThis as unknown as { renders: Record<string, number> }).renders = {}));
  const row = (id: string) => page.locator(`[role="option"][data-post="${id}"]`);

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  it('draws no row again for a change that leaves the posts alone, and only the changed post’s row for one that does', async () => {
    await open();
    await expect.poll(() => page.locator('[role="option"][data-post]').count()).toBe(POSTS);
    await resetRenders();
    // A page's heading changed on the canvas: the posts are the same objects in the new snapshot.
    await page.evaluate(() =>
      (globalThis as unknown as { change(e: (s: { site: object }) => object): void }).change((s) => ({ ...s, site: { ...s.site } }))
    );
    expect((await renders()).Marked ?? 0).toBe(0);
    // One post retitled: its row shows it, and no other row is drawn again.
    await resetRenders();
    await page.evaluate(() =>
      (
        globalThis as unknown as { change(e: (s: { collections: Record<string, { entries: Record<string, object> }> }) => object): void }
      ).change((s) => {
        const posts = s.collections.posts;
        return {
          ...s,
          collections: {
            ...s.collections,
            posts: { ...posts, entries: { ...posts.entries, en_p07: { ...posts.entries.en_p07, title: 'Seventh, renamed' } } }
          }
        };
      })
    );
    await expect.poll(() => row('en_p07').locator('.post-title').textContent()).toBe('Seventh, renamed');
    expect(await row('en_p07').getAttribute('aria-label')).toMatch(/^Seventh, renamed, /);
    expect((await renders()).Marked).toBe(1);
  });

  it('shows a date with its year once the year has turned, at the next change to the project', async () => {
    // The last post is dated 30 January 2026, shown without its year during 2026.
    await open(undefined, { at: '2026-12-31T22:00:00' });
    const date = row(`en_p${POSTS}`).locator('.post-meta time');
    await expect.poll(() => date.textContent()).not.toMatch(/2026/);
    await page.clock.setSystemTime(new Date('2027-01-01T09:00:00'));
    await page.evaluate(() =>
      (globalThis as unknown as { change(e: (s: { site: object }) => object): void }).change((s) => ({ ...s, site: { ...s.site } }))
    );
    await expect.poll(() => date.textContent()).toMatch(/2026/);
  });

  it('leaves each row’s options button alone while finding, and the button still opens its own post’s menu', async () => {
    await open();
    const find = page.locator('input[aria-label^="Find "]');
    await expect.poll(() => page.locator('[role="option"][data-post]').count()).toBe(POSTS);
    if (!(await find.isVisible())) await page.keyboard.press('ControlOrMeta+f');
    await find.focus();
    await resetRenders();
    // "Post" is in every title: each row is drawn again for its highlight, its options button is not.
    await page.keyboard.type('Pos');
    await expect.poll(() => page.locator('[role="option"][data-post] mark').count()).toBe(POSTS);
    const counted = await renders();
    expect(counted.Marked).toBeGreaterThanOrEqual(POSTS);
    expect(counted.Tooltip ?? 0).toBeLessThan(POSTS);
    expect(counted.RowMore ?? 0).toBe(0);
    expect(counted.RowGlyph ?? 0).toBe(0);
    // Narrowed to one post, its options button is for that post.
    await page.keyboard.type('t 12');
    await expect.poll(() => page.locator('[role="option"][data-post]').count()).toBe(1);
    const options = row('en_p12').locator('button[aria-haspopup="menu"]');
    expect(await options.getAttribute('aria-label')).toBe('Post 12 options');
    await row('en_p12').hover();
    await options.click();
    // The open menu is this post's (the button says so only for the post the menu was opened for); the menu hides the
    // rest of the page from the accessibility tree, so the button is found by its markup.
    await expect.poll(() => page.getByRole('menu').count()).toBe(1);
    await expect.poll(() => options.getAttribute('aria-expanded')).toBe('true');
  });

  it('draws the writer again for a run of keys only when what it shows changes, never on each key', async () => {
    await open('en_p05');
    const body = page.locator('.post-body[contenteditable="true"]');
    await body.waitFor();
    await body.click();
    await page.keyboard.press('ControlOrMeta+End');
    // The first key marks the post unsaved, which the writer shows; that settled, the rest draw nothing.
    await page.waitForTimeout(100);
    await resetRenders();
    await page.keyboard.type('x');
    await expect.poll(async () => (await renders()).PostEditor ?? 0).toBeGreaterThan(0);
    await page.waitForTimeout(100);
    await resetRenders();
    for (const key of ' and more') {
      await page.keyboard.type(key);
      await page.waitForTimeout(20);
    }
    await expect.poll(() => body.textContent()).toContain('post 5.x and more');
    expect((await renders()).PostEditor ?? 0).toBe(0);
  });
});

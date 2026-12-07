/**
 * New ‹entry› from Content's main list (#4078): the list shown in the writer's place while no entry is open names the
 * new entry where its New button is, in the main area, and the sidebar's own New still opens the sidebar's form. One
 * title is typed for one new entry, wherever its form shows: it is never lost, and never made twice. The list also
 * offers the collection's Categories and tags… (its groupings' own names, for records) where it has any. The real
 * Content panel, writer and store run in a real browser, over a stand-in for the preload bridge; making an entry waits
 * for the test.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { assetUsages } from '@pipeline/apply';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://entry-list-new.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostsPanel } from ${src('renderer/src/panels/PostsPanel')};`,
  `import { PostWriter } from ${src('renderer/src/panels/PostWriter')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { applyOperations } from ${src('pipeline/apply')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks(window.__packs);',
  'function Editor() {',
  '  return h("div", { style: { display: "flex" } }, h("div", { id: "panel", style: { width: "280px" } }, h(PostsPanel)), h("div", { id: "writer", style: { flex: 1 } }, h(PostWriter, { hidden: false })));',
  '}',
  'window.mount = (state, collection, readOnly) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: readOnly ?? null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', workspace: 'posts', post: null, postView: 'write', contentCollection: collection, contentIndex: false",
  '  }));',
  "  window.reactRoot ??= createRoot(document.getElementById('root'));",
  '  flushSync(() => window.reactRoot.render(null));',
  '  flushSync(() => window.reactRoot.render(h(Editor)));',
  '};',
  // Main's side of an edit: applied, the project sent on, then answered. Making an entry waits until the test lets it go.
  'window.edit = async (batch) => {',
  '  const making = batch.operations.some((o) => o.type === "entry.create");',
  '  if (making) await new Promise((r) => (window.release = r));',
  '  else await new Promise((r) => setTimeout(r, 30));',
  '  if (making) window.release = null;',
  '  const s = useStore.getState().snapshot;',
  "  if (batch.expectedRevision !== undefined && batch.expectedRevision !== s.revision) return { ok: false, revision: s.revision, error: { code: 'STALE_REVISION', message: 'Stale' } };",
  '  const r = applyOperations(s.state, batch.operations);',
  '  const revision = s.revision + 1;',
  '  useStore.setState({ snapshot: { ...s, state: r.state, revision } });',
  "  return { ok: true, revision, results: r.results, entryId: 'h' + revision };",
  '};',
  'window.so = {',
  '  titles: (c) => Object.values(useStore.getState().snapshot.state.collections[c].entries).map((e) => e.title).sort(),',
  '  open: () => { const p = useStore.getState().post; return p && useStore.getState().snapshot.state.collections[p.collectionId].entries[p.entryId]?.title; },',
  '  toasts: () => useStore.getState().toasts.map((t) => t.text),',
  '  drafting: () => useStore.getState().drafting,',
  // The control with focus: its name, and which side of the window it is in.
  '  focused: () => { const a = document.activeElement; if (!a || a === document.body) return "body"; const where = a.closest("#panel") ? "sidebar" : a.closest("#writer") ? "main" : "elsewhere"; return `${where}: ${a.getAttribute("aria-label") ?? a.textContent?.trim() ?? a.className}`; },',
  '  waiting: () => typeof window.release === "function",',
  '  set: (patch) => flushSync(() => useStore.setState(patch)),',
  '  release: () => window.release()',
  '};'
].join('\n');

/** The preload bridge: edits go through `edit` above; everything else answers nothing. */
const BRIDGE = `
  const answers = {
    'project.apply': (batch) => window.edit(batch)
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
        name: 'entry-list-new',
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

/** A blog (with categories and tags) of two posts, and a Team of records with no groupings. */
function site(): ProjectState {
  return run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_zero', title: 'Post 0', publishedAt: '2027-01-02' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_one', title: 'Post 1', publishedAt: '2027-03-02' },
    {
      type: 'collection.create',
      collectionId: 'team',
      name: 'Team',
      kind: 'structured',
      singularName: 'Team member',
      route: '/team/',
      fields: {}
    },
    { type: 'entry.create', collectionId: 'team', entryId: 'en_ana', title: 'Ana Ruiz', draft: false }
  );
}

describe.skipIf(!browserInstalled)('New ‹entry› in Content’s main list (#4078)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const start = site();

  const so = <R = unknown>(name: string, arg?: unknown): Promise<R> =>
    page.evaluate(([name, arg]) => (globalThis as unknown as { so: Record<string, (a: unknown) => unknown> }).so[name](arg), [
      name,
      arg
    ] as const) as Promise<R>;
  const focused = () => so<string>('focused');
  const titles = (c = 'posts') => so<string[]>('titles', c);
  const main = () => page.locator('#writer');
  const sidebar = () => page.locator('#panel');
  async function release() {
    await expect.poll(() => so<boolean>('waiting')).toBe(true);
    await so('release');
  }
  async function mount(collection: string, readOnly: unknown = null, state: ProjectState = start) {
    await page.evaluate(
      ([state, collection, readOnly]) =>
        (globalThis as unknown as { mount(s: unknown, c: unknown, r: unknown): void }).mount(state, collection, readOnly),
      [state as unknown, collection, readOnly] as const
    );
    await main().locator('.entry-list').waitFor();
  }

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__packs = ${JSON.stringify(listThemes()).replace(/</g, '\\u003c')};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('names the new entry in the main list where its New button is, and makes it from there', async () => {
    await mount('posts');
    await main().getByRole('button', { name: 'New post', exact: true }).click();
    await expect.poll(focused).toBe('main: New post title');
    // Nothing opens in the sidebar: one form, where it was asked for.
    expect(await sidebar().getByLabel('New post title').count()).toBe(0);
    await page.keyboard.type('Post 2');
    await page.keyboard.press('Enter');
    await release();
    await expect.poll(() => so('open')).toBe('Post 2');
    expect(await titles()).toEqual(['Post 0', 'Post 1', 'Post 2']);
  });

  it('offers the collection’s Categories and tags… in the main list, and its groupings’ names for records', async () => {
    await mount('posts');
    await main().getByRole('button', { name: 'Categories and tags…' }).click();
    await expect(page.getByRole('dialog', { name: 'Categories and tags' }).count()).resolves.toBe(1);
    await page.getByRole('button', { name: 'Done' }).click();
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0);
  });

  it('offers no Categories and tags… while the project is read-only, nor for a collection with no groupings', async () => {
    await mount('posts', { reason: 'Opened read-only.' });
    expect(await main().getByRole('button', { name: /Categories and tags/ }).count()).toBe(0);
    await mount('team');
    expect(await main().getByRole('button', { name: /Groupings|Categories/ }).count()).toBe(0);
  });
});

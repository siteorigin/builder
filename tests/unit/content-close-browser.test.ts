/**
 * Content's Close (#4932): every state of the Content workspace has one at its top end, as the SEO view and Site
 * settings do, and it gives the page back. The real writer and store run in a real browser.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://content-close.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { applyOperations } from ${src('pipeline/apply')};`,
  `import { PostWriter } from ${src('renderer/src/panels/PostWriter')};`,
  `import { setState, useStore } from ${src('renderer/src/store')};`,
  'function Editor() {',
  '  const writing = useStore((s) => s.workspace === "posts");',
  '  return h("div", null, h("nav", { className: "rail" }, h("button", { "data-rail": "posts" }, "Content")), h("div", { id: "writer" }, h(PostWriter, { hidden: !writing })));',
  '}',
  // Main as the writer meets it. Held, a change waits to be answered until it is released.
  'const main = { state: null, revision: 1, hold: false, held: [], sent: 0 };',
  'window.mainApply = (batch) => new Promise((done) => {',
  '  main.sent++;',
  '  const answer = () => { main.state = applyOperations(main.state, batch.operations).state; main.revision++; flushSync(() => useStore.setState({ snapshot: { ...useStore.getState().snapshot, state: main.state, revision: main.revision } })); done({ ok: true, revision: main.revision, results: batch.operations.map(() => ({})) }); };',
  '  if (main.hold) main.held.push(answer); else answer();',
  '});',
  'window.hold = () => { main.hold = true; };',
  'window.release = () => { main.hold = false; main.held.splice(0).forEach((answer) => answer()); };',
  'window.sent = () => main.sent;',
  'window.mount = (state, over) => {',
  '  main.state = state;',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId",
  '  }));',
  "  flushSync(() => setState({ leftTab: 'posts', ...over }));",
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(Editor)));",
  '};',
  'window.where = () => { const s = useStore.getState(); return { leftTab: s.leftTab, workspace: s.workspace, post: s.post?.entryId ?? null }; };'
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'on' ? () => {} : path === 'project.apply' ? window.mainApply(...args) : Promise.resolve(undefined))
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
        name: 'content-close',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The writer did not bundle');
  return chunk.code;
}

const empty = (): ProjectState => createStarterState('blank', 'Riverside Studio', false);
const posts = (): ProjectState =>
  run(
    empty(),
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_spring', title: 'Spring classes', draft: true }
  );

describe.skipIf(!browserInstalled)('Content’s Close (#4932)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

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
    await context.close();
    expect(errors).toEqual([]);
  });

  const states: Array<[string, () => ProjectState, Record<string, unknown>, string]> = [
    ['with no collection yet', empty, {}, '.content-start'],
    ['at the collections', posts, { contentIndex: true }, '.post-none:has-text("Choose a collection")'],
    ['on a collection’s entries', posts, { contentCollection: 'posts' }, '.post-bar-actions'],
    ['with an entry open', posts, { post: { collectionId: 'posts', entryId: 'en_spring' }, postView: 'write' }, '.post-page']
  ];

  type Window = { mount(s: unknown, o: unknown): void; where(): unknown; hold(): void; release(): void; sent(): number };
  const mount = (state: ProjectState, over: Record<string, unknown>) =>
    page.evaluate(([state, over]) => (globalThis as unknown as Window).mount(state, over), [state, over] as const);
  const where = () => page.evaluate(() => (globalThis as unknown as Window).where());
  const open = { post: { collectionId: 'posts', entryId: 'en_spring' }, postView: 'write' };

  it.each(states)('gives the page back %s', async (_, state, over, shown) => {
    await mount(state(), over);
    await page.locator(`#writer ${shown}`).first().waitFor();
    const close = page.locator('#writer').getByRole('button', { name: 'Close Content', exact: true });
    expect(await close.count()).toBe(1);
    await close.click();
    await page.locator('#writer .post-writer').waitFor({ state: 'hidden' });
    // The entry open in the writer stays in it.
    expect(await where()).toEqual({ leftTab: 'pages', workspace: null, post: 'post' in over ? 'en_spring' : null });
    // Focus goes to where Content opens from.
    await page.locator('.rail [data-rail="posts"]:focus').waitFor();
  });

  it.each(['Content', 'Posts'])('is not undone by the %s crumb still waiting for a save', async (crumb) => {
    await mount(posts(), open);
    await page.evaluate(() => (globalThis as unknown as Window).hold());
    await page.locator('#writer .post-title-input').fill('Spring classes, booking now');
    await page.locator('#writer .post-crumbs').getByRole('button', { name: crumb, exact: true }).click();
    await page.waitForFunction(() => (globalThis as unknown as Window).sent() > 0);
    await page.locator('#writer').getByRole('button', { name: 'Close Content', exact: true }).click();
    await page.evaluate(() => (globalThis as unknown as Window).release());
    await page.waitForTimeout(500);
    expect(await where()).toEqual({ leftTab: 'pages', workspace: null, post: 'en_spring' });
  });
});

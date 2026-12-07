/**
 * Find and Replace's Open for a picture's alt text in a post's text (#4140): the writer opens that picture, the one the
 * match counts, at its description. The real writer and store run in a real browser, over a stand-in for the preload
 * bridge.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AssetRecord, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://post-picture-alt.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostWriter } from ${src('renderer/src/panels/PostWriter')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  'window.mount = (state, entryId) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: { collectionId: 'posts', entryId }, postView: 'write'",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h('div', { id: 'writer' }, h(PostWriter, { hidden: false }))));",
  '};',
  // As openPost asks for it.
  'window.reveal = (entryId, picture, alt) => flushSync(() => useStore.setState({ postReveal: { entryId, picture, ...(alt ? { alt: true } : {}), seq: (useStore.getState().postReveal?.seq ?? 0) + 1 } }));'
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'on' ? () => {} : Promise.resolve(undefined))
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
        name: 'post-picture-alt',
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

const image = (id: string): AssetRecord => ({
  id,
  name: id,
  file: `static/assets/${id}-1a2b3c4d.jpg`,
  mime: 'image/jpeg',
  bytes: 10,
  hash: `hash-${id}`,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  width: 1200,
  height: 800
});

function site(): ProjectState {
  return run(
    createStarterState('blank', 'Harbour Studio', false),
    { type: 'asset.add', asset: image('a_quay') },
    { type: 'asset.add', asset: image('a_boats') },
    { type: 'collection.create', collectionId: 'posts', name: 'Posts' } as unknown as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_harbour',
      title: 'The harbour',
      draft: false,
      body: [
        { type: 'p', spans: [{ text: 'Morning on the quay.' }] },
        { type: 'image', assetId: 'a_quay', alt: 'The quay at low tide' },
        { type: 'p', spans: [{ text: 'Later, the boats came in.' }] },
        { type: 'image', assetId: 'a_boats', alt: 'Fishing boats at the harbour wall' }
      ]
    } as unknown as EditOperation
  );
}

describe.skipIf(!browserInstalled)('opening a picture’s alt text in the post writer (#4140)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const start = site();

  const mount = async () => {
    await page.evaluate(([state, id]) => (globalThis as unknown as { mount(s: unknown, id: string): void }).mount(state, id), [
      start,
      'en_harbour'
    ] as const);
    await page.locator('#writer figure.post-figure').nth(1).waitFor();
  };
  const reveal = (picture: number, alt: boolean) =>
    page.evaluate(([n, a]) => (globalThis as unknown as { reveal(e: string, n: number, a: boolean): void }).reveal('en_harbour', n, a), [
      picture,
      alt
    ] as const);
  /** The words in the field that has the focus. */
  const focused = () =>
    page.evaluate(
      () => (globalThis as unknown as { document: { activeElement: { value?: string } | null } }).document.activeElement?.value ?? null
    );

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

  it('opens the second picture at its description, focused', async () => {
    await mount();
    await reveal(2, true);
    await expect.poll(focused).toBe('Fishing boats at the harbour wall');
    expect(await page.locator('textarea.post-picture-alt').count()).toBe(1);
  });

  it('only shows the picture when no alt text was asked for', async () => {
    await mount();
    await reveal(1, false);
    await page.waitForTimeout(200);
    expect(await page.locator('textarea.post-picture-alt').count()).toBe(0);
  });
});

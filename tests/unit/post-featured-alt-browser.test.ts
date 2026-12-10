/**
 * A featured image's own alt text in the post writer (#3115): Replace everywhere lists an entry's words for its featured
 * image for the author to check, so the writer has a field to change them in. The real writer and store run in a real
 * browser, over a stand-in for the preload bridge that keeps the edits it is sent.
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
const SITE = 'http://post-featured-alt.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostWriter } from ${src('renderer/src/panels/PostWriter')};`,
  `import { PostInspectorHost } from ${src('renderer/src/lib/post-inspector')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  'window.mount = (state, entryId) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: { collectionId: 'projects', entryId }, postView: 'write'",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h('div', { id: 'writer' }, h(PostWriter, { hidden: false }), h(PostInspectorHost))));",
  '};'
].join('\n');

/** The preload bridge: every edit is taken, and kept. */
const BRIDGE = `
  window.applied = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'project.apply' ? (window.applied.push(args), Promise.resolve({ ok: true })) : path === 'on' ? () => {} : Promise.resolve(undefined))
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
        name: 'post-featured-alt',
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

const image = (id: string, altSuggestion: string): AssetRecord => ({
  id,
  name: id,
  file: `static/assets/${id}-1a2b3c4d.jpg`,
  mime: 'image/jpeg',
  bytes: 10,
  hash: `hash-${id}`,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  width: 1200,
  height: 800,
  altSuggestion
});

function site(): ProjectState {
  return run(
    createStarterState('blank', 'Harbour Studio', false),
    { type: 'asset.add', asset: image('a_hall', 'The town hall') },
    {
      type: 'collection.create',
      collectionId: 'projects',
      kind: 'structured',
      singularName: 'Project',
      route: '/projects/'
    } as unknown as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'projects',
      entryId: 'en_hall',
      title: 'Town hall',
      draft: false,
      featuredImage: 'a_hall',
      featuredImageAlt: 'The hall at dusk'
    } as unknown as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'projects',
      entryId: 'en_plain',
      title: 'Plain',
      draft: false,
      featuredImage: 'a_hall',
      featuredImageDecorative: true
    } as unknown as EditOperation
  );
}

describe.skipIf(!browserInstalled)('a featured image’s own alt text in the post writer (#3115)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const start = site();

  const field = () => page.locator('#writer [data-entry-field="featuredImageAlt"] :is(input, textarea)');
  /** The edits the writer last sent to be saved. */
  const saved = () => page.evaluate(() => (globalThis as unknown as { applied: unknown[][] }).applied.at(-1)?.[0] ?? null);
  const mount = async (entryId: string) => {
    await page.evaluate(([state, id]) => (globalThis as unknown as { mount(s: unknown, id: string): void }).mount(state, id), [
      start,
      entryId
    ] as const);
    await page.locator('#writer .post-image-field').waitFor();
  };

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

  it('shows the entry’s words, with the library’s suggestion as the placeholder, and saves new ones', async () => {
    await mount('en_hall');
    await expect.poll(() => field().inputValue()).toBe('The hall at dusk');
    expect(await field().getAttribute('placeholder')).toBe('The town hall');
    expect(await page.locator('#writer .post-image-hint').textContent()).toBe('Described in this project’s own words.');
    await field().fill('The hall at night');
    await field().press('Enter');
    await expect.poll(saved).toMatchObject({
      operations: [{ type: 'entry.update', collectionId: 'projects', entryId: 'en_hall', featuredImageAlt: 'The hall at night' }]
    });
    // Emptied, the entry goes back to the library's suggestion.
    await field().fill('');
    await field().press('Enter');
    await expect.poll(saved).toMatchObject({ operations: [{ type: 'entry.update', entryId: 'en_hall', featuredImageAlt: null }] });
  });

  it('has no alt text field for a decorative featured image', async () => {
    await mount('en_plain');
    expect(await page.locator('#writer .post-image-hint').textContent()).toBe('Screen readers skip it.');
    expect(await field().count()).toBe(0);
  });
});

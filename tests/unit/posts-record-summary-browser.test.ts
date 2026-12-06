/**
 * A record's facts under its title in the Content list (#2869), in the real Content panel, store and stylesheets in a
 * real browser over a stand-in for the preload bridge: the line shows the card's facts beside a draft's badge, cut
 * short on one line when long, and the row's description says them; an article keeps its date line.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { assetUsages } from '@pipeline/apply';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://posts-record-summary.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const css = [
  ...['tokens', 'reset', 'primitives', 'layout'].map((n) => `src/renderer/src/styles/${n}.css`),
  'src/renderer/src/panels/PostsPanel.css'
]
  .map((p) => readFileSync(resolve(p), 'utf8'))
  .join('\n');

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostsPanel } from ${src('renderer/src/panels/PostsPanel')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  'window.mount = (state, assetUsage, collection) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: null, postView: 'write', contentCollection: collection",
  '  }));',
  // The sidebar's width, so a long line has to be cut.
  "  flushSync(() => createRoot(document.getElementById('root')).render(h('div', { style: { width: '280px' } }, h(PostsPanel))));",
  '};'
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => (path === 'on' ? () => {} : Promise.resolve(undefined))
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
        name: 'posts-record-summary',
        enforce: 'pre',
        // Stylesheets are left out (the page loads them itself).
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

/** Tours in two languages that share a title, one a draft with a long pair name, and a record with no fact to show. */
function project(): ProjectState {
  return run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_news', title: 'News', publishedAt: '2026-05-01', draft: false },
    {
      type: 'collection.create',
      collectionId: 'tours',
      name: 'Tour cards',
      kind: 'structured',
      route: '/tours/',
      fields: {
        locale: {
          type: 'enum',
          label: 'Language',
          default: 'en',
          options: [
            { value: 'en', label: 'English' },
            { value: 'fr', label: 'French' }
          ]
        },
        pairKey: { type: 'string', label: 'Pair', default: '' },
        durationMinutes: { type: 'number', label: 'Duration', default: 0 }
      },
      cardFields: ['locale', 'pairKey', 'durationMinutes']
    } as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'tours',
      entryId: 'en_en',
      title: 'Old town walk',
      draft: false,
      values: { locale: 'en', pairKey: 'old-town', durationMinutes: 90 }
    } as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'tours',
      entryId: 'en_fr',
      title: 'Old town walk',
      values: { locale: 'fr', pairKey: 'the-old-town-walk-by-the-river-and-the-cathedral-and-back', durationMinutes: 120 }
    } as EditOperation,
    { type: 'entry.create', collectionId: 'tours', entryId: 'en_bare', title: 'Bare', draft: false } as EditOperation,
    { type: 'collection.update', collectionId: 'tours', cardFields: ['pairKey'] } as EditOperation
  );
}

describe.skipIf(!browserInstalled)('a record’s facts on its Content row (#2869)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  async function mount(state: ProjectState, collection: string) {
    await page.evaluate(
      ([state, usage, collection]) =>
        (globalThis as unknown as { mount(s: unknown, u: unknown, c: unknown): void }).mount(state, usage, collection),
      [state as unknown, assetUsages(state), collection] as const
    );
  }
  const row = (id: string) => page.locator(`[role="option"][data-post="${id}"]`);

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
            body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('shows the chosen facts under each record, says them in its description, and cuts a long line short', async () => {
    let s = project();
    s = run(s, { type: 'collection.update', collectionId: 'tours', cardFields: ['locale', 'pairKey', 'durationMinutes'] } as EditOperation);
    await mount(s, 'tours');
    await expect.poll(() => row('en_en').locator('.post-summary').textContent()).toBe('English · old-town · 90');
    expect(await row('en_en').getAttribute('aria-description')).toMatch(/^Language: English, Pair: old-town, Duration: 90\. /);
    // The draft keeps its badge, and its long line stays one line, cut, inside the row.
    const fr = row('en_fr');
    expect(await fr.locator('.post-status').textContent()).toBe('Draft');
    expect(await fr.getAttribute('aria-label')).toBe('Old town walk, draft');
    expect(await fr.getAttribute('aria-description')).toContain('Pair: the-old-town-walk-by-the-river-and-the-cathedral-and-back');
    const box = await fr.evaluate((row) => {
      type Box = { top: number; right: number; height: number };
      type El = { scrollWidth: number; clientWidth: number; getBoundingClientRect(): Box; querySelector(s: string): El };
      const el = row as unknown as El;
      const line = el.querySelector('.post-summary');
      const r = el.getBoundingClientRect();
      const l = line.getBoundingClientRect();
      const style = (
        globalThis as unknown as { getComputedStyle(e: unknown): { textOverflow: string; whiteSpace: string } }
      ).getComputedStyle(line);
      return {
        metaHeight: el.querySelector('.post-meta').getBoundingClientRect().height,
        cut: line.scrollWidth > line.clientWidth,
        ellipsis: style.textOverflow === 'ellipsis' && style.whiteSpace === 'nowrap',
        sameLine: Math.abs(el.querySelector('.post-status').getBoundingClientRect().top - l.top) < 4,
        inside: l.right <= r.right && el.scrollWidth <= el.clientWidth
      };
    });
    expect(box).toEqual({ metaHeight: 16, cut: true, ellipsis: true, sameLine: true, inside: true });
  });

  it('shows only the facts chosen for the cards, and none for a record lacking them', async () => {
    await mount(project(), 'tours');
    await expect.poll(() => row('en_en').locator('.post-summary').textContent()).toBe('old-town');
    // A published record with none of the facts to show has no line at all.
    expect(await row('en_bare').locator('.post-meta').count()).toBe(0);
    expect(await row('en_bare').getAttribute('aria-description')).not.toContain('Pair');
  });

  it('keeps an article’s date line, with no facts', async () => {
    await mount(project(), 'posts');
    await expect.poll(() => row('en_news').locator('.post-meta time').count()).toBe(1);
    expect(await row('en_news').locator('.post-meta time').getAttribute('datetime')).toBe('2026-05-01');
    expect(await row('en_news').locator('.post-meta time').textContent()).toMatch(/May/);
    expect(await row('en_news').locator('.post-summary').count()).toBe(0);
  });
});

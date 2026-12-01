/**
 * Content sidebar header layout (#2903), in the real PostsPanel, store and stylesheets in a real browser: a single
 * collection with a multi-word singular entry name (such as "Committee" / "committee member") keeps its title readable
 * at the default sidebar width (~260 px) and across narrow and wide widths, while the add button stays accessible with
 * its full aria-label and tooltip and the header controls never overflow or overlap.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { assetUsages } from '@engine/apply';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://posts-header-width.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const css = [
  '@layer tokens, reset, base, primitives, layout, components;',
  ...['tokens', 'reset', 'primitives', 'layout'].map((n) => readFileSync(resolve(`src/renderer/src/styles/${n}.css`), 'utf8')),
  readFileSync(resolve('src/renderer/src/panels/PostsPanel.css'), 'utf8')
].join('\n');

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostsPanel } from ${src('renderer/src/panels/PostsPanel')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  'let root;',
  'window.mount = (state, assetUsage, collection, width) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: null, postView: 'write', contentCollection: collection",
  '  }));',
  "  if (!root) root = createRoot(document.getElementById('root'));",
  '  flushSync(() => root.render(',
  "    h('aside', { id: 'editor-sidebar', className: width < 250 ? 'side-panel narrow' : 'side-panel', style: { width: `${width}px`, height: '600px' } },",
  "      h('div', { className: 'side-panel-view' }, h(PostsPanel))",
  '    )',
  '  ));',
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
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'posts-header-width',
        enforce: 'pre',
        resolveId: (id, importer) => (id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null),
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The panel did not bundle');
  return chunk.code;
}

function emptyProject(): ProjectState {
  return createStarterState('business', 'Riverside Studio', false);
}

function singleCollection(name = 'Committee', singularName = 'committee member'): ProjectState {
  return run(
    emptyProject(),
    {
      type: 'collection.create',
      collectionId: 'committee',
      name,
      singularName,
      kind: 'structured',
      route: '/committee/'
    } as EditOperation,
    { type: 'entry.create', collectionId: 'committee', entryId: 'en_chair', title: 'Ada Lovelace', draft: false } as EditOperation
  );
}

function multiCollection(name = 'Committee', singularName = 'committee member'): ProjectState {
  return run(singleCollection(name, singularName), { type: 'collection.create', collectionId: 'posts' } as EditOperation);
}

function syncedCollection(name = 'Committee'): ProjectState {
  const state = singleCollection(name, 'committee member');
  state.collections.committee.settings.sourceId = 'src_external';
  return state;
}

interface HeadMetrics {
  headWidth: number;
  headOverflow: boolean;
  titleWidth: number;
  titleScrollWidth: number;
  titleCut: boolean;
  addWidth: number;
  addHeight: number;
  addLabelVisible: boolean;
  addLabelCut: boolean;
  addLabelInside: boolean;
  addLabelEllipsis: boolean;
  addAriaLabel: string | null;
  addTitle: string | null;
  optionsWidth: number;
  aligned: boolean;
  noOverlap: boolean;
  allInside: boolean;
}

describe.skipIf(!browserInstalled)('Content sidebar header keeps collection title readable (#2903)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  async function mount(state: ProjectState, collection: string | null, width: number) {
    await page.evaluate(
      ([state, usage, collection, width]) =>
        (globalThis as unknown as { mount(s: unknown, u: unknown, c: string | null, w: number): void }).mount(state, usage, collection, width),
      [state as unknown, assetUsages(state), collection, width] as const
    );
  }

  async function measureHeader(): Promise<HeadMetrics> {
    return page.locator('.posts-panel .panel-head').evaluate((head) => {
      type Rect = { left: number; right: number; top: number; bottom: number; width: number; height: number };
      type El = {
        scrollWidth: number;
        clientWidth: number;
        getBoundingClientRect(): Rect;
        getAttribute(name: string): string | null;
        querySelector(sel: string): El | null;
      };
      const el = head as unknown as El;
      const cs = (node: El) =>
        (globalThis as unknown as { getComputedStyle(e: unknown): { display: string; fontSize: string; textOverflow: string; overflowX: string } }).getComputedStyle(node);
      const hr = el.getBoundingClientRect();
      const titleWrap = el.querySelector('.posts-head-title')!;
      const titleText = el.querySelector('.posts-head-title h3, .posts-head-title .posts-switch .ellipsis')!;
      const add = el.querySelector('.posts-head-add')!;
      const label = el.querySelector('.posts-head-label');
      const opts = el.querySelector('.posts-head-options')!;
      const tr = titleWrap.getBoundingClientRect();
      const ar = add.getBoundingClientRect();
      const lr = label ? label.getBoundingClientRect() : null;
      const or = opts.getBoundingClientRect();
      const labelStyle = label ? cs(label) : null;
      const addStyle = cs(add);
      const addLabelVisible = !!label && labelStyle!.display !== 'none' && parseFloat(addStyle.fontSize) > 0 && lr!.width > 0;
      const mid = (r: Rect) => r.top + r.height / 2;
      return {
        headWidth: hr.width,
        headOverflow: el.scrollWidth > el.clientWidth + 1,
        titleWidth: titleText.clientWidth,
        titleScrollWidth: titleText.scrollWidth,
        titleCut: titleText.scrollWidth > titleText.clientWidth + 1,
        addWidth: ar.width,
        addHeight: ar.height,
        addLabelVisible,
        addLabelCut: !!label && addLabelVisible && label.scrollWidth > label.clientWidth + 1,
        addLabelInside: !addLabelVisible || (lr!.left >= ar.left - 0.5 && lr!.right <= ar.right + 0.5),
        addLabelEllipsis: !!labelStyle && labelStyle.textOverflow === 'ellipsis' && labelStyle.overflowX === 'hidden',
        addAriaLabel: add.getAttribute('aria-label'),
        addTitle: add.getAttribute('title'),
        optionsWidth: or.width,
        aligned: Math.abs(mid(tr) - mid(ar)) < 4 && Math.abs(mid(ar) - mid(or)) < 4,
        noOverlap: tr.right <= ar.left + 0.5 && ar.right <= or.left + 0.5,
        allInside: tr.left >= hr.left - 0.5 && or.right <= hr.right + 0.5
      };
    });
  }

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
            body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('keeps single-collection title readable at default 260px sidebar width and opens the add form from the compact button', async () => {
    await mount(singleCollection('Committee', 'committee member'), 'committee', 260);
    const m = await measureHeader();
    expect(m.headOverflow).toBe(false);
    expect(m.aligned).toBe(true);
    expect(m.noOverlap).toBe(true);
    expect(m.allInside).toBe(true);
    expect(m.titleCut).toBe(false);
    expect(m.addLabelVisible).toBe(false);
    expect(m.addWidth).toBe(26);
    expect(m.addAriaLabel).toBe('New committee member');
    expect(m.addTitle).toBe('New committee member');
    await page.getByRole('button', { name: 'New committee member' }).click();
    await expect.poll(() => page.getByLabel('New committee member title').isVisible()).toBe(true);
  });

  it('keeps single-collection and multi-collection headers aligned without overflow across sidebar widths', async () => {
    for (const [label, state] of [
      ['single', singleCollection('Committee', 'committee member')],
      ['multi', multiCollection('Committee', 'committee member')]
    ] as const) {
      for (const width of [200, 232, 248, 260, 280, 282, 320, 420]) {
        await mount(state, 'committee', width);
        const m = await measureHeader();
        expect(m.headOverflow, `${label} overflow at ${width}px`).toBe(false);
        expect(m.aligned, `${label} aligned at ${width}px`).toBe(true);
        expect(m.noOverlap, `${label} noOverlap at ${width}px`).toBe(true);
        expect(m.allInside, `${label} allInside at ${width}px`).toBe(true);
        expect(m.titleCut, `${label} title readable at ${width}px`).toBe(false);
        expect(m.addLabelInside, `${label} label inside button at ${width}px`).toBe(true);
        expect(m.addAriaLabel).toBe('New committee member');
        expect(m.addTitle).toBe('New committee member');
        if (width <= 280) {
          expect(m.addLabelVisible, `${label} compact icon at ${width}px`).toBe(false);
          expect(m.addWidth, `${label} icon width at ${width}px`).toBe(26);
        } else {
          expect(m.addLabelVisible, `${label} label visible at ${width}px`).toBe(true);
        }
      }
    }
  });

  it('shows short labels in full at 320px and ellipsizes an 80-character singular noun above 280px without pushing Options out', async () => {
    await mount(multiCollection('Committee', 'committee member'), 'posts', 320);
    const postsAt320 = await measureHeader();
    expect(postsAt320.headOverflow).toBe(false);
    expect(postsAt320.titleCut).toBe(false);
    expect(postsAt320.addLabelVisible).toBe(true);
    expect(postsAt320.addLabelCut).toBe(false);
    expect(postsAt320.addAriaLabel).toBe('New post');

    const longNoun = 'W'.repeat(80);
    for (const state of [singleCollection('Committee', longNoun), multiCollection('Committee', longNoun)]) {
      for (const width of [282, 420]) {
        await mount(state, 'committee', width);
        const m = await measureHeader();
        expect(m.headOverflow, `overflow at ${width}px`).toBe(false);
        expect(m.aligned, `aligned at ${width}px`).toBe(true);
        expect(m.noOverlap, `noOverlap at ${width}px`).toBe(true);
        expect(m.allInside, `allInside at ${width}px`).toBe(true);
        expect(m.titleCut, `title readable at ${width}px`).toBe(false);
        expect(m.addLabelVisible, `label visible at ${width}px`).toBe(true);
        expect(m.addLabelCut, `long label truncated at ${width}px`).toBe(true);
        expect(m.addLabelEllipsis, `long label ellipsizes at ${width}px`).toBe(true);
        expect(m.addLabelInside, `label stays inside button at ${width}px`).toBe(true);
        expect(m.addAriaLabel).toBe(`New ${longNoun}`);
      }
    }
  });

  it('keeps empty-state Import label visible at 260px and fits synced Read-only headers at 200px', async () => {
    await mount(emptyProject(), null, 260);
    const importAt260 = await page.locator('.posts-panel .panel-head').evaluate((head) => {
      const el = head as unknown as {
        scrollWidth: number;
        clientWidth: number;
        querySelector(s: string): { getBoundingClientRect(): { width: number } } | null;
      };
      const label = el.querySelector('.posts-head-menu .posts-head-label');
      const display = label ? (globalThis as unknown as { getComputedStyle(e: unknown): { display: string } }).getComputedStyle(label).display : 'none';
      return { overflow: el.scrollWidth > el.clientWidth + 1, labelVisible: !!label && display !== 'none' && label.getBoundingClientRect().width > 0 };
    });
    expect(importAt260).toEqual({ overflow: false, labelVisible: true });

    await mount(emptyProject(), null, 232);
    const importAt232 = await page.locator('.posts-panel .panel-head .posts-head-menu .posts-head-label').evaluate((label) => {
      return (globalThis as unknown as { getComputedStyle(e: unknown): { display: string } }).getComputedStyle(label).display;
    });
    expect(importAt232).toBe('none');

    for (const width of [200, 260]) {
      await mount(syncedCollection('Committee'), 'committee', width);
      const syncedHead = await page.locator('.posts-panel .panel-head').evaluate((head) => {
        type Rect = { left: number; right: number };
        type El = { scrollWidth: number; clientWidth: number; getBoundingClientRect(): Rect; querySelector(s: string): El | null };
        const el = head as unknown as El;
        const hr = el.getBoundingClientRect();
        const title = el.querySelector('.posts-head-title')!.getBoundingClientRect();
        const badge = el.querySelector('.posts-readonly')!.getBoundingClientRect();
        const opts = el.querySelector('.posts-head-options')!.getBoundingClientRect();
        return {
          overflow: el.scrollWidth > el.clientWidth + 1,
          noOverlap: title.right <= badge.left + 0.5 && badge.right <= opts.left + 0.5,
          allInside: title.left >= hr.left - 0.5 && opts.right <= hr.right + 0.5
        };
      });
      expect(syncedHead, `synced header at ${width}px`).toEqual({ overflow: false, noOverlap: true, allInside: true });
    }
  });
});

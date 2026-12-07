/**
 * Content sidebar header layout (#2903), in the real PostsPanel, store and stylesheets in a real browser: a single
 * collection with a multi-word singular entry name (such as "Committee" / "committee member") keeps its title readable
 * at the default sidebar width (~260 px) and across narrow and wide widths, while the add button stays accessible with
 * its full aria-label and tooltip and the header controls never overflow or overlap.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { assetUsages } from '@pipeline/apply';
import { run } from './fixtures/seo-site';
// Bundled into the browser fixture below; imported statically too so `vitest --changed` selects this test.
import '../../src/renderer/src/panels/PostsPanel.css?raw';
import '../../src/renderer/src/panels/PostsPanel.tsx?raw';
import '../../src/renderer/src/styles/index.css?raw';
import '../../src/renderer/src/styles/tokens.css?raw';
import '../../src/renderer/src/styles/reset.css?raw';
import '../../src/renderer/src/styles/layout.css?raw';
import '../../src/renderer/src/styles/primitives.css?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://posts-header-width.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  `import ${src('renderer/src/styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostsPanel } from ${src('renderer/src/panels/PostsPanel')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  'let root;',
  'let currentWidth = 260;',
  'function renderSidebar(width) {',
  '  currentWidth = width;',
  "  if (!root) root = createRoot(document.getElementById('root'));",
  '  flushSync(() => root.render(',
  "    h('aside', { id: 'editor-sidebar', className: width < 250 ? 'side-panel narrow' : 'side-panel', style: { width: `${width}px`, height: '600px' } },",
  "      h('div', { className: 'side-panel-view' }, h(PostsPanel))",
  '    )',
  '  ));',
  '}',
  'window.mount = (state, assetUsage, collection, width) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: null, postView: 'write', contentCollection: collection",
  '  }));',
  '  renderSidebar(width);',
  '};',
  'window.resizeSidebar = (width) => renderSidebar(width);',
  'window.setCollection = (collection) => {',
  '  flushSync(() => useStore.setState({ contentCollection: collection }));',
  '  renderSidebar(currentWidth);',
  '};'
].join('\n');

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
        name: 'posts-header-width',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('The panel did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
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
  containerWidth: number;
  headWidth: number;
  headOverflow: boolean;
  titleWrapWidth: number;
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
  let styles: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  async function mount(state: ProjectState, collection: string | null, width: number) {
    await page.evaluate(
      ([state, usage, collection, width]) =>
        (globalThis as unknown as { mount(s: unknown, u: unknown, c: string | null, w: number): void }).mount(
          state,
          usage,
          collection,
          width
        ),
      [state as unknown, assetUsages(state), collection, width] as const
    );
  }

  async function resizeSidebar(width: number) {
    await page.evaluate((w) => (globalThis as unknown as { resizeSidebar(w: number): void }).resizeSidebar(w), width);
  }

  async function setCollection(collection: string) {
    await page.evaluate((c) => (globalThis as unknown as { setCollection(c: string): void }).setCollection(c), collection);
  }

  /** What the app tooltip says after the pointer rests on the Add button (null when it stays shut). */
  async function addTip(): Promise<string | null> {
    await page.mouse.move(2, 2);
    await page.locator('.posts-head-add').hover();
    const tip = page.locator('.tip');
    const text = await tip.waitFor({ state: 'visible', timeout: 1500 }).then(
      () => tip.innerText(),
      () => null
    );
    await page.mouse.move(2, 2);
    return text;
  }

  async function measureHeader(): Promise<HeadMetrics> {
    return page.locator('.posts-panel').evaluate((panel) => {
      type Rect = { left: number; right: number; top: number; bottom: number; width: number; height: number };
      type El = {
        scrollWidth: number;
        clientWidth: number;
        getBoundingClientRect(): Rect;
        getAttribute(name: string): string | null;
        querySelector(sel: string): El | null;
      };
      const p = panel as unknown as El;
      const el = p.querySelector('.panel-head')!;
      const cs = (node: El) =>
        (
          globalThis as unknown as {
            getComputedStyle(e: unknown): { display: string; fontSize: string; textOverflow: string; overflowX: string };
          }
        ).getComputedStyle(node);
      const hr = el.getBoundingClientRect();
      // Two lines: ‹ Content in the ruled band, then the collection's title with New and its options.
      const titleWrap = el.querySelector('.posts-head-main h3')!;
      const titleText = titleWrap;
      const back = el.querySelector('.posts-back')!;
      const add = el.querySelector('.posts-head-add')!;
      const label = el.querySelector('.posts-head-label');
      const opts = el.querySelector('.posts-head-options')!;
      const tr = titleWrap.getBoundingClientRect();
      const ar = add.getBoundingClientRect();
      const lr = label ? label.getBoundingClientRect() : null;
      const or = opts.getBoundingClientRect();
      const br = back.getBoundingClientRect();
      const labelStyle = label ? cs(label) : null;
      const addStyle = cs(add);
      const addLabelVisible = !!label && labelStyle!.display !== 'none' && parseFloat(addStyle.fontSize) > 0 && lr!.width > 0;
      const mid = (r: Rect) => r.top + r.height / 2;
      return {
        containerWidth: p.clientWidth,
        headWidth: hr.width,
        headOverflow: el.scrollWidth > el.clientWidth + 1,
        titleWrapWidth: tr.width,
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
        aligned: Math.abs(mid(tr) - mid(ar)) < 4 && Math.abs(mid(ar) - mid(or)) < 4 && br.bottom <= tr.top + 0.5,
        noOverlap: tr.right <= ar.left + 0.5 && ar.right <= or.left + 0.5,
        allInside: tr.left >= hr.left - 0.5 && br.left >= hr.left - 0.5 && ar.right <= hr.right + 0.5 && or.right <= hr.right + 0.5
      };
    });
  }

  beforeAll(async () => {
    const [built, launched] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
    script = built.script;
    styles = built.styles;
    browser = launched;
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
            body: `<!doctype html><meta charset="utf-8"><style>${styles}</style><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('keeps single-collection title readable at default 260px sidebar width and opens the add form from the compact button', async () => {
    // At 260px the title has its own line, so New committee member keeps its words.
    await mount(singleCollection('Committee', 'committee member'), 'committee', 260);
    const wide = await measureHeader();
    expect(wide.headOverflow).toBe(false);
    expect(wide.aligned).toBe(true);
    expect(wide.noOverlap).toBe(true);
    expect(wide.allInside).toBe(true);
    expect(wide.titleCut, `Committee cut (${wide.titleScrollWidth}px > ${wide.titleWidth}px)`).toBe(false);
    expect(wide.addLabelVisible).toBe(true);
    expect(wide.addLabelInside).toBe(true);
    // 233px sidebar has a 232px container (1px border-right), the inclusive compact cutoff: New is its icon.
    await mount(singleCollection('Committee', 'committee member'), 'committee', 233);
    const m = await measureHeader();
    expect(m.headOverflow).toBe(false);
    expect(m.aligned).toBe(true);
    expect(m.noOverlap).toBe(true);
    expect(m.allInside).toBe(true);
    expect(m.titleCut, `Committee cut (${m.titleScrollWidth}px > ${m.titleWidth}px)`).toBe(false);
    expect(m.addLabelVisible).toBe(false);
    expect(m.addWidth).toBe(26);
    expect(m.addAriaLabel).toBe('New committee member');
    // No native title: the app tooltip names the icon.
    expect(m.addTitle).toBeNull();
    expect(await addTip()).toBe('New committee member');
    await page.getByRole('button', { name: 'New committee member' }).click();
    await expect.poll(() => page.getByLabel('New committee member title').isVisible()).toBe(true);
  });

  it('keeps single-collection and multi-collection headers aligned across sidebar widths and exact 232px container cutoff', async () => {
    for (const [label, state] of [
      ['single', singleCollection('Committee', 'committee member')],
      ['multi', multiCollection('Committee', 'committee member')]
    ] as const) {
      // 233px sidebar has a 232px container (1px border-right), the inclusive compact cutoff; 234px has a 233px container.
      for (const width of [200, 232, 233, 234, 248, 260, 281, 320, 420]) {
        await mount(state, 'committee', width);
        const m = await measureHeader();
        expect(m.headOverflow, `${label} overflow at ${width}px`).toBe(false);
        expect(m.aligned, `${label} aligned at ${width}px`).toBe(true);
        expect(m.noOverlap, `${label} noOverlap at ${width}px`).toBe(true);
        expect(m.allInside, `${label} allInside at ${width}px`).toBe(true);
        expect(m.titleCut, `${label} title cut at ${width}px (${m.titleScrollWidth}px > ${m.titleWidth}px)`).toBe(false);
        expect(m.addLabelInside, `${label} label inside button at ${width}px`).toBe(true);
        expect(m.addAriaLabel).toBe('New committee member');
        expect(m.addTitle).toBeNull();
        if (m.containerWidth <= 232) {
          expect(m.addLabelVisible, `${label} compact icon at ${width}px (container ${m.containerWidth}px)`).toBe(false);
          expect(m.addWidth, `${label} icon width at ${width}px`).toBe(26);
        } else {
          expect(m.addLabelVisible, `${label} label visible at ${width}px (container ${m.containerWidth}px)`).toBe(true);
          if (m.addLabelCut) expect(m.addLabelEllipsis, `${label} label ellipsizes at ${width}px`).toBe(true);
          if (width === 420) expect(m.addLabelCut, `${label} New committee member unclipped at 420px`).toBe(false);
        }
      }
    }
  });

  it('shows short labels in full at 320px, ellipsizes 80-char nouns above 280px, and grows longer titles up to 420px', async () => {
    // With a post in it: an empty collection offers its first post in its body, not its head.
    await mount(
      run(multiCollection('Committee', 'committee member'), {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_post',
        title: 'Hello',
        draft: false
      } as EditOperation),
      'posts',
      320
    );
    const postsAt320 = await measureHeader();
    expect(postsAt320.headOverflow).toBe(false);
    expect(postsAt320.titleCut).toBe(false);
    expect(postsAt320.addLabelVisible).toBe(true);
    expect(postsAt320.addLabelCut).toBe(false);
    expect(postsAt320.addAriaLabel).toBe('New post');

    const longNoun = 'W'.repeat(80);
    for (const [kind, state] of [
      ['single', singleCollection('Committee', longNoun)],
      ['multi', multiCollection('Committee', longNoun)]
    ] as const) {
      for (const width of [282, 420]) {
        await mount(state, 'committee', width);
        const m = await measureHeader();
        expect(m.headOverflow, `${kind} overflow at ${width}px`).toBe(false);
        expect(m.aligned, `${kind} aligned at ${width}px`).toBe(true);
        expect(m.noOverlap, `${kind} noOverlap at ${width}px`).toBe(true);
        expect(m.allInside, `${kind} allInside at ${width}px`).toBe(true);
        expect(m.titleCut, `${kind} title cut at ${width}px (${m.titleScrollWidth}px > ${m.titleWidth}px)`).toBe(false);
        expect(m.addLabelVisible, `${kind} label visible at ${width}px`).toBe(true);
        expect(m.addLabelCut, `${kind} long label truncated at ${width}px`).toBe(true);
        expect(m.addLabelEllipsis, `${kind} long label ellipsizes at ${width}px`).toBe(true);
        expect(m.addLabelInside, `${kind} label stays inside button at ${width}px`).toBe(true);
        expect(m.addAriaLabel).toBe(`New ${longNoun}`);
        expect(m.addTitle).toBeNull();
        // The label is cut short, so the tooltip gives all of it.
        expect(await addTip(), `${kind} full label at ${width}px`).toBe(`New ${longNoun}`);
      }
    }

    // A longer collection title grows with the sidebar instead of staying pinned when the Add label is wide.
    for (const [kind, state] of [
      ['single', singleCollection('Editorial Committee', longNoun)],
      ['multi', multiCollection('Editorial Committee', longNoun)]
    ] as const) {
      await mount(state, 'committee', 282);
      const at282 = await measureHeader();
      await resizeSidebar(420);
      const at420 = await measureHeader();
      // Cut short at 282px beside the long label, and whole at 420px: the title gives way last.
      expect(at420.titleWrapWidth, `${kind} title grows at 420px`).toBeGreaterThan(at282.titleWrapWidth);
      expect(at282.titleCut, `Editorial Committee clipped at 282px (${at282.titleScrollWidth}px vs ${at282.titleWidth}px)`).toBe(true);
      expect(at420.titleCut, `Editorial Committee cut at 420px (${at420.titleScrollWidth}px > ${at420.titleWidth}px)`).toBe(false);
      expect(at420.headOverflow, `${kind} overflow at 420px`).toBe(false);
      expect(at420.allInside, `${kind} allInside at 420px`).toBe(true);
    }
  });

  it('opens the form from a wide ellipsized Add button and keeps Continue draft accessible at compact and expanded widths', async () => {
    const longNoun = 'W'.repeat(80);
    await mount(multiCollection('Committee', longNoun), 'committee', 282);
    await page.getByRole('button', { name: `New ${longNoun}` }).click();
    const input = page.getByLabel(`New ${longNoun} title`);
    await expect.poll(() => input.isVisible()).toBe(true);
    await input.fill('Grace Hopper');

    await setCollection('posts');
    const resumeName = `Continue draft: new ${longNoun} in Committee`;
    for (const width of [260, 320]) {
      await resizeSidebar(width);
      const m = await measureHeader();
      expect(m.headOverflow, `Continue draft overflow at ${width}px`).toBe(false);
      expect(m.aligned, `Continue draft aligned at ${width}px`).toBe(true);
      expect(m.noOverlap, `Continue draft noOverlap at ${width}px`).toBe(true);
      expect(m.allInside, `Continue draft allInside at ${width}px`).toBe(true);
      expect(m.titleCut, `Posts title cut at ${width}px`).toBe(false);
      expect(m.addAriaLabel).toBe(resumeName);
      expect(m.addTitle).toBeNull();
      expect(m.addLabelVisible).toBe(m.containerWidth > 232);
      // Where the draft is rides as the button's description (its tooltip stays shut while the form it opens is open).
      expect(await page.locator('.posts-head-add').getAttribute('aria-description')).toBe(`New ${longNoun} in Committee`);
    }

    const resumeButton = page.getByRole('button', { name: resumeName });
    await resumeButton.focus();
    await resumeButton.click();
    await expect.poll(() => page.evaluate<string>(`document.activeElement?.value ?? ''`)).toBe('Grace Hopper');
  });

  it('keeps empty-state Import label visible at 260px, collapses it at the 232px container cutoff, and fits synced Read-only headers at 200px', async () => {
    await mount(emptyProject(), null, 260);
    const importAt260 = await page.locator('.posts-panel .panel-head').evaluate((head) => {
      const el = head as unknown as {
        scrollWidth: number;
        clientWidth: number;
        querySelector(s: string): { getBoundingClientRect(): { width: number } } | null;
      };
      const label = el.querySelector('.posts-head-menu .posts-head-label');
      const display = label
        ? (globalThis as unknown as { getComputedStyle(e: unknown): { display: string } }).getComputedStyle(label).display
        : 'none';
      return {
        overflow: el.scrollWidth > el.clientWidth + 1,
        labelVisible: !!label && display !== 'none' && label.getBoundingClientRect().width > 0
      };
    });
    expect(importAt260).toEqual({ overflow: false, labelVisible: true });

    // 233px sidebar has a 232px container (1px border-right), the inclusive cutoff for the narrow Import rule.
    await mount(emptyProject(), null, 233);
    const importAt233 = await page.locator('.posts-panel').evaluate((panel) => {
      const p = panel as unknown as { clientWidth: number; querySelector(s: string): unknown };
      const label = p.querySelector('.panel-head .posts-head-menu .posts-head-label');
      const display = (globalThis as unknown as { getComputedStyle(e: unknown): { display: string } }).getComputedStyle(label).display;
      return { containerWidth: p.clientWidth, display };
    });
    expect(importAt233).toEqual({ containerWidth: 232, display: 'none' });

    for (const width of [200, 260]) {
      await mount(syncedCollection('Committee'), 'committee', width);
      const syncedHead = await page.locator('.posts-panel .panel-head').evaluate((head) => {
        type Rect = { left: number; right: number };
        type El = { scrollWidth: number; clientWidth: number; getBoundingClientRect(): Rect; querySelector(s: string): El | null };
        const el = head as unknown as El;
        const hr = el.getBoundingClientRect();
        const title = el.querySelector('.posts-head-main h3')!.getBoundingClientRect();
        const badge = el.querySelector('.posts-readonly')!.getBoundingClientRect();
        const back = el.querySelector('.posts-back')!.getBoundingClientRect();
        const opts = el.querySelector('.posts-head-options')!.getBoundingClientRect();
        return {
          overflow: el.scrollWidth > el.clientWidth + 1,
          noOverlap: title.right <= badge.left + 0.5 && back.right <= opts.left + 0.5,
          allInside: title.left >= hr.left - 0.5 && badge.right <= hr.right + 0.5 && opts.right <= hr.right + 0.5
        };
      });
      expect(syncedHead, `synced header at ${width}px`).toEqual({ overflow: false, noOverlap: true, allInside: true });
    }
  });
});

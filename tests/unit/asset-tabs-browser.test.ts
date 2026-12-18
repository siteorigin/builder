/**
 * The Assets panel's five kind tabs (Images, Videos, Audio, Documents, Fonts) all stay inside the sidebar, with their
 * count badges, at the default 260px width and at the narrowest (#2252). The real panel runs in a real browser.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import type { AssetRecord, ProjectState } from '@shared/types';
import { controlHeights } from './control-heights';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://asset-tabs.test';
const DEV = 'http://preview.asset-tabs.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const IMAGES = 4;
/** The editor's styles and the panel's, which size the tiles: a picture loads only once its box has a size. */
const CSS = [
  'styles/tokens.css',
  'styles/reset.css',
  'styles/primitives.css',
  'styles/layout.css',
  'panels/AssetsPanel.css',
  'panels/media-hosts/MediaHosts.css'
]
  .map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
  .join('\n');
/** The library's theme, as the editor receives it before it first renders. */
const THEME = JSON.stringify(findTheme(createStarterState('blank', 'Tiles', false).site.themeId)).replace(/</g, '\\u003c');
/** A 1 × 1 PNG, for every picture the tiles load. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

const ENTRY = [
  // Before React DOM, so the editor's counter sees every commit (lib/perf).
  `import ${src('renderer/src/lib/perf')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { AssetsPanel } from ${src('renderer/src/panels/AssetsPanel')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { showAsset } from ${src('renderer/src/lib/place')};`,
  // The Fonts tab says which site styles use a family, which it reads from the theme.
  "import { registerPacks } from '@catalogue/index';",
  'registerPacks([window.__theme]);',
  'let revision = 1;',
  'let root;',
  "const snapshot = (state) => ({ workspaceKey: 'w', dir: '/project', state, revision, history: { canUndo: false, canRedo: false, entries: [] }, diagnostics: [], recoveryNotes: [], aiBusy: false, assetUsage: {}, missingAssets: [], conflicts: [], localState: {}, recentExports: [], runtime: { state: 'ready', url: " +
    JSON.stringify(DEV) +
    ' } });',
  'window.mount = (state, narrow) => {',
  "  flushSync(() => useStore.setState({ screen: 'editor', snapshot: snapshot(state), pageId: state.site.homePageId, leftTab: 'assets', runtime: { state: 'ready', url: " +
    JSON.stringify(DEV) +
    ' } }));',
  "  root = createRoot(document.getElementById('root'));",
  '  flushSync(() => root.render(h(AssetsPanel, { narrow })));',
  '};',
  'window.so = {',
  "  renders: () => { window.__siteoriginPerf.mark('probe'); return window.perfRecords.at(-1).c['react.renders'] ?? 0; },",
  // A new snapshot, as one arrives over IPC: every object in it new.
  '  receive: (state, missing) => { revision++; flushSync(() => useStore.setState({ snapshot: { ...snapshot(state), missingAssets: missing ?? [] } })); },',
  // "Open in Assets", from Project health or an export, on a panel already built.
  "  show: (id) => flushSync(() => showAsset('w', id)),",
  // What the panel has said, newest last.
  '  toasts: () => useStore.getState().toasts.map((t) => [t.kind, t.text]),',
  // The dialog over the editor, if any.
  '  modal: () => useStore.getState().modal?.kind ?? null,',
  '};'
].join('\n');

const BRIDGE = `
  window.perfRecords = [];
  // What the test has the main process answer, and what it was asked.
  window.answers = {};
  window.calls = {};
  window.builderPerf = { send: (record) => window.perfRecords.push(record) };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on') return () => {};
      // A pasted picture with no file of its own has no path (webUtils answers at once).
      if (path === 'pathForFile') return '';
      (window.calls[path] ??= []).push(args);
      return Promise.resolve(window.answers[path]?.(...args));
    }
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
        name: 'asset-tiles',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The assets panel did not bundle');
  return chunk.code;
}

/** A blank site with four pictures. */
function library(): ProjectState {
  const state = createStarterState('blank', 'Tabs', false);
  for (let i = 1; i <= IMAGES; i++) {
    const id = `img-${i}`;
    const a: AssetRecord = {
      id,
      name: `Picture ${i}`,
      file: `static/assets/${id}.png`,
      mime: 'image/png',
      bytes: 2000,
      width: 96,
      height: 72,
      hash: id,
      kind: 'image',
      createdAt: `2026-01-01T00:00:0${i}.000Z`
    };
    state.assets.assets[id] = a;
  }
  return state;
}

/** Wider system type, set on the head's buttons themselves: a button does not inherit letter spacing. */
const WIDER_TYPE = '.panel-head.asset-head :is(.mh-switch, .asset-add) { letter-spacing: 1px; }';
type Box = { x: number; y: number; width: number; height: number };
const apart = (a: Box, b: Box) => a.x + a.width <= b.x + 0.5 || a.y + a.height <= b.y + 0.5;

describe.skipIf(!browserInstalled)('the five asset kind tabs fit the sidebar (#2252)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  /** Import from URL, from the Images head's Add from the web menu. */
  const importFromUrl = async (page: Page) => {
    await page.locator('.panel-head').getByRole('button', { name: 'Add from the web' }).click();
    await page.getByRole('menuitem', { name: 'Import from URL…' }).click();
  };
  async function open(width: number, narrow: boolean, storage?: unknown): Promise<{ page: Page; close(): Promise<void> }> {
    const context: BrowserContext = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    context.setDefaultTimeout(5_000);
    const page = await context.newPage();
    await page.route(`${DEV}/**`, (route) => route.fulfill({ contentType: 'image/png', body: PNG }));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>@layer tokens, reset, base, primitives, layout, components;\n${CSS}</style><body><aside class="side-panel${width < 250 ? ' narrow' : ''}" style="width: ${width}px; height: 700px; display: flex; flex-direction: column"><div id="root" style="display: contents"></div></aside><script>${BRIDGE}window.__theme = ${THEME};</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
    // What the project's files take, as the main process reports it: nothing to report unless a test says.
    if (storage)
      await page.evaluate((info) => {
        (globalThis as unknown as { answers: Record<string, () => unknown> }).answers['project.storage'] = () => info;
      }, storage);
    await page.evaluate(([s, n]) => (globalThis as unknown as { mount(s: unknown, n: unknown): void }).mount(s, n), [
      library(),
      narrow
    ] as const);
    await page.locator('#asset-section-tab-audio').waitFor();
    return { page, close: () => context.close() };
  }

  for (const [width, narrow] of [
    [260, false],
    [232, true],
    [200, true]
  ] as const) {
    it(`keeps every tab whole inside a ${width}px sidebar`, async () => {
      const { page, close } = await open(width, narrow);
      try {
        const panel = (await page.locator('.side-panel').boundingBox())!;
        const bar = (await page.locator('.asset-sections').boundingBox())!;
        let last = bar.x;
        for (const kind of ['images', 'videos', 'audio', 'documents', 'fonts']) {
          const tab = page.locator(`#asset-section-tab-${kind}`);
          const box = (await tab.boundingBox())!;
          // Tabs never overlap one another, and all five are inside the sidebar before any is chosen, down to its narrowest.
          expect(box.x, `${kind} overlaps the tab before it`).toBeGreaterThanOrEqual(last - 0.5);
          last = box.x + box.width;
          expect(box.x + box.width, `${kind} is outside the sidebar`).toBeLessThanOrEqual(panel.x + panel.width + 0.5);
          expect(
            await tab.evaluate(
              (e) =>
                (e as unknown as { scrollWidth: number; clientWidth: number }).scrollWidth <=
                (e as unknown as { clientWidth: number }).clientWidth
            ),
            `${kind} is clipped`
          ).toBe(true);
          await tab.click({ timeout: 2_000 });
          const after = (await tab.boundingBox())!;
          expect(after.x + after.width, `${kind} is outside the sidebar once chosen`).toBeLessThanOrEqual(panel.x + panel.width + 0.5);
          expect(after.x, kind).toBeGreaterThanOrEqual(panel.x - 0.5);
          expect(await tab.getAttribute('aria-selected')).toBe('true');
        }
        // The short form is the word on screen and starts the tab's name, which still says the whole word (WCAG 2.5.3).
        expect(await page.getByRole('tab', { name: 'Docs (Documents)', exact: true }).count()).toBe(1);
        expect(await page.locator('#asset-section-tab-documents .asset-tab-short').isVisible()).toBe(true);
        expect(await page.locator('#asset-section-tab-documents .asset-tab-long').isVisible()).toBe(false);
      } finally {
        await close();
      }
    });
  }

  // #6827: the title, the first tab's word, the search and the tiles start on one 14px edge, the title is 15px, and the
  // tabs' rule is the panel's one line at its top until the grid scrolls under the search.
  for (const [width, narrow] of [
    [260, false],
    [200, true]
  ] as const) {
    it(`lines the head, tabs, search and grid up on the 14px edge at ${width}px, under one line`, async () => {
      const { page, close } = await open(width, narrow);
      try {
        /** The panel's measures, from its inner edges (its seam aside), in the page itself. */
        const GEOMETRY = `(() => {
          const aside = document.querySelector('.side-panel');
          const box = aside.getBoundingClientRect();
          const left = box.left + aside.clientLeft;
          const right = left + aside.clientWidth;
          // Where an element's first letter starts.
          const word = (el) => {
            const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent.trim() ? 1 : 3) });
            const node = walk.nextNode();
            const range = document.createRange();
            const at = node.textContent.length - node.textContent.trimStart().length;
            range.setStart(node, at);
            range.setEnd(node, at + 1);
            return range.getBoundingClientRect().left - left;
          };
          // A rule drawn: a bottom border with width, style and a colour that shows.
          const ruled = (el) => {
            const cs = getComputedStyle(el);
            return parseFloat(cs.borderBottomWidth) > 0 && cs.borderBottomStyle !== 'none' && cs.borderBottomColor !== 'rgba(0, 0, 0, 0)';
          };
          const head = document.querySelector('.panel-head');
          const title = head.querySelector('h3');
          const tiles = [...document.querySelectorAll('[data-asset]')];
          const top = tiles[0].getBoundingClientRect().top;
          return {
            size: getComputedStyle(title).fontSize,
            title: word(title),
            tab: word(document.querySelector('#asset-section-tab-images')),
            search: document.querySelector('.asset-tools .search .input').getBoundingClientRect().left - left,
            tile: tiles[0].getBoundingClientRect().left - left,
            // The ends: the search row's last button and the first row's last tile, 14px in with the gutter counted.
            searchEnd: right - document.querySelector('.asset-search-row').getBoundingClientRect().right,
            tileEnd: right - Math.max(...tiles.filter((t) => Math.abs(t.getBoundingClientRect().top - top) < 2).map((t) => t.getBoundingClientRect().right)),
            lines: [head, document.querySelector('.asset-sections'), document.querySelector('.asset-tools')].map(ruled)
          };
        })()`;
        type Geometry = Record<'title' | 'tab' | 'search' | 'tile' | 'searchEnd' | 'tileEnd', number> & { size: string; lines: boolean[] };
        const geometry = () => page.evaluate<Geometry>(GEOMETRY);
        const at = await geometry();
        expect(at.size).toBe('15px');
        for (const edge of ['title', 'tab', 'search', 'tile', 'searchEnd', 'tileEnd'] as const)
          expect(Math.abs(at[edge] - 14), `${edge} at ${at[edge]}`).toBeLessThanOrEqual(1);
        expect(at.lines).toEqual([false, true, false]);
        // Scrolled under the search, the grid shows its edge there; back at the top, it goes again.
        const body = page.locator('#asset-section-panel-images .panel-body').first();
        await body.evaluate((el) =>
          Object.assign((el as unknown as { style: Record<string, string> }).style, { height: '120px', flex: 'none' })
        );
        await body.evaluate((el) => ((el as unknown as { scrollTop: number }).scrollTop = 40));
        await expect.poll(async () => (await geometry()).lines).toEqual([false, true, true]);
        await body.evaluate((el) => ((el as unknown as { scrollTop: number }).scrollTop = 0));
        await expect.poll(async () => (await geometry()).lines).toEqual([false, true, false]);
      } finally {
        await close();
      }
    });
  }

  // #3125: the Fonts head holds Font library and Add fonts; "Add fonts" was clipped at the right edge of the default sidebar.
  for (const [width, narrow] of [
    [260, false],
    [232, true]
  ] as const) {
    it(`keeps Add fonts inside the ${width}px sidebar`, async () => {
      const { page, close } = await open(width, narrow);
      try {
        await page.locator('#asset-section-tab-fonts').click();
        // The head's Add, not the empty state's drop target, which is named for the same action.
        const add = page.locator('.panel-head').getByRole('button', { name: 'Add fonts' });
        await add.waitFor();
        const panel = (await page.locator('.side-panel').boundingBox())!;
        const box = (await add.boundingBox())!;
        expect(box.x + box.width, 'Add fonts is clipped').toBeLessThanOrEqual(panel.x + panel.width);
        expect(box.x).toBeGreaterThanOrEqual(panel.x);
        const lib = (await page.locator('.panel-head .asset-lib').boundingBox())!;
        expect(await page.locator('.panel-head .asset-lib').getAttribute('aria-label')).toBe('Font library');
        expect(await page.locator('.panel-head .asset-lib-lbl').isVisible(), 'the icon-only form is drawn').toBe(false);
        expect(lib.x + lib.width, 'the buttons overlap').toBeLessThanOrEqual(box.x + 0.5);
        expect(
          await add.evaluate(
            (e) =>
              (e as unknown as { scrollWidth: number; clientWidth: number }).scrollWidth <=
              (e as unknown as { clientWidth: number }).clientWidth
          )
        ).toBe(true);
      } finally {
        await close();
      }
    });
  }

  // #4931: "Assets" was cut to "As…" and the search placeholder to "Search imag" at the default width.
  /** The width the placeholder is drawn in: Chromium's own part of the field, beside whatever else the field holds. */
  async function placeholderRoom(page: Page): Promise<{ room: number; need: number }> {
    const cdp = await page.context().newCDPSession(page);
    type Node = { nodeId: number; attributes?: string[]; children?: Node[]; shadowRoots?: Node[] };
    const { root } = (await cdp.send('DOM.getDocument', { depth: -1, pierce: true })) as { root: Node };
    const has = (n: Node, name: string, value: string) =>
      !!n.attributes?.some((a, i) => i % 2 === 0 && a === name && n.attributes![i + 1].split(' ').includes(value));
    const find = (n: Node, test: (n: Node) => boolean): Node | undefined => {
      if (test(n)) return n;
      for (const c of [...(n.children ?? []), ...(n.shadowRoots ?? [])]) {
        const got = find(c, test);
        if (got) return got;
      }
      return undefined;
    };
    const row = find(root, (n) => has(n, 'class', 'asset-search-row'))!;
    const part = find(row, (n) => has(n, 'pseudo', '-webkit-input-placeholder'))!;
    const { model } = await cdp.send('DOM.getBoxModel', { nodeId: part.nodeId });
    const need = await page.locator('.asset-search-row input').evaluate((input) => {
      const g = globalThis as any;
      const words = g.document.createElement('span');
      words.textContent = (input as any).placeholder;
      words.style.cssText = `position: absolute; white-space: pre; font: ${g.getComputedStyle(input).font}`;
      g.document.body.append(words);
      const width = words.getBoundingClientRect().width;
      words.remove();
      return width as number;
    });
    // The content box's corners keep the fraction of a pixel that `width` rounds away.
    return { room: model.content[2] - model.content[0], need };
  }
  /** How many pixels of the head's title are cut off. */
  const titleCut = (page: Page) =>
    page.locator('.panel-head.asset-head .mh-switch-label').evaluate((e) => {
      const l = e as unknown as { scrollWidth: number; clientWidth: number };
      return l.scrollWidth - l.clientWidth;
    });

  for (const [width, narrow] of [
    [420, false],
    [260, false],
    [250, false],
    [249, false],
    [232, true],
    [200, true]
  ] as const) {
    it(`keeps the Assets title and search placeholder whole in the ${width}px sidebar`, async () => {
      const { page, close } = await open(width, narrow);
      try {
        expect(await titleCut(page), 'the title is cut short').toBeLessThanOrEqual(0);
        const { room, need } = await placeholderRoom(page);
        expect(room, 'the placeholder is cut short').toBeGreaterThanOrEqual(need);
      } finally {
        await close();
      }
    });
  }

  // A system with classic scrollbars reserves one beside the toolbar (scrollbar-gutter), and headless Chromium does on
  // some platforms only. The same 10px on every one: the narrowest field still shows its word whole, and Add keeps its
  // icon's gap.
  it('keeps the placeholder whole at 200px beside a reserved scrollbar', async () => {
    const { page, close } = await open(200, true);
    try {
      await page.addStyleTag({ content: '.asset-tools { scrollbar-gutter: auto !important; padding-inline-end: 20px !important; }' });
      const { room, need } = await placeholderRoom(page);
      expect(room, 'the placeholder is cut short').toBeGreaterThanOrEqual(need);
      expect(await page.locator('.asset-add').evaluate((e) => (globalThis as any).getComputedStyle(e).columnGap)).toBe('4px');
    } finally {
      await close();
    }
  });

  // #6744: the three kinds of media sit together, then documents, then fonts; Images opens first, and the arrow keys
  // walk the tabs in the order they are drawn.
  it('opens on Images and walks the tabs with the arrow keys in their drawn order', async () => {
    const { page, close } = await open(260, false);
    try {
      const order = ['images', 'videos', 'audio', 'documents', 'fonts'];
      expect(
        await page.locator('.asset-sections [role="tab"]').evaluateAll((tabs) => tabs.map((t) => (t as unknown as { id: string }).id))
      ).toEqual(order.map((kind) => `asset-section-tab-${kind}`));
      const images = page.locator('#asset-section-tab-images');
      expect(await images.getAttribute('aria-selected')).toBe('true');
      await images.focus();
      for (const kind of [...order.slice(1), order[0]]) {
        await page.keyboard.press('ArrowRight');
        const tab = page.locator(`#asset-section-tab-${kind}`);
        await expect.poll(() => tab.getAttribute('aria-selected')).toBe('true');
        // Focus follows on the next frame.
        await expect
          .poll(() => tab.evaluate((t) => t === (globalThis as unknown as { document: { activeElement: unknown } }).document.activeElement))
          .toBe(true);
      }
    } finally {
      await close();
    }
  });

  it('keeps the head on one line at the default width', async () => {
    const { page, close } = await open(260, false);
    try {
      expect((await page.locator('.panel-head.asset-head').boundingBox())!.height).toBe(44);
    } finally {
      await close();
    }
  });

  for (const tab of ['images', 'videos', 'audio', 'documents', 'fonts']) {
    it(`keeps the title and the head’s buttons whole on the ${tab} tab at 200px with wider type`, async () => {
      const { page, close } = await open(200, true);
      try {
        await page.addStyleTag({ content: WIDER_TYPE });
        await page.locator(`#asset-section-tab-${tab}`).click();
        const head = page.locator('.panel-head.asset-head');
        const panel = (await page.locator('.side-panel').boundingBox())!;
        const label = head.locator('.mh-switch-label');
        expect(await label.evaluate((e) => (e as any).scrollWidth - (e as any).clientWidth), 'the title is cut short').toBeLessThanOrEqual(
          0
        );
        const add = head.locator('.asset-add');
        expect(
          await add.evaluate((e) => {
            const b = e as unknown as { scrollWidth: number; clientWidth: number };
            return b.scrollWidth - b.clientWidth;
          }),
          'Add is cut short'
        ).toBeLessThanOrEqual(0);
        const box = (await add.boundingBox())!;
        expect(box.x + box.width, 'Add is clipped').toBeLessThanOrEqual(panel.x + panel.width);
        const top = (await head.boundingBox())!;
        expect(box.y + box.height, 'Add falls out of the head').toBeLessThanOrEqual(top.y + top.height);
        // On whichever line it sits, Add ends on the head's 10px right edge, the one every panel's head keeps for its buttons.
        expect(top.x + top.width - (box.x + box.width)).toBeCloseTo(10, 0);
      } finally {
        await close();
      }
    });
  }

  // #3283, #5205: the Images head holds Add from the web (Stock photos and Import from URL) and Add images.
  for (const [width, narrow] of [
    [260, false],
    [232, true],
    [200, true]
  ] as const) {
    it(`keeps Add from the web and Add images inside the ${width}px sidebar`, async () => {
      const { page, close } = await open(width, narrow);
      try {
        const panel = (await page.locator('.side-panel').boundingBox())!;
        const url = (await page.locator('.panel-head').getByRole('button', { name: 'Add from the web' }).boundingBox())!;
        const add = (await page.locator('.panel-head').getByRole('button', { name: 'Add images' }).boundingBox())!;
        expect(url.x).toBeGreaterThanOrEqual(panel.x);
        expect(apart(url, add), 'the buttons overlap').toBe(true);
        expect(add.x + add.width, 'Add images is clipped').toBeLessThanOrEqual(panel.x + panel.width);
        // Only images are imported by their address, or found as stock photos.
        await page.locator('#asset-section-tab-videos').click();
        expect(await page.getByRole('button', { name: 'Add from the web' }).count()).toBe(0);
      } finally {
        await close();
      }
    });
  }

  it('offers stock photos and Import from URL from the head’s one button for images from the web (#5205)', async () => {
    const { page, close } = await open(260, false);
    try {
      await page.locator('.panel-head').getByRole('button', { name: 'Add from the web' }).click();
      const menu = page.getByRole('menu', { name: 'Add from the web' });
      expect(await menu.getByRole('menuitem').allTextContents()).toEqual(['Stock photos…', 'Import from URL…']);
      await menu.getByRole('menuitem', { name: 'Stock photos…' }).click();
      await page.getByRole('dialog', { name: 'Stock photos' }).waitFor();
      await page.keyboard.press('Escape');
      await expect.poll(() => page.getByRole('dialog', { name: 'Stock photos' }).count()).toBe(0);
      await importFromUrl(page);
      await page.getByRole('dialog', { name: 'Import from URL' }).waitFor();
    } finally {
      await close();
    }
  });

  // Linux's system font sets the head's words wider than macOS's: widened past that, both buttons stay whole and inside
  // the 200px sidebar, clear of the title.
  it('keeps Add from the web and Add images whole in the 200px sidebar with wider type', async () => {
    const { page, close } = await open(200, true);
    try {
      await page.addStyleTag({ content: WIDER_TYPE });
      const head = page.locator('.panel-head');
      const panel = (await page.locator('.side-panel').boundingBox())!;
      const url = (await head.getByRole('button', { name: 'Add from the web' }).boundingBox())!;
      const add = head.getByRole('button', { name: 'Add images' });
      const box = (await add.boundingBox())!;
      expect(apart(url, box), 'the buttons overlap').toBe(true);
      expect(box.x + box.width, 'Add images is clipped').toBeLessThanOrEqual(panel.x + panel.width);
      expect(
        await add.evaluate(
          (e) =>
            (e as unknown as { scrollWidth: number; clientWidth: number }).scrollWidth <=
            (e as unknown as { clientWidth: number }).clientWidth
        ),
        'Add images is cut short'
      ).toBe(true);
      const title = (await head.locator('h3').boundingBox())!;
      expect(title.x + title.width, 'the title runs under the buttons').toBeLessThanOrEqual(url.x + 0.5);
    } finally {
      await close();
    }
  });

  it('imports pictures and image addresses pasted on the library, and leaves a field’s paste to it (#4641)', async () => {
    const { page, close } = await open(260, false);
    const calls = <T>(path: string) => page.evaluate<T>(`window.calls[${JSON.stringify(path)}] ?? []`);
    const toasts = () => page.evaluate<Array<[string, string]>>('so.toasts()');
    /** Paste with the focus on `selector` what a clipboard holding `files` (types) and `text` gives, aimed at `aim`. */
    const paste = (selector: string, files: string[], text = '', aim = selector) =>
      page.evaluate(
        ([selector, files, text, aim]) => {
          const w = globalThis as unknown as {
            document: { querySelector(s: string): { focus(): void; dispatchEvent(e: unknown): boolean } };
            DataTransfer: new () => { items: { add(f: unknown): void }; setData(t: string, v: string): void };
            File: new (b: string[], n: string, o: { type: string }) => unknown;
            ClipboardEvent: new (t: string, o: unknown) => { defaultPrevented: boolean };
          };
          // The body takes no focus: the focus leaves whatever had it.
          if (selector === 'body') (w.document as unknown as { activeElement: { blur(): void } }).activeElement.blur();
          else w.document.querySelector(selector).focus();
          const target = w.document.querySelector(aim);
          const clipboardData = new w.DataTransfer();
          files.forEach((type, i) => clipboardData.items.add(new w.File(['x'], `p${i}`, { type })));
          if (text) clipboardData.setData('text/plain', text);
          const e = new w.ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData });
          target.dispatchEvent(e);
          return e.defaultPrevented;
        },
        [selector, files, text, aim] as const
      );
    try {
      await page.evaluate(`Object.assign(window.answers, {
        'project.stagePastedImages': (files) => ({ ok: true, batch: 'b' + (window.calls['project.stagePastedImages'].length), paths: files.map((f, i) => '/tmp/p/Pasted image ' + (i + 1) + '.png') }),
        'project.downloadImages': (batch, urls) => urls.map((url) => (url.includes('page') ? { url, problem: 'This address is a web page, not an image.' } : { url, path: '/tmp/d/' + url.split('/').pop() })),
        'project.reviewImport': (paths) => ({ paths, rows: paths.map((path) => ({ path, name: 'x', bytes: 1, action: 'import' })) }),
        'project.importAssets': () => ({ ok: true, assetIds: ['img-1'] }),
        'project.releasePastedImages': () => undefined
      })`);
      // A screenshot pasted on a tile: written for the importer as Assets' paste, imported as an image, then released.
      expect(await paste('[data-asset="img-1"]', ['image/png', 'image/png'], 'https://example.com/page')).toBe(true);
      await page.waitForFunction('(window.calls["project.releasePastedImages"] ?? []).length === 1');
      const staged = await calls<Array<[Array<{ type: string }>, string]>>('project.stagePastedImages');
      expect(staged.map((c) => [c[0].map((f) => f.type), c[1]])).toEqual([[['image/png', 'image/png'], 'assets']]);
      const imported = async () => (await calls<unknown[][]>('project.importAssets')).map((c) => c.slice(0, 2));
      expect(await imported()).toEqual([[['/tmp/p/Pasted image 1.png', '/tmp/p/Pasted image 2.png'], 'image']]);
      expect(await calls('project.releasePastedImages')).toEqual([['b1']]);
      expect(await calls('project.downloadImages')).toEqual([]);
      // Addresses pasted on the head: the ones that arrived are imported, and the one that was a page is said.
      expect(await paste('.asset-head button', [], 'https://example.com/a.png\nhttps://example.com/page')).toBe(true);
      await page.waitForFunction('window.calls["project.releasePastedImages"].length === 2');
      const downloads = await calls<Array<[string, string[]]>>('project.downloadImages');
      expect(downloads.map((c) => c[1])).toEqual([['https://example.com/a.png', 'https://example.com/page']]);
      expect((await imported())[1]).toEqual([['/tmp/d/a.png'], 'image']);
      expect((await calls<Array<[string]>>('project.releasePastedImages'))[1]).toEqual([downloads[0][0]]);
      expect(await toasts()).toContainEqual(['error', 'Not imported: example.com/page (This address is a web page, not an image).']);
      // Text that is no address, or a file that is no picture, is said, and nothing is imported or written.
      expect(await paste('[data-asset="img-2"]', [], 'just some words')).toBe(true);
      expect(await paste('[data-asset="img-2"]', ['application/pdf'])).toBe(true);
      const said = (await toasts()).slice(-2);
      expect(said.map((t) => t[0])).toEqual(['error', 'error']);
      expect(said[0][1]).toMatch(/Only images, and the web addresses of images/);
      expect(said[1][1]).toMatch(/Only images can be pasted into Assets/);
      // Aimed at text selected elsewhere on the page, a paste is still the library's when the focus is on it.
      expect(await paste('[data-asset="img-2"]', [], 'https://example.com/c.png', 'body')).toBe(true);
      await page.waitForFunction('window.calls["project.releasePastedImages"].length === 3');
      expect((await imported())[2]).toEqual([['/tmp/d/c.png'], 'image']);
      // With the focus elsewhere, it is not.
      expect(await paste('body', [], 'https://example.com/d.png')).toBe(false);
      // A paste in the search field is the field's.
      expect(await paste('input[aria-label="Search images"]', [], 'https://example.com/b.png')).toBe(false);
      expect((await calls('project.importAssets')) as unknown[]).toHaveLength(3);
      expect((await calls('project.stagePastedImages')) as unknown[]).toHaveLength(1);
      expect((await calls('project.downloadImages')) as unknown[]).toHaveLength(2);
      // While a paste downloads, Import from URL waits for it: no second import runs, and no review opens over the dialog.
      await page.evaluate(
        `window.answers['project.downloadImages'] = (batch, urls) => new Promise((done) => (window.finish = () => done(urls.map((url) => ({ url, path: '/tmp/d/slow.png' })))))`
      );
      expect(await paste('[data-asset="img-3"]', [], 'https://example.com/slow.png')).toBe(true);
      await page.waitForFunction('window.calls["project.downloadImages"].length === 3');
      await importFromUrl(page);
      expect(await page.getByRole('dialog', { name: 'Import from URL' }).count()).toBe(0);
      expect((await toasts()).at(-1)).toEqual(['info', 'Pasted images are still being added. Try again once they’re in Assets.']);
      // And so do stock photos (#5205).
      const toasted = (await toasts()).length;
      await page.locator('.panel-head').getByRole('button', { name: 'Add from the web' }).click();
      await page.getByRole('menuitem', { name: 'Stock photos…' }).click();
      expect(await page.getByRole('dialog', { name: 'Stock photos' }).count()).toBe(0);
      expect(await toasts()).toHaveLength(toasted + 1);
      expect((await toasts()).at(-1)).toEqual(['info', 'Pasted images are still being added. Try again once they’re in Assets.']);
      await page.evaluate('window.finish()');
      await page.waitForFunction('window.calls["project.releasePastedImages"].length === 4');
      expect((await imported())[3]).toEqual([['/tmp/d/slow.png'], 'image']);
    } finally {
      await close();
    }
  });

  it('imports what an address gave, and keeps each address that failed with why (#3283)', async () => {
    const { page, close } = await open(260, false);
    const calls = <T>(path: string) => page.evaluate<T>(`window.calls[${JSON.stringify(path)}] ?? []`);
    try {
      await page.evaluate(`Object.assign(window.answers, {
        'project.downloadImages': (batch, urls) => urls.map((url) => (url.includes('bad') ? { url, problem: 'There is no image at this address.' } : { url, path: '/tmp/d/' + url.split('/').pop() })),
        'project.reviewImport': (paths) => ({ paths, rows: paths.map((path) => ({ path, name: 'x', bytes: 1, action: 'import' })) }),
        'project.importAssets': () => ({ ok: true, assetIds: ['img-1'] }),
        'project.releasePastedImages': () => undefined
      })`);
      await importFromUrl(page);
      const dialog = page.getByRole('dialog', { name: 'Import from URL' });
      const field = dialog.getByLabel('Image addresses');
      expect(await dialog.getByRole('button', { name: 'Import image' }).isDisabled()).toBe(true);
      // One that fails alone stays, with why, and imports nothing.
      await field.fill('https://example.com/bad.png');
      await dialog.getByRole('button', { name: 'Import image' }).click();
      await dialog.locator('.field-error').getByText('There is no image at this address.').waitFor();
      expect(await field.getAttribute('aria-invalid')).toBe('true');
      expect(await calls('project.importAssets')).toEqual([]);
      // Edited, it is no longer the address that failed; one still there keeps its reason.
      await field.fill('https://example.com/bad.png\nhttps://example.com/bad2.png');
      await dialog.getByRole('button', { name: 'Import 2 images' }).click();
      await dialog.locator('.url-import-problem').nth(1).waitFor();
      // Every address failed: the button retries them.
      expect(await dialog.getByRole('button', { name: 'Try again' }).isEnabled()).toBe(true);
      await field.fill('https://example.com/better.png\nhttps://example.com/bad2.png');
      // Each problem is a row naming its line, which it selects in the field.
      expect(await dialog.locator('.url-import-problem').allTextContents()).toEqual([
        'Line 2, https://example.com/bad2.png: There is no image at this address.'
      ]);
      await dialog.locator('.url-import-problem').click();
      const selected = await field.evaluate((e) => {
        const t = e as unknown as { value: string; selectionStart: number; selectionEnd: number };
        return t.value.slice(t.selectionStart, t.selectionEnd);
      });
      expect(selected).toBe('https://example.com/bad2.png');
      // A file dropped on the dialog is not for the panel behind it.
      await field.evaluate((e) => {
        const w = globalThis as unknown as {
          DataTransfer: new () => { items: { add(f: unknown): void } };
          File: new (b: string[], n: string) => unknown;
          DragEvent: new (t: string, o: unknown) => unknown;
        };
        const dataTransfer = new w.DataTransfer();
        dataTransfer.items.add(new w.File(['x'], 'x.png'));
        (e as unknown as { dispatchEvent(e: unknown): void }).dispatchEvent(
          new w.DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer })
        );
      });
      expect(await page.locator('.asset-drop-overlay').count()).toBe(0);
      await field.fill('https://example.com/a.png\n\nhttps://example.com/bad.png\n https://example.com/b.png ');
      await dialog.getByRole('button', { name: 'Import 3 images' }).click();
      await page.waitForFunction('(window.calls["project.releasePastedImages"] ?? []).length === 3');
      expect((await calls<Array<[string[]]>>('project.importAssets')).map((c) => c[0])).toEqual([['/tmp/d/a.png', '/tmp/d/b.png']]);
      const batches = (await calls<Array<[string]>>('project.downloadImages')).map((c) => c[0]);
      expect((await calls<Array<[string]>>('project.releasePastedImages')).map((c) => c[0])).toEqual(batches);
      // Back with the address that failed, and the focus in the field.
      await dialog.getByText('There is no image at this address.').waitFor();
      expect(await field.inputValue()).toBe('https://example.com/bad.png');
      expect(
        await field.evaluate((e) => e === (e as unknown as { ownerDocument: { activeElement: unknown } }).ownerDocument.activeElement)
      ).toBe(true);
      // Stopped while a download is under way, it is called off, and the address stays with its reason to edit.
      await page.evaluate(
        `window.answers['project.downloadImages'] = (batch, urls) => new Promise((done) => (window.finish = () => done(urls.map((url) => ({ url, path: '/tmp/d/late.png' })))))`
      );
      await dialog.getByRole('button', { name: 'Try again' }).click();
      await dialog.getByRole('button', { name: 'Stop' }).click();
      await page.waitForFunction('window.calls["project.releasePastedImages"].length === 4');
      expect(await field.inputValue()).toBe('https://example.com/bad.png');
      expect(await field.getAttribute('readonly')).toBe(null);
      await dialog.getByText('There is no image at this address.').waitFor();
      // Closed while one is under way, it is called off and nothing is imported.
      await dialog.getByRole('button', { name: 'Try again' }).click();
      await dialog.locator('.modal-head').getByRole('button', { name: 'Close' }).click();
      await dialog.waitFor({ state: 'detached' });
      await page.evaluate('window.finish()');
      expect(await calls<unknown[]>('project.releasePastedImages')).toHaveLength(5);
      expect(await calls<unknown[]>('project.importAssets')).toHaveLength(1);
      // The ordinary import's review closed: nothing is added, and the addresses are all back.
      await page.evaluate(
        `Object.assign(window.answers, { 'project.downloadImages': (batch, urls) => urls.map((url) => ({ url, path: '/tmp/d/big.png' })), 'project.reviewImport': () => null })`
      );
      await importFromUrl(page);
      // It opens on the addresses it was closed with.
      expect(await field.inputValue()).toBe('https://example.com/bad.png');
      await field.fill('https://example.com/big.png');
      await dialog.getByRole('button', { name: 'Import image' }).click();
      await page.waitForFunction('window.calls["project.releasePastedImages"].length === 6');
      await field.waitFor();
      expect(await field.inputValue()).toBe('https://example.com/big.png');
      expect(await calls<unknown[]>('project.importAssets')).toHaveLength(1);
    } finally {
      await close();
    }
  });

  // #4638: each file tab searches by name or file name and orders by date, name or size.
  it('searches and orders a file tab, and shows a file asked for that the search hid', async () => {
    const { page, close } = await open(320, false);
    try {
      const state = library();
      const doc = (id: string, name: string, bytes: number, originalName: string, day = 1): AssetRecord => ({
        id,
        name,
        file: `static/assets/${id}.pdf`,
        originalName,
        mime: 'application/pdf',
        bytes,
        hash: id,
        kind: 'document',
        createdAt: `2026-01-0${day}T00:00:00.000Z`
      });
      for (const a of [doc('d-1', 'Alpha menu', 10, 'spring.pdf', 2), doc('d-2', 'Béta terms', 3000, 'legal.pdf')])
        state.assets.assets[a.id] = a;
      await page.evaluate((x) => (globalThis as unknown as { so: { receive(s: unknown): void } }).so.receive(x), state as unknown);
      await page.locator('#asset-section-tab-documents').click();
      const rows = () =>
        page
          .locator('[data-document]')
          .evaluateAll((els) =>
            els.map((e) => (e as unknown as { getAttribute(name: string): string | null }).getAttribute('data-document'))
          );
      await expect.poll(rows).toEqual(['d-1', 'd-2']);
      await page.getByLabel('Sort', { exact: true }).selectOption('newest');
      await expect.poll(rows).toEqual(['d-1', 'd-2']);
      await page.getByLabel('Sort', { exact: true }).selectOption('largest');
      await expect.poll(rows).toEqual(['d-2', 'd-1']);
      const find = page.getByRole('searchbox', { name: 'Search documents by name or file name' });
      await find.fill('beta LEGAL');
      await expect.poll(rows).toEqual(['d-2']);
      await find.fill('nowhere');
      await page.getByText('No documents match “nowhere”.').waitFor();
      await page.evaluate("so.show('d-1')");
      await expect.poll(rows).toEqual(['d-2', 'd-1']);
      expect(await find.inputValue()).toBe('');
      // Emptied, the tab forgets its search, so the next file added shows.
      await find.fill('alpha');
      const none = { ...state, assets: { ...state.assets, assets: { ...state.assets.assets } } };
      delete none.assets.assets['d-1'];
      delete none.assets.assets['d-2'];
      const receive = (s: unknown) =>
        page.evaluate((x) => (globalThis as unknown as { so: { receive(s: unknown): void } }).so.receive(x), s);
      await receive(none);
      await find.waitFor({ state: 'detached' });
      await receive(state);
      await expect.poll(async () => (await rows()).length).toBe(2);
      expect(await find.inputValue()).toBe('');
    } finally {
      await close();
    }
  });

  // #6805: Sort and Filter share one line under Search, so the pictures start higher; Filter says how many filters are
  // on and clears them in one press; Review alt text is named on the Storage line; and an image's main action comes first.
  describe('shows the pictures sooner (#6805)', () => {
    /** The four pictures are one numbered series ("Picture 1" to "Picture 4"), so Sort, Format and Series all apply. */
    const sortAndFilter = (page: Page) => ({
      sort: page.getByLabel('Sort', { exact: true }),
      filter: page.locator('.asset-tools').getByRole('button', { name: /^Filter/ })
    });
    const centre = (b: Box) => b.y + b.height / 2;
    const clipped = (page: Page, selector: string) =>
      page.locator(selector).evaluateAll((els) =>
        els
          .filter((e) => {
            const l = e as unknown as { scrollWidth: number; clientWidth: number };
            return l.scrollWidth > l.clientWidth + 0.5;
          })
          .map((e) => (e as unknown as { textContent: string }).textContent)
      );
    const tiles = (page: Page) => page.locator('[data-asset]').count();
    const focused = (page: Page) => page.evaluate("document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.id");
    const REPORT = {
      media: { files: 4, bytes: 8000 },
      kept: { files: 3, bytes: 3_000_000 },
      history: { steps: 3, bytes: 900 },
      versions: { count: 0, bytes: 0 },
      reclaim: { key: 'k', files: { files: 3, bytes: 3_000_000 }, historyBytes: 0, undo: [], redo: [], keptUndo: 3, keptRedo: 0 }
    };

    it('puts Sort and Filter on one line in the 260px sidebar, and the first picture 50px higher than three rows did', async () => {
      const { page, close } = await open(260, false);
      try {
        await page.locator('[data-asset]').first().waitFor();
        const { sort, filter } = sortAndFilter(page);
        const [s, f] = [(await sort.boundingBox())!, (await filter.boundingBox())!];
        expect(Math.abs(centre(s) - centre(f)), 'Sort and Filter are on different lines').toBeLessThanOrEqual(1);
        expect(apart(s, f)).toBe(true);
        expect(await sort.evaluate((e) => (e as unknown as { selectedOptions: Array<{ text: string }> }).selectedOptions[0].text)).toBe(
          'Newest first'
        );
        // Format, Group and Series are in Filter's panel, not on rows of their own.
        expect(await page.locator('.asset-tools select').count()).toBe(1);
        // With Sort, Format and Series on three rows, the first picture of this library started 345px below the top of
        // the sidebar (measured in this harness on the commit before #6805); Sort and Filter on one row save 60px.
        const panel = (await page.locator('.side-panel').boundingBox())!;
        const tile = (await page.locator('[data-asset]').first().boundingBox())!;
        expect(tile.y - panel.y).toBeLessThanOrEqual(345 - 50);
      } finally {
        await close();
      }
    });

    for (const [width, narrow] of [
      [260, false],
      [200, true]
    ] as const) {
      it(`keeps Sort, Filter and its count whole in the ${width}px sidebar, filters on or off`, async () => {
        const { page, close } = await open(width, narrow);
        try {
          await page.locator('[data-asset]').first().waitFor();
          const tools = (await page.locator('.asset-tools').boundingBox())!;
          const inside = async () => {
            for (const el of [page.getByLabel('Sort', { exact: true }), ...(await page.locator('.asset-filter-pair button').all())]) {
              const b = (await el.boundingBox())!;
              expect(b.x).toBeGreaterThanOrEqual(tools.x - 0.5);
              expect(b.x + b.width).toBeLessThanOrEqual(tools.x + tools.width + 0.5);
            }
            expect(await clipped(page, '.asset-filter-pair button, .asset-review-alt')).toEqual([]);
            // The order's menu is never narrower than its words.
            expect(
              await page
                .getByLabel('Sort', { exact: true })
                .evaluate(
                  (e) =>
                    (e as unknown as { scrollWidth: number; clientWidth: number }).scrollWidth <=
                    (e as unknown as { clientWidth: number }).clientWidth
                )
            ).toBe(true);
          };
          await page.getByLabel('Sort', { exact: true }).selectOption('smallest');
          await inside();
          await sortAndFilter(page).filter.click();
          const pop = page.getByRole('dialog', { name: 'Filter images' });
          await pop.getByLabel('Format', { exact: true }).selectOption('photos');
          await pop.getByLabel('Series', { exact: true }).selectOption({ label: 'Picture (4)' });
          await page.keyboard.press('Escape');
          await expect.poll(() => sortAndFilter(page).filter.getAttribute('aria-label')).toBe('Filter, 2 on');
          await inside();
          // In the default sidebar, the count and Clear filters still share the order's line.
          if (width === 260) {
            const sort = (await page.getByLabel('Sort', { exact: true }).boundingBox())!;
            for (const el of await page.locator('.asset-filter-pair button').all())
              expect(Math.abs(centre((await el.boundingBox())!) - centre(sort))).toBeLessThanOrEqual(1);
          }
          // The panel fits the window beside a sidebar this narrow.
          await sortAndFilter(page).filter.click();
          const box = (await pop.boundingBox())!;
          expect(box.x).toBeGreaterThanOrEqual(8 - 0.5);
          expect(await clipped(page, '.asset-filter-pop select, .asset-filter-pop button')).toEqual([]);
        } finally {
          await close();
        }
      });
    }

    it('says how many filters are on, clears them in one press, and works from the keyboard', async () => {
      const { page, close } = await open(260, false);
      try {
        await page.locator('[data-asset]').first().waitFor();
        // A fifth picture outside the series, so choosing the series hides something.
        const state = library();
        state.assets.assets['img-sunset'] = { ...state.assets.assets['img-1'], id: 'img-sunset', name: 'Sunset', hash: 'img-sunset' };
        await page.evaluate((x) => (globalThis as unknown as { so: { receive(s: unknown): void } }).so.receive(x), state as unknown);
        await expect.poll(() => tiles(page)).toBe(5);
        const { filter } = sortAndFilter(page);
        expect(await filter.getAttribute('aria-expanded')).toBe('false');
        expect(await page.getByRole('button', { name: 'Clear filters' }).count()).toBe(0);
        await filter.focus();
        await page.keyboard.press('Enter');
        const pop = page.getByRole('dialog', { name: 'Filter images' });
        await pop.waitFor();
        expect(await filter.getAttribute('aria-expanded')).toBe('true');
        expect(await filter.getAttribute('aria-controls')).toBe(await pop.getAttribute('id'));
        // The first field takes focus, and the panel offers only what the library has: no groups here.
        expect(await page.evaluate('document.activeElement?.tagName')).toBe('SELECT');
        expect(await pop.getByLabel('Group', { exact: true }).count()).toBe(0);
        await pop.getByLabel('Series', { exact: true }).selectOption({ label: 'Picture (4)' });
        await expect.poll(() => tiles(page)).toBe(4);
        expect(await page.locator('[data-asset="img-sunset"]').count()).toBe(0);
        await expect.poll(() => filter.getAttribute('aria-label')).toBe('Filter, 1 on');
        await pop.getByLabel('Format', { exact: true }).selectOption('vectors');
        await expect.poll(() => tiles(page)).toBe(0);
        await expect.poll(() => filter.getAttribute('aria-label')).toBe('Filter, 2 on');
        expect(await filter.textContent()).toBe('Filter2');
        // Escape closes the panel, not the library's view, and goes back to Filter.
        await page.keyboard.press('Escape');
        await pop.waitFor({ state: 'detached' });
        expect(await focused(page)).toBe('Filter, 2 on');
        // Tab past the panel's last stop closes it the same way.
        await page.keyboard.press('Enter');
        await pop.waitFor();
        for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
        await pop.waitFor({ state: 'detached' });
        expect(await focused(page)).toBe('Filter, 2 on');
        // One press clears every filter, and focus stays on Filter.
        await page.getByRole('button', { name: 'Clear filters' }).click();
        await expect.poll(() => tiles(page)).toBe(5);
        expect(await filter.getAttribute('aria-label')).toBe('Filter');
        expect(await focused(page)).toBe('Filter');
        // Clear filters in the panel does the same, and the panel keeps focus.
        await filter.click();
        await pop.getByLabel('Format', { exact: true }).selectOption('animated');
        await pop.getByRole('button', { name: 'Clear filters' }).click();
        await expect.poll(() => tiles(page)).toBe(5);
        expect(await pop.getByLabel('Format', { exact: true }).inputValue()).toBe('all');
        await expect.poll(() => page.evaluate('document.activeElement?.tagName')).toBe('SELECT');
        // A press outside closes it.
        await page.locator('.asset-search-row input').click();
        await pop.waitFor({ state: 'detached' });
        // While selecting, a held Escape closes the panel and nothing more: its repeats on Filter don't end the selection.
        const selecting = page.getByRole('button', { name: 'Select images' });
        await selecting.click();
        expect(await selecting.getAttribute('aria-pressed')).toBe('true');
        await filter.click();
        await pop.waitFor();
        await expect.poll(() => page.evaluate('document.activeElement?.tagName')).toBe('SELECT');
        await page.keyboard.down('Escape');
        await pop.waitFor({ state: 'detached' });
        await page.keyboard.down('Escape');
        await page.keyboard.down('Escape');
        await page.keyboard.up('Escape');
        expect(await selecting.getAttribute('aria-pressed')).toBe('true');
      } finally {
        await close();
      }
    });

    for (const [width, narrow] of [
      [260, false],
      [200, true]
    ] as const) {
      it(`names Review alt text on the Storage line in the ${width}px sidebar, with Free or with no report`, async () => {
        for (const report of [null, REPORT]) {
          const { page, close } = await open(width, narrow, report);
          try {
            await page.locator('[data-asset]').first().waitFor();
            const review = page.getByRole('button', { name: 'Review alt text', exact: true });
            await review.waitFor();
            if (report) {
              const free = page.getByRole('button', { name: /^Free / });
              await free.waitFor();
              const [r, f] = [(await review.boundingBox())!, (await free.boundingBox())!];
              expect(apart(r, f) || apart(f, r), 'Review alt text overlaps Free').toBe(true);
              // In the default sidebar it shares the total's line.
              if (width === 260) {
                const total = (await page.locator('.asset-storage-toggle').boundingBox())!;
                expect(Math.abs(centre(total) - centre(r))).toBeLessThanOrEqual(1);
              }
            } else expect(await page.locator('[data-testid="asset-storage"]').count()).toBe(0);
            const panel = (await page.locator('.side-panel').boundingBox())!;
            const r = (await review.boundingBox())!;
            expect(r.x).toBeGreaterThanOrEqual(panel.x - 0.5);
            expect(r.x + r.width).toBeLessThanOrEqual(panel.x + panel.width + 0.5);
            expect(await clipped(page, '.asset-storage-head button')).toEqual([]);
            // Nothing beside Search is about the whole site any more.
            expect(await page.locator('.asset-search-row').getByRole('button', { name: 'Review alt text' }).count()).toBe(0);
            await review.click();
            expect(await page.evaluate('so.modal()')).toBe('alt-text');
          } finally {
            await close();
          }
        }
      });
    }

    for (const [width, narrow] of [
      [260, false],
      [200, true]
    ] as const) {
      it(`puts placing first in an image's details in the ${width}px sidebar, then four matching rows`, async () => {
        const { page, close } = await open(width, narrow);
        try {
          await page.locator('[data-asset="img-1"]').click();
          const detail = page.locator('.asset-detail');
          const actions = detail.locator('.asset-place button, .asset-edit-row button.asset-action');
          const names = (await actions.allTextContents()).map((t) => t.trim());
          expect(names[0]).toMatch(/^(Add as new section|Place on page)$/);
          expect(names.slice(1)).toEqual(['Use in AI chat', 'Replace file…', 'Crop and rotate…', 'Convert format…']);
          const place = (await actions.first().boundingBox())!;
          const block = (await detail.locator('.asset-place').boundingBox())!;
          expect(Math.abs(place.width - block.width)).toBeLessThanOrEqual(0.5);
          // The other four: one width, one left edge, one look.
          const rows = await Promise.all((await actions.all()).slice(1).map(async (b) => (await b.boundingBox())!));
          for (const b of rows) {
            expect(Math.abs(b.x - rows[0].x)).toBeLessThanOrEqual(0.5);
            expect(Math.abs(b.width - rows[0].width)).toBeLessThanOrEqual(0.5);
          }
          const looks = await detail
            .locator('.asset-action')
            .evaluateAll((els) => [
              ...new Set(els.map((e) => (e as unknown as { className: string }).className.replace(' asset-to-chat', '')))
            ]);
          expect(looks).toHaveLength(1);
          const panel = (await page.locator('.side-panel').boundingBox())!;
          for (const b of [place, ...rows]) expect(b.x + b.width).toBeLessThanOrEqual(panel.x + panel.width + 0.5);
          expect(await clipped(page, '.asset-place button, .asset-edit-row button')).toEqual([]);
          // The line about what the file's tools reach is right over them (the picture is used nowhere here, so it is
          // absent), and the details from Name on follow the actions.
          const order = await detail.evaluate((d) =>
            Array.from(
              (d as unknown as { querySelectorAll(q: string): ArrayLike<{ className: string }> }).querySelectorAll(
                '.asset-place, .asset-edit-row, .asset-fields'
              )
            ).map((e) => e.className.split(' ')[0])
          );
          expect(order).toEqual(['asset-place', 'asset-edit-row', 'asset-fields']);
        } finally {
          await close();
        }
      });
    }
  });

  // #3389: the head's icon button beside Add is as tall as it, at wide and narrow widths.
  for (const [width, narrow] of [
    [320, false],
    [232, true]
  ] as const) {
    it(`draws the head’s buttons at one height in a ${width}px sidebar`, async () => {
      const { page, close } = await open(width, narrow);
      try {
        const head = page.locator('.panel-head.asset-head');
        // Images: Expand (#4637), Add from the web and Add images.
        expect(await controlHeights(head)).toEqual([26, 26, 26]);
        await page.locator('#asset-section-tab-fonts').click();
        expect(await controlHeights(head)).toEqual([26, 26]);
      } finally {
        await close();
      }
    });
  }
});

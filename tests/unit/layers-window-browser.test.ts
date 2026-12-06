/**
 * Layers on a long page in a real browser (#3889): only the rows in and near the panel's view are in the page, however
 * many the tree lists, and the keyboard, type-ahead and a selection made elsewhere still reach every row.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://layers-window.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { LayersPanel } from ${renderer('panels/LayersPanel')};`,
  `import { useStore } from ${renderer('store')};`,
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'layers', layersView: 'layers', pageId: window.__page, snapshot: { state, revision: 1, workspaceKey: 'w1' }, selection: null }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', { className: 'side-panel-view' }, h(LayersPanel))));",
  'window.store = useStore;'
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.builder = any('');
`;

/** The panel's stylesheets are left out of the bundle: the tree gets a view of its own, so it scrolls. */
const STYLE = `<style>.layers-tree { height: 400px; overflow-y: auto; } .list { display: flex; flex-direction: column; gap: 1px; } .list-item { position: relative; display: flex; align-items: center; min-height: 30px; } svg { width: 16px; height: 16px; }</style>`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'layers-window',
        enforce: 'pre',
        resolveId: (id, importer) => (id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null),
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('Layers did not bundle');
  return chunk.code;
}

/** Sections on a page of their own, each a stack holding one paragraph: 240 sections make 480 layers. */
const SECTIONS = 240;
function longPage() {
  let s: ProjectState = createStarterState('business', 'Test Studio', false);
  const pageId = 'pg_long';
  const owner = { kind: 'page' as const, id: pageId };
  s = applyOperations(s, [{ type: 'page.create', pageId, title: 'Long', route: '/long/' } as EditOperation]).state;
  // Without the shared header and footer, the page's sections are the whole tree.
  s.pages[pageId] = { ...s.pages[pageId], showHeader: false, showFooter: false };
  const ops: EditOperation[] = [];
  for (let i = 0; i < SECTIONS; i++) ops.push({ type: 'node.insert', owner, parentId: null, index: i, primitive: 'stack' });
  s = applyOperations(s, ops).state;
  const sections = [...s.pages[pageId].rootIds];
  s = applyOperations(
    s,
    sections.map((parentId, i) => ({ type: 'node.insert', owner, parentId, index: 0, primitive: 'paragraph', text: `Paragraph ${i}` }) as EditOperation)
  ).state;
  // One section far down named, for type-ahead to find.
  s = applyOperations(s, [{ type: 'node.rename', owner, nodeId: sections[200], name: 'Zebra crossing' } as EditOperation]).state;
  const paragraphs = sections.map((id) => (s.pages[pageId].nodes[id] as { children: string[] }).children[0]);
  return { state: s, pageId, sections, paragraphs };
}

describe.skipIf(!browserInstalled)('Layers on a long page (#3889)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const long = longPage();
  const project = JSON.stringify(long.state).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8">${STYLE}<body><div id="root"></div><script>${BRIDGE}window.__project = ${project}; window.__page = ${JSON.stringify(long.pageId)};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('.layers-tree [role="treeitem"][data-owner^="page:"]').first().waitFor();
  });
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const row = (nodeId: string) => page.locator(`.layers-tree [role="treeitem"][data-node="${nodeId}"]`);
  /** How many rows are in the page, of the tree's. */
  const drawn = () => page.evaluate<number>(`document.querySelectorAll('.layers-tree [role="treeitem"]').length`);
  const focused = () => page.evaluate<string | null>(`document.activeElement?.closest('[role="treeitem"]')?.dataset.node ?? null`);
  const selected = () => page.evaluate<string | null>(`window.store.getState().selection?.nodeId ?? null`);
  /** Whether a row sits inside the tree's view. */
  const inView = (nodeId: string) =>
    page.evaluate<boolean>(`(() => {
      const r = document.querySelector('.layers-tree [data-node="${nodeId}"]');
      if (!r) return false;
      const box = document.querySelector('.layers-tree').getBoundingClientRect();
      const b = r.getBoundingClientRect();
      return b.top >= box.top - 1 && b.bottom <= box.bottom + 1;
    })()`);
  /** At most this many rows are drawn: a view of about 13, the rows past each edge, and a few kept. */
  const BOUND = 60;

  it('draws only the rows near the view, and keeps the scroller as tall as the whole tree', async () => {
    expect(await drawn()).toBeLessThanOrEqual(BOUND);
    expect(await row(long.sections[0]).count()).toBe(1);
    expect(await row(long.sections[SECTIONS - 1]).count()).toBe(0);
    // Each section is a row, so the scroller is about as tall as all of them.
    const height = await page.evaluate<number>(`document.querySelector('.layers-tree').scrollHeight`);
    expect(height).toBeGreaterThan(SECTIONS * 20);
    // Scrolled to the middle and to the end, still only the rows there.
    for (const to of [height / 2, height]) {
      await page.evaluate(`document.querySelector('.layers-tree').scrollTop = ${to}`);
      await expect.poll(() => row(long.sections[0]).count()).toBe(0);
      expect(await drawn()).toBeLessThanOrEqual(BOUND);
    }
    await expect.poll(() => row(long.sections[SECTIONS - 1]).count()).toBe(1);
    // The rows keep their place in the tree for assistive tech: level, and position among all the sections.
    const last = row(long.sections[SECTIONS - 1]);
    expect([await last.getAttribute('aria-level'), await last.getAttribute('aria-posinset'), await last.getAttribute('aria-setsize')]).toEqual(['1', String(SECTIONS), String(SECTIONS)]);
  });

  it('moves along every row with the keyboard, drawn or not, keeping one tab stop and the rows bounded', async () => {
    await row(long.sections[0]).locator('.layer-name').click();
    expect(await row(long.sections[SECTIONS - 1]).count()).toBe(0);
    // End: the last section, never drawn before, is focused and selected.
    await page.keyboard.press('End');
    await expect.poll(focused).toBe(long.sections[SECTIONS - 1]);
    expect(await selected()).toBe(long.sections[SECTIONS - 1]);
    expect(await inView(long.sections[SECTIONS - 1])).toBe(true);
    expect(await drawn()).toBeLessThanOrEqual(BOUND);
    await page.keyboard.press('Home');
    await expect.poll(focused).toBe(long.sections[0]);
    // Down, past the rows drawn at first: each step lands on the next section.
    for (let i = 1; i <= 40; i++) await page.keyboard.press('ArrowDown');
    await expect.poll(focused).toBe(long.sections[40]);
    expect(await selected()).toBe(long.sections[40]);
    expect(await inView(long.sections[40])).toBe(true);
    expect(await drawn()).toBeLessThanOrEqual(BOUND);
    expect(await page.evaluate<number>(`[...document.querySelectorAll('.layers-tree [role="treeitem"]')].filter((r) => r.tabIndex === 0).length`)).toBe(1);
    // Focus alone (Ctrl+↓), then back up: the selection stays until a plain arrow moves it.
    await page.keyboard.press('Control+ArrowDown');
    await expect.poll(focused).toBe(long.sections[41]);
    expect(await selected()).toBe(long.sections[40]);
    // Right opens the section, Right again goes into it, Left back out to it.
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => row(long.sections[41]).getAttribute('aria-expanded')).toBe('true');
    await page.keyboard.press('ArrowRight');
    await expect.poll(focused).toBe(long.paragraphs[41]);
    expect(await row(long.paragraphs[41]).getAttribute('aria-level')).toBe('2');
    await page.keyboard.press('ArrowLeft');
    await expect.poll(focused).toBe(long.sections[41]);
  });

  it('goes back up to a parent no longer drawn, and finds a far row by its name', async () => {
    await row(long.sections[0]).locator('.layer-name').click();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect.poll(focused).toBe(long.paragraphs[0]);
    // The view scrolled far away, with focus left on the paragraph (kept drawn, its section not).
    await page.evaluate(`document.querySelector('.layers-tree').scrollTop = 4000`);
    await expect.poll(() => row(long.sections[0]).count()).toBe(0);
    expect(await row(long.paragraphs[0]).count()).toBe(1);
    await page.keyboard.press('ArrowLeft');
    await expect.poll(focused).toBe(long.sections[0]);
    expect(await selected()).toBe(long.sections[0]);
    expect(await inView(long.sections[0])).toBe(true);
    // Typing a name jumps to the row, though it was not drawn.
    expect(await row(long.sections[200]).count()).toBe(0);
    await page.keyboard.type('zeb');
    await expect.poll(focused).toBe(long.sections[200]);
    expect(await selected()).toBe(long.sections[200]);
    expect(await drawn()).toBeLessThanOrEqual(BOUND);
  });

  it('opens the branches around a selection made elsewhere and scrolls its row into view, leaving focus where it is', async () => {
    const target = long.paragraphs[180];
    expect(await row(target).count()).toBe(0);
    await page.evaluate(`window.store.setState({ selection: { owner: { kind: 'page', id: ${JSON.stringify(long.pageId)} }, instancePath: [], nodeId: ${JSON.stringify(target)} } })`);
    await expect.poll(() => inView(target)).toBe(true);
    expect(await row(long.sections[180]).getAttribute('aria-expanded')).toBe('true');
    expect(await row(target).getAttribute('aria-selected')).toBe('true');
    expect(await focused()).toBeNull();
    expect(await drawn()).toBeLessThanOrEqual(BOUND);
  });
});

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
import { applyOperations } from '@pipeline/apply';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://layers-window.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { LayersPanel } from ${renderer('panels/LayersPanel')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { moveLayers } from ${renderer('lib/actions')};`,
  "import { applyOperations } from '@pipeline/apply';",
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'layers', layersView: 'layers', pageId: window.__page, snapshot: { state, revision: 1, workspaceKey: 'w1' }, selection: null }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', { className: 'side-panel-view' }, h(LayersPanel))));",
  'window.store = useStore;',
  // ⇧⌘↑ and ⇧⌘↓ (the editor's own keys, not drawn here) and the menus' Move up and down.
  'window.moveLayers = moveLayers;',
  'window.applyOps = applyOperations;',
  // Main's side of an edit: the change applied, and the project's new copy drawn before the reply comes, or the reply
  // first when `window.copyLast`. The two take separate ways, in either order: the second waits for `window.release()`.
  "window.__bridge = { 'project.apply': async (batch) => { const s = useStore.getState().snapshot; const revision = s.revision + 1; const copy = () => useStore.setState({ snapshot: { ...s, state: applyOperations(s.state, batch.operations).state, revision } }); const held = new Promise((r) => (window.release = r)); if (window.copyLast) void held.then(copy); else { copy(); await held; } return { ok: true, revision, results: [], changed: ['page'] }; } };"
].join('\n');

/** The preload bridge: every call answers nothing, but those the page answers itself (`window.__bridge`, by path). */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (window.__bridge && window.__bridge[path] ? window.__bridge[path](...args) : any(''))
  });
  window.builder = any('');
`;

/** The panel's stylesheets are left out of the bundle: the tree gets a view of its own, so it scrolls. The browser's own
 *  scroll anchoring is off, so the list's own is what holds a row in view. */
const STYLE = `<style>.layers-tree { height: 400px; overflow-y: auto; overflow-anchor: none; } .list { display: flex; flex-direction: column; gap: 1px; } .list-item { position: relative; display: flex; align-items: center; min-height: 30px; } svg { width: 16px; height: 16px; }</style>`;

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
        name: 'layers-window',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('Layers did not bundle');
  return chunk.code;
}

/** Sections on a page of their own, each a stack holding one paragraph: 240 sections make 480 layers. The last also
 *  holds a long run of paragraphs, a branch far longer than the view. */
const SECTIONS = 240;
const DEEP = 60;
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
    sections.map(
      (parentId, i) => ({ type: 'node.insert', owner, parentId, index: 0, primitive: 'paragraph', text: `Paragraph ${i}` }) as EditOperation
    )
  ).state;
  const last = sections[SECTIONS - 1];
  s = applyOperations(
    s,
    Array.from(
      { length: DEEP },
      (_, i) => ({ type: 'node.insert', owner, parentId: last, index: i + 1, primitive: 'paragraph', text: `Deep ${i}` }) as EditOperation
    )
  ).state;
  // One section far down named, for type-ahead to find.
  s = applyOperations(s, [{ type: 'node.rename', owner, nodeId: sections[200], name: 'Zebra crossing' } as EditOperation]).state;
  const paragraphs = sections.map((id) => (s.pages[pageId].nodes[id] as { children: string[] }).children[0]);
  const deep = (s.pages[pageId].nodes[last] as { children: string[] }).children;
  // The same page with sections added above all the others, as a live edit would.
  const prepended = applyOperations(
    s,
    Array.from({ length: 20 }, () => ({ type: 'node.insert', owner, parentId: null, index: 0, primitive: 'stack' }) as EditOperation)
  ).state;
  return { state: s, pageId, sections, paragraphs, deep, prepended };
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
    // React's warnings (two rows with one key, an update in the wrong phase) fail the test too.
    page.on('console', (m) => void (m.type() === 'error' && errors.push(m.text())));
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
  /** A check of what the page shows once it has caught up: a loaded CI machine can take more than a second to draw the
   *  rows a scroll brings. */
  const settles = <T>(fn: () => T | Promise<T>) => expect.poll(fn, { timeout: 10_000 });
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
      await settles(() => row(long.sections[0]).count()).toBe(0);
      expect(await drawn()).toBeLessThanOrEqual(BOUND);
    }
    await settles(() => row(long.sections[SECTIONS - 1]).count()).toBe(1);
    // The rows keep their place in the tree for assistive tech: level, and position among all the sections.
    const last = row(long.sections[SECTIONS - 1]);
    expect([
      await last.getAttribute('aria-level'),
      await last.getAttribute('aria-posinset'),
      await last.getAttribute('aria-setsize')
    ]).toEqual(['1', String(SECTIONS), String(SECTIONS)]);
  });

  it('moves along every row with the keyboard, drawn or not, keeping one tab stop and the rows bounded', async () => {
    await row(long.sections[0]).locator('.layer-name').click();
    expect(await row(long.sections[SECTIONS - 1]).count()).toBe(0);
    // End: the last section, never drawn before, is focused and selected.
    await page.keyboard.press('End');
    await settles(focused).toBe(long.sections[SECTIONS - 1]);
    expect(await selected()).toBe(long.sections[SECTIONS - 1]);
    expect(await inView(long.sections[SECTIONS - 1])).toBe(true);
    expect(await drawn()).toBeLessThanOrEqual(BOUND);
    await page.keyboard.press('Home');
    await settles(focused).toBe(long.sections[0]);
    // The row focused is the tree's one tab stop.
    expect(await page.evaluate<number>(`document.activeElement.tabIndex`)).toBe(0);
    // Down, past the rows drawn at first: each step lands on the next section.
    for (let i = 1; i <= 40; i++) await page.keyboard.press('ArrowDown');
    await settles(focused).toBe(long.sections[40]);
    expect(await selected()).toBe(long.sections[40]);
    expect(await inView(long.sections[40])).toBe(true);
    expect(await drawn()).toBeLessThanOrEqual(BOUND);
    expect(
      await page.evaluate<number>(`[...document.querySelectorAll('.layers-tree [role="treeitem"]')].filter((r) => r.tabIndex === 0).length`)
    ).toBe(1);
    // Focus alone (Ctrl+↓), then back up: the selection stays until a plain arrow moves it.
    await page.keyboard.press('Control+ArrowDown');
    await settles(focused).toBe(long.sections[41]);
    expect(await selected()).toBe(long.sections[40]);
    // Right opens the section, Right again goes into it, Left back out to it.
    await page.keyboard.press('ArrowRight');
    await settles(() => row(long.sections[41]).getAttribute('aria-expanded')).toBe('true');
    await page.keyboard.press('ArrowRight');
    await settles(focused).toBe(long.paragraphs[41]);
    expect(await row(long.paragraphs[41]).getAttribute('aria-level')).toBe('2');
    await page.keyboard.press('ArrowLeft');
    await settles(focused).toBe(long.sections[41]);
  });

  it('goes back up to a parent out of view, and finds a far row by its name', async () => {
    await row(long.sections[0]).locator('.layer-name').click();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await settles(focused).toBe(long.paragraphs[0]);
    // The view scrolled far away, with focus left on the paragraph: it stays drawn, and so does its section, the row it
    // sits in, though neither is in view; the sections after it are not.
    await page.evaluate(`document.querySelector('.layers-tree').scrollTop = 4000`);
    await settles(() => row(long.sections[1]).count()).toBe(0);
    expect(await row(long.paragraphs[0]).count()).toBe(1);
    expect(await row(long.sections[0]).count()).toBe(1);
    expect(await inView(long.sections[0])).toBe(false);
    await page.keyboard.press('ArrowLeft');
    await settles(focused).toBe(long.sections[0]);
    expect(await selected()).toBe(long.sections[0]);
    expect(await inView(long.sections[0])).toBe(true);
    // Typing a name jumps to the row, though it was not drawn.
    expect(await row(long.sections[200]).count()).toBe(0);
    await page.keyboard.type('zeb');
    await settles(focused).toBe(long.sections[200]);
    expect(await selected()).toBe(long.sections[200]);
    expect(await drawn()).toBeLessThanOrEqual(BOUND);
  });

  it('schedules no row release when focus moves between controls outside Layers', async () => {
    // No row has held focus. A delayed release here can cause a Layers commit during the next keystroke.
    const result = await page.evaluate(`(() => {
      const a = document.createElement('input');
      const b = document.createElement('textarea');
      document.body.append(a, b);
      const schedule = window.setTimeout;
      let calls = 0;
      window.setTimeout = (...args) => {
        calls++;
        return schedule(...args);
      };
      try {
        a.focus();
        const first = document.activeElement === a;
        b.focus();
        return { first, second: document.activeElement === b, calls };
      } finally {
        window.setTimeout = schedule;
      }
    })()`);
    expect(result).toEqual({ first: true, second: true, calls: 0 });
  });

  it('keeps the row with keyboard focus drawn wherever the tree scrolls, and the row a menu was opened from', async () => {
    const focusRow = (nodeId: string) => page.evaluate(`document.querySelector('.layers-tree [data-node="${nodeId}"]').focus()`);
    const scrollTo = (top: number) => page.evaluate(`document.querySelector('.layers-tree').scrollTop = ${top}`);
    await focusRow(long.sections[3]);
    expect(await selected()).toBeNull();
    await scrollTo(5000);
    await settles(() => row(long.sections[0]).count()).toBe(0);
    expect(await row(long.sections[3]).count()).toBe(1);
    expect(await focused()).toBe(long.sections[3]);
    // Focus gone elsewhere (not into a menu) lets the row go.
    await page.evaluate(`(() => { const b = document.createElement('button'); document.body.appendChild(b); b.focus(); })()`);
    await settles(() => row(long.sections[3]).count()).toBe(0);
    // Focus left to the page itself lets the row go too.
    await scrollTo(0);
    await row(long.sections[5]).waitFor();
    await focusRow(long.sections[5]);
    await page.evaluate(`document.activeElement.blur()`);
    expect(await page.evaluate<boolean>(`document.activeElement === document.body`)).toBe(true);
    await scrollTo(6000);
    await settles(() => row(long.sections[0]).count()).toBe(0);
    await settles(() => row(long.sections[5]).count()).toBe(0);
    // And focus stays where it was left, the view where it was scrolled to.
    expect(await focused()).toBeNull();
    expect(await page.evaluate<number>(`document.querySelector('.layers-tree').scrollTop`)).toBeGreaterThan(5000);
    // Sections selected together, the menu opened from one that is not the selection's primary row, the tree scrolled
    // away: that row stays drawn (only focus holds it), and closing the menu brings focus back to it.
    await scrollTo(0);
    await row(long.sections[3]).waitFor();
    await row(long.sections[0]).locator('.layer-name').click();
    await row(long.sections[3])
      .locator('.layer-name')
      .click({ modifiers: ['Shift'] });
    await settles(() => page.evaluate<number>(`document.querySelectorAll('.layers-tree [aria-selected="true"]').length`)).toBe(4);
    const primary = await selected();
    const other = [long.sections[1], long.sections[2]].find((n) => n !== primary)!;
    // Past the panel's scroll of a new selection into view (60 ms after it), which would undo the scroll below.
    await page.waitForTimeout(150);
    // Its menu opened where the pointer is (Shift+F10's, beside the row, keeps the row in view itself).
    await focusRow(other);
    await row(other).locator('.layer-name').click({ button: 'right' });
    await page.locator('[role="menu"]').first().waitFor();
    expect(await selected()).toBe(primary);
    await scrollTo(6000);
    await settles(() => row(long.sections[6]).count()).toBe(0);
    expect(await row(other).count()).toBe(1);
    expect(await page.evaluate<boolean>(`!!document.activeElement?.closest('[role="menu"]')`)).toBe(true);
    await page.keyboard.press('Escape');
    await settles(focused).toBe(other);
  });

  it('draws the rows a far row sits inside, above it, though they are out of view', async () => {
    const target = long.deep[50];
    await page.evaluate(
      `window.store.setState({ selection: { owner: { kind: 'page', id: ${JSON.stringify(long.pageId)} }, instancePath: [], nodeId: ${JSON.stringify(target)} } })`
    );
    await settles(() => inView(target)).toBe(true);
    // The branch's first rows are far above the view, and not drawn; its section's row is, just before them.
    expect(await row(long.deep[0]).count()).toBe(0);
    expect(await inView(long.sections[SECTIONS - 1])).toBe(false);
    const order = await page.evaluate<string[]>(
      `[...document.querySelectorAll('.layers-tree [role="treeitem"]')].map((r) => r.dataset.node)`
    );
    expect(order.indexOf(long.sections[SECTIONS - 1])).toBeGreaterThanOrEqual(0);
    expect(order.indexOf(long.sections[SECTIONS - 1])).toBeLessThan(order.indexOf(target));
    expect(await drawn()).toBeLessThanOrEqual(BOUND);
  });

  it('keeps the rows in view where they are when rows are added above them', async () => {
    await page.evaluate(`document.querySelector('.layers-tree').scrollTop = 3000`);
    await settles(() => row(long.sections[0]).count()).toBe(0);
    const at = () =>
      page.evaluate<{ node: string; top: number }>(`(() => {
        const box = document.querySelector('.layers-tree').getBoundingClientRect();
        const r = [...document.querySelectorAll('.layers-tree [role="treeitem"]')].find((x) => x.getBoundingClientRect().top >= box.top);
        return { node: r.dataset.node, top: r.getBoundingClientRect().top - box.top };
      })()`);
    const before = await at();
    await page.evaluate(
      `window.store.setState({ snapshot: { state: ${JSON.stringify(long.prepended).replace(/</g, '\\u003c')}, revision: 2, workspaceKey: 'w1' } })`
    );
    await settles(() =>
      page.evaluate<number>(`document.querySelectorAll('.layers-tree [role="treeitem"][aria-setsize="${SECTIONS + 20}"]').length`)
    ).toBeGreaterThan(0);
    const after = await page.evaluate<number | null>(`(() => {
      const r = document.querySelector('.layers-tree [data-node="${before.node}"]');
      return r ? r.getBoundingClientRect().top - document.querySelector('.layers-tree').getBoundingClientRect().top : null;
    })()`);
    expect(after).not.toBeNull();
    expect(Math.abs(after! - before.top)).toBeLessThanOrEqual(2);
  });

  it('keeps the rows in view where they are when a row far above them moves far below', async () => {
    const tree = `document.querySelector('.layers-tree')`;
    const top = (nodeId: string) =>
      page.evaluate<number | null>(`(() => {
        const r = document.querySelector('.layers-tree [data-node="${nodeId}"]');
        return r ? r.getBoundingClientRect().top - ${tree}.getBoundingClientRect().top : null;
      })()`);
    // The first section selected, its row drawn wherever the tree scrolls; focus in the tree, so the view stays.
    await row(long.sections[3]).locator('.layer-name').click();
    await page.evaluate(
      `window.store.setState({ selection: { owner: { kind: 'page', id: ${JSON.stringify(long.pageId)} }, instancePath: [], nodeId: ${JSON.stringify(long.sections[0])} } })`
    );
    await page.evaluate(`${tree}.scrollTop = 3000`);
    await settles(() => row(long.sections[1]).count()).toBe(0);
    expect(await row(long.sections[0]).count()).toBe(1);
    const first = await page.evaluate<string>(`(() => {
      const box = ${tree}.getBoundingClientRect();
      return [...document.querySelectorAll('.layers-tree [role="treeitem"]')].find((x) => x.getBoundingClientRect().top >= box.top).dataset.node;
    })()`);
    const before = (await top(first))!;
    // A live edit (the AI's, say) takes it to the end of the page: out of sight before and after, though drawn.
    await page.evaluate(`(() => {
      const s = window.store.getState().snapshot;
      const owner = { kind: 'page', id: ${JSON.stringify(long.pageId)} };
      const moved = window.applyOps(s.state, [{ type: 'node.move', owner, nodeId: ${JSON.stringify(long.sections[0])}, parentId: null, index: ${SECTIONS - 1} }]);
      window.store.setState({ snapshot: { ...s, state: moved.state, revision: s.revision + 1 } });
    })()`);
    await settles(() => row(long.sections[0]).getAttribute('aria-posinset')).toBe(String(SECTIONS));
    expect(await top(long.sections[0])).toBeGreaterThan(await page.evaluate<number>(`${tree}.clientHeight`));
    const after = await top(first);
    expect(after).not.toBeNull();
    expect(Math.abs(after! - before)).toBeLessThanOrEqual(2);
  });

  it('keeps a row moved up or down in view with the row it moves towards, and the view still while it is (#4169)', async () => {
    // Room below the tree for a row's menu opened at its bottom.
    await page.setViewportSize({ width: 1280, height: 1200 });
    const tree = `document.querySelector('.layers-tree')`;
    const scrollTop = () => page.evaluate<number>(`${tree}.scrollTop`);
    const order = () => page.evaluate<string[]>(`window.store.getState().snapshot.state.pages[${JSON.stringify(long.pageId)}].rootIds`);
    /** The rows wholly in the tree's view, top to bottom. */
    const shown = () =>
      page.evaluate<string[]>(`(() => {
        const t = ${tree};
        const top = t.getBoundingClientRect().top + t.clientTop;
        const bottom = top + t.clientHeight;
        return [...document.querySelectorAll('.layers-tree [role="treeitem"]')]
          .filter((r) => { const b = r.getBoundingClientRect(); return b.height > 0 && b.top >= top - 0.5 && b.bottom <= bottom + 0.5; })
          .map((r) => r.dataset.node);
      })()`);
    const frames = () => page.evaluate(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))`);
    const scrollTo = async (top: number) => {
      await page.evaluate(`${tree}.scrollTop = ${top}`);
      await settles(async () => (await shown()).length).toBeGreaterThan(10);
      await frames();
    };
    const pick = async (nodeId: string, shift = false) => {
      await row(nodeId)
        .locator('.layer-name')
        .click(shift ? { modifiers: ['Shift'] } : {});
      await settles(selected).toBe(nodeId);
      await settles(focused).toBe(nodeId);
      // Past the panel's scroll of a new selection into view (60 ms after it), which a move must not need.
      await page.waitForTimeout(150);
    };
    let copyLast = false;
    const posinset = (id: string) => row(id).getAttribute('aria-posinset');
    const replied = () => page.evaluate<number | null>(`window.store.getState().showMoved?.revision ?? null`);
    /**
     * Move the selection one place (`by`: as ⇧⌘↑ / ⇧⌘↓ does, unless given), in the order the test is in: the tree
     * shows the move before the reply comes, or the reply comes before the tree has the move. Then wait for both.
     */
    const move = async (dir: -1 | 1, by?: () => Promise<unknown>) => {
      const id = (await selected())!;
      const to = (await order()).indexOf(id) + dir;
      const revision = (await page.evaluate<number>(`window.store.getState().snapshot.revision`)) + 1;
      const was = await posinset(id);
      await (by ? by() : page.evaluate(`void window.moveLayers(${dir})`));
      if (copyLast) {
        await settles(replied).toBe(revision);
        expect(await posinset(id)).toBe(was);
      } else {
        await settles(() => posinset(id)).toBe(String(to + 1));
        expect(await replied()).not.toBe(revision);
      }
      await page.evaluate(`window.release()`);
      await settles(() => posinset(id)).toBe(String(to + 1));
      await settles(replied).toBe(revision);
      await frames();
      return { id, to };
    };
    /** The moved row and the one beside it on the side it went are wholly in view. */
    const followed = async ({ id, to }: { id: string; to: number }, dir: -1 | 1) => {
      const beside = (await order())[to + dir];
      await settles(async () => {
        const now = await shown();
        return now.includes(id) && now.includes(beside);
      }).toBe(true);
    };
    const fromMenu = (nodeId: string, item: string) => async () => {
      await row(nodeId).locator('.layer-name').click({ button: 'right' });
      await page.locator('[role="menuitem"]', { hasText: item }).first().click();
      await settles(() => page.locator('[role="menu"]').count()).toBe(0);
    };

    for (const last of [false, true]) {
      copyLast = last;
      await page.evaluate(`window.copyLast = ${last}`);
      // Up from near the top of the view, press after press, then once from the row's menu.
      await scrollTo(last ? 5000 : 3000);
      const top = (await shown())[1];
      await pick(top);
      for (let i = 0; i < 4; i++) await followed(await move(-1), -1);
      expect(await focused()).toBe(top);
      await followed(await move(-1, fromMenu(top, 'Move up')), -1);
      await settles(focused).toBe(top);
      // Down from near the bottom, the same.
      const near = await shown();
      const bottom = near[near.length - 2];
      await pick(bottom);
      for (let i = 0; i < 4; i++) await followed(await move(1), 1);
      await followed(await move(1, fromMenu(bottom, 'Move down')), 1);
    }

    // A move that leaves the row in view, with room on the side it goes, leaves the view where it is: from the middle,
    // and from the first row in view, which rows then pass.
    await scrollTo(4000);
    const view = await shown();
    await pick(view[Math.floor(view.length / 2)]);
    const still = await scrollTop();
    for (const dir of [-1, 1, 1] as const) {
      await move(dir);
      expect(await scrollTop()).toBe(still);
    }
    const first = (await shown())[0];
    await page.evaluate(
      `${tree}.scrollTop += document.querySelector('.layers-tree [data-node="${first}"]').getBoundingClientRect().top - ${tree}.getBoundingClientRect().top - ${tree}.clientTop`
    );
    await frames();
    await pick(first);
    const aligned = await scrollTop();
    for (let i = 0; i < 2; i++) {
      await followed(await move(1), 1);
      expect(await scrollTop()).toBe(aligned);
    }

    // Two moved down together, the first open and its own row the first in view: the row they pass, in view, goes above
    // them, and the view stays.
    await scrollTo(3000);
    const pair = await shown();
    const [open, primary] = [pair[2], pair[3]];
    await pick(open);
    await page.keyboard.press('ArrowRight');
    await settles(() => row(open).getAttribute('aria-expanded')).toBe('true');
    const inside = long.paragraphs[long.sections.indexOf(open)];
    await pick(primary, true);
    await settles(() => page.evaluate<number>(`document.querySelectorAll('.layers-tree [aria-selected="true"]').length`)).toBe(2);
    await page.evaluate(
      `${tree}.scrollTop += document.querySelector('.layers-tree [data-node="${inside}"]').getBoundingClientRect().top - ${tree}.getBoundingClientRect().top - ${tree}.clientTop`
    );
    await frames();
    expect((await shown())[0]).toBe(inside);
    const held = await scrollTop();
    await followed(await move(1), 1);
    expect(await scrollTop()).toBe(held);

    // Several moved together, the primary row leading: it is followed up, then down.
    await scrollTo(2000);
    const upper = await shown();
    await pick(upper[3]);
    await pick(upper[1], true);
    const count = () => page.evaluate<number>(`document.querySelectorAll('.layers-tree [aria-selected="true"]').length`);
    await settles(count).toBe(3);
    for (let i = 0; i < 4; i++) await followed(await move(-1), -1);
    const lower = await shown();
    await pick(lower[lower.length - 4]);
    await pick(lower[lower.length - 2], true);
    await settles(count).toBe(3);
    for (let i = 0; i < 4; i++) await followed(await move(1), 1);
  });

  /** The rows showing where dragged layers would land. */
  const aimed = () =>
    page.evaluate<Array<string | null>>(
      `[...document.querySelectorAll('.layers-tree :is(.drop-before, .drop-after, .drop-inside)')].map((r) => r.getAttribute('data-node'))`
    );
  const order = () => page.evaluate<string[]>(`window.store.getState().snapshot.state.pages[window.__page].rootIds`);
  /** Pick a row up with the mouse (a native drag), and carry it to the next row up. */
  const pickUp = async (id: string, over: string) => {
    const from = (await row(id).boundingBox())!;
    const to = (await row(over).boundingBox())!;
    await page.mouse.move(from.x + 80, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 80, to.y + to.height / 2, { steps: 4 });
    return from.x + 80;
  };
  /** One move, so one update of the drag, near the top of a row: before it. */
  const onto = async (id: string, x: number) => {
    const b = (await row(id).boundingBox())!;
    await page.mouse.move(x, b.y + 3);
  };

  it('shows the drop line on the first update over a row, and takes a drop released then (#4167)', async () => {
    const [a, b, c] = [long.sections[5], long.sections[3], long.sections[1]];
    const x = await pickUp(a, long.sections[4]);
    // A tree scrolling under the pointer brings a new row to each update of the drag: that first one is told of.
    await onto(b, x);
    expect(await aimed()).toEqual([b]);
    await onto(c, x);
    expect(await aimed()).toEqual([c]);
    await page.mouse.up();
    await settles(async () => (await order()).indexOf(a)).toBe(1);
    await page.evaluate('window.release()');
  });

  /** A drag of `id` onto `over` with one update, its dragenter, and a release `below` px down from the row's top, all
   *  before the panel draws again. Whether the dragenter was accepted. */
  const enterAndDrop = (id: string, over: string, below: number) =>
    page.evaluate<boolean>(`(() => {
      const row = (node) => document.querySelector('.layers-tree [role="treeitem"][data-node="' + node + '"]');
      const [from, to] = [row(${JSON.stringify(id)}), row(${JSON.stringify(over)})];
      const dataTransfer = new DataTransfer();
      const at = (el, type, dy) => {
        const r = el.getBoundingClientRect();
        const e = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: r.x + 80, clientY: r.y + dy });
        el.dispatchEvent(e);
        return e.defaultPrevented;
      };
      at(from, 'dragstart', 3);
      const accepted = at(to, 'dragenter', 3);
      at(to, 'drop', ${below});
      at(from, 'dragend', 3);
      return accepted;
    })()`);

  it('accepts a drop on dragenter alone, released before the line is drawn (#4167)', async () => {
    const [a, c] = [long.sections[5], long.sections[1]];
    expect(await enterAndDrop(a, c, 3)).toBe(true);
    await settles(async () => (await order()).indexOf(a)).toBe(1);
    await page.evaluate('window.release()');
  });

  it('moves nothing on a release outside the tree that still reaches the row last told of (#4167)', async () => {
    const before = await order();
    // Released below the tree itself, on the element the browser last told of: no update said the drag had left it.
    expect(await enterAndDrop(long.sections[5], long.sections[1], 600)).toBe(true);
    expect(await order()).toEqual(before);
    expect(await aimed()).toEqual([]);
  });

  it('scrolls under a layer held at the tree’s top edge, to drop it on rows not drawn when the drag began (#4167)', async () => {
    const scrollTop = () => page.evaluate<number>(`document.querySelector('.layers-tree').scrollTop`);
    // Far enough down that the first sections are not drawn, near enough that the way back is quick.
    await page.evaluate(`document.querySelector('.layers-tree').scrollTop = 1500`);
    await settles(() => row(long.sections[0]).count()).toBe(0);
    const tree = (await page.locator('.layers-tree').boundingBox())!;
    const [moved, above] = [long.sections[55], long.sections[54]];
    await settles(() => inView(moved)).toBe(true);
    const x = await pickUp(moved, above);
    let step = 0;
    let linedOnTheWay = 0;
    await settles(async () => {
      // Held there, as the system's own repeated updates would have it. Chromium does the scrolling.
      await page.mouse.move(x + (step++ % 2), tree.y + 3);
      const top = await scrollTop();
      if (top > 0 && (await aimed()).length) linedOnTheWay++;
      return top;
    }).toBe(0);
    expect(linedOnTheWay).toBeGreaterThan(0);
    await settles(() => row(long.sections[0]).count()).toBe(1);
    await onto(long.sections[0], x);
    expect(await aimed()).toEqual([long.sections[0]]);
    await page.mouse.up();
    await settles(async () => (await order())[0]).toBe(moved);
    await page.evaluate('window.release()');
  });

  it('follows a scroll under a pointer held still, and drops where the line shows (#4167)', async () => {
    const left = () =>
      page.evaluate<number>(`((t) => Math.ceil(t.scrollHeight - t.clientHeight - t.scrollTop))(document.querySelector('.layers-tree'))`);
    // Near the end, far enough up that the last sections are not drawn.
    await page.evaluate(`((t) => (t.scrollTop = t.scrollHeight - t.clientHeight - 700))(document.querySelector('.layers-tree'))`);
    const last = long.sections[SECTIONS - 1];
    await settles(() => row(long.sections[SECTIONS - 28]).count()).toBe(1);
    expect(await row(last).count()).toBe(0);
    const tree = (await page.locator('.layers-tree').boundingBox())!;
    const [moved, above] = [long.sections[SECTIONS - 28], long.sections[SECTIONS - 29]];
    await settles(() => inView(moved)).toBe(true);
    // The element the browser last told of the drag, for a release that comes with no further update.
    await page.evaluate(
      `for (const type of ['dragenter', 'dragover']) window.addEventListener(type, (e) => { if (e.isTrusted) { window.told = e.target; window.data = e.dataTransfer; } }, true)`
    );
    const x = await pickUp(moved, above);
    const y = tree.y + tree.height - 3;
    await page.mouse.move(x, y);
    // Not a move more: Chromium scrolls on its own.
    await settles(left).toBeLessThanOrEqual(0);
    await settles(aimed).toEqual([last]);
    expect(await page.evaluate<boolean>(`window.told.closest?.('[data-node="${last}"]') == null`)).toBe(true);
    // Which of the row's places the held point names turns on the rows' heights: the drop must be the one shown.
    const shown = /drop-(after|inside)/.exec((await row(last).getAttribute('class'))!)?.[0];
    expect(shown).toBeDefined();
    const landed = () =>
      page.evaluate<string>(`(() => {
        const p = window.store.getState().snapshot.state.pages[window.__page];
        if (p.nodes[${JSON.stringify(last)}].children.includes(${JSON.stringify(moved)})) return 'drop-inside';
        return p.rootIds.at(-1) === ${JSON.stringify(moved)} ? 'drop-after' : 'elsewhere';
      })()`);
    await page.evaluate(
      `window.told.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: window.data, clientX: ${x}, clientY: ${y} }))`
    );
    await settles(landed).toBe(shown);
    await page.evaluate('window.release()');
    await page.mouse.up();
  });

  it('drops where the line showed when the release comes before a scroll has been followed (#4167)', async () => {
    const [moved, over, next] = [long.sections[8], long.sections[1], long.sections[4]];
    // One task: the drag told of one row, the tree scrolled under it, and the release at once, on the same element.
    await page.evaluate(`(() => {
      const row = (node) => document.querySelector('.layers-tree [role="treeitem"][data-node="' + node + '"]');
      const [from, to, then] = [row(${JSON.stringify(moved)}), row(${JSON.stringify(over)}), row(${JSON.stringify(next)})];
      const dataTransfer = new DataTransfer();
      const box = to.getBoundingClientRect();
      const at = { bubbles: true, cancelable: true, dataTransfer, clientX: box.x + 80, clientY: box.y + 3 };
      from.dispatchEvent(new DragEvent('dragstart', at));
      to.dispatchEvent(new DragEvent('dragenter', at));
      document.querySelector('.layers-tree').scrollTop += then.getBoundingClientRect().top - box.top;
      to.dispatchEvent(new DragEvent('drop', at));
      from.dispatchEvent(new DragEvent('dragend', at));
    })()`);
    // Before the row that showed the line, not the one scrolled under the pointer since.
    await settles(async () => (await order()).indexOf(moved)).toBe(1);
    await page.evaluate('window.release()');
  });

  it('opens the branches around a selection made elsewhere and scrolls its row into view, leaving focus where it is', async () => {
    const target = long.paragraphs[180];
    expect(await row(target).count()).toBe(0);
    // Focus is on a control outside the tree, and stays there.
    await page.evaluate(
      `(() => { const b = document.createElement('button'); b.id = 'outside'; b.textContent = 'Outside'; document.body.appendChild(b); b.focus(); })()`
    );
    await page.evaluate(
      `window.store.setState({ selection: { owner: { kind: 'page', id: ${JSON.stringify(long.pageId)} }, instancePath: [], nodeId: ${JSON.stringify(target)} } })`
    );
    await settles(() => inView(target)).toBe(true);
    expect(await row(long.sections[180]).getAttribute('aria-expanded')).toBe('true');
    expect(await row(target).getAttribute('aria-selected')).toBe('true');
    expect(await focused()).toBeNull();
    expect(await page.evaluate<string>(`document.activeElement.id`)).toBe('outside');
    expect(await drawn()).toBeLessThanOrEqual(BOUND);
  });
});

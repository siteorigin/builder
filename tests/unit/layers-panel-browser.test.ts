/**
 * Layers' rows in a real browser (#971): moving the selection renders only the rows it changes (the rows are
 * memoized and read only whether they are, or hold, the selection), and picking a row again still puts the tree's one
 * tab stop back on it, as it did when every row rendered again with each pick.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { refExists } from '@shared/model';
import { withManaged } from './fixtures/component-contract-designs';
import type { OwnerRef, ProjectState } from '@shared/types';
import type { InsertSpec } from '@shared/insert-search';
import { insertOps, insertRole } from '@shared/insert-at';
import { incomingOrder, insertDestination, SECTION_TOP } from '../../src/renderer/src/lib/insert-drop';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://layers-panel.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h, Profiler } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { LayersPanel } from ${renderer('panels/LayersPanel')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { inspectElement, openOutline } from ${renderer('lib/actions')};`,
  `import { insertTreeTarget, setInsertDragging } from ${renderer('lib/insert-drag')};`,
  `import { getOverlay } from ${renderer('store')};`,
  `import { Rail } from ${renderer('panels/Rail')};`,
  `import { LEFT_TABS } from ${renderer('panels/LeftTabs')};`,
  // The project, made here with the theme packs loaded (tests/unit/setup.ts), as a snapshot brings it.
  'const state = window.__project;',
  'window.log = { commits: 0 };',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'layers', layersView: 'layers', pageId: state.site.homePageId, snapshot: { state, revision: 1, workspaceKey: 'w1' }, selection: null }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Profiler, { id: 'layers', onRender: () => window.log.commits++ }, h('div', { className: 'side-panel-view' }, h(LayersPanel)))));",
  'window.home = state.site.homePageId;',
  'window.store = useStore;',
  'window.inspectElement = inspectElement;',
  'window.openOutline = openOutline;',
  // A tile dragged from Insert, as the canvas hands it to the tree (#4655). Its places are checked by the canvas's own
  // rules in the test, where the theme packs are loaded (see `checks`), and looked up here by list and index.
  'window.overlay = getOverlay;',
  'window.setInsertDragging = setInsertDragging;',
  'window.dragWith = (name, role, checks) => {',
  '  window.log.refreshed = 0;',
  "  const place = (at) => checks[JSON.stringify([at.parentId, at.slot ?? null, at.index ?? null])] ?? { refused: 'Not checked in this test.' };",
  "  window.drag = { name, role, owner: { kind: 'page', id: useStore.getState().pageId }, own: 0, place, refresh: () => window.log.refreshed++ };",
  '};',
  'window.aimAt = (x, y) => insertTreeTarget()?.aim({ x, y }, window.drag) ?? null;',
  'window.letGo = () => insertTreeTarget()?.clear();',
  "window.mountRail = () => createRoot(document.body.appendChild(document.createElement('div'))).render(h(Rail, { tabs: LEFT_TABS }));"
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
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
        name: 'layers-panel',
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

describe.skipIf(!browserInstalled)('Layers rows (#971)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  // A blog too, so a collection's layouts can be opened (#953).
  const state = applyOperations(createStarterState('business', 'Test Studio', false), [
    { type: 'collection.create', collectionId: 'posts', archiveTemplate: 'start' } as EditOperation
  ]).state;
  const project = JSON.stringify(state).replace(/</g, '\\u003c');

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
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('.layers-tree [role="treeitem"][data-owner^="page:"]').first().waitFor();
  });
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  /** The page's top-level rows (its sections), in order. */
  const sections = () => page.locator('.layers-tree [role="treeitem"][data-owner^="page:"][aria-level="1"]');
  /** The rows that are the tree's tab stop, by node, and the row keyboard focus is on. */
  const stops = () =>
    page.evaluate<{ stops: string[]; focused: string | null; selected: string[] }>(`({
      stops: [...document.querySelectorAll('.layers-tree [role="treeitem"]')].filter((r) => r.tabIndex === 0).map((r) => r.dataset.node ?? r.dataset.slot ?? '?'),
      focused: document.activeElement?.closest('[role="treeitem"]')?.dataset.node ?? null,
      selected: [...document.querySelectorAll('.layers-tree [role="treeitem"][aria-selected="true"]')].map((r) => r.dataset.node)
    })`);

  it('puts the tab stop back on a row picked again after focus moved away from it', async () => {
    const a = await sections().nth(0).getAttribute('data-node');
    const b = await sections().nth(1).getAttribute('data-node');
    expect(a && b).toBeTruthy();
    await sections().nth(0).locator('.layer-name').click();
    await page.keyboard.press('Enter');
    expect(await stops()).toEqual({ stops: [a], focused: a, selected: [a] });
    // Focus alone moves down (Ctrl+↓), taking the tab stop with it; the selection stays.
    await page.keyboard.press('Control+ArrowDown');
    const moved = await stops();
    expect(moved.selected).toEqual([a]);
    expect(moved.stops).toEqual([moved.focused]);
    expect(moved.focused).not.toBe(a);
    // A plain ↑ back onto the selected row picks it again: it is the one tab stop once more.
    await page.keyboard.press('ArrowUp');
    expect(await stops()).toEqual({ stops: [a], focused: a, selected: [a] });
  });

  it('names a section’s row by its heading, and renames it when the heading changes (#4171)', async () => {
    const row = sections().nth(0);
    const hero = await row.getAttribute('data-node');
    const heading = (words: string) =>
      page.evaluate(`(() => {
        const { snapshot } = window.store.getState();
        const state = structuredClone(snapshot.state);
        state.pages[state.site.homePageId].nodes['${hero}'].props.heading = ${JSON.stringify(words)};
        window.store.setState({ snapshot: { ...snapshot, state, revision: snapshot.revision + 1 } });
      })()`);
    await heading('Rooms that work as hard as the people living in them');
    await expect.poll(() => row.locator('.layer-name').textContent()).toBe('Split hero Rooms that work as hard as the people…');
    expect(await row.getAttribute('aria-label')).toMatch(/^Split hero: Rooms that work as hard as the people living in them/);
    await heading('');
    await expect.poll(() => row.locator('.layer-name').textContent()).toBe('Split hero');
    expect(await row.getAttribute('aria-label')).not.toContain('Rooms that work');
  });

  /** The head's switcher, by what it names; the page rows of its menu, with whether each is chosen. */
  const subject = () => page.locator('.panel-head .layers-subject');
  const switcherRows = () =>
    page.evaluate<Array<{ name: string; checked: string | null }>>(
      `[...document.querySelectorAll('[role="menu"] [role^="menuitem"]')].map((r) => ({ name: r.textContent.replace(/\\s+/g, ' ').trim(), checked: r.getAttribute('aria-checked') }))`
    );
  const store = (patch: string) => page.evaluate(`window.store.setState(${patch})`);
  const storeRead = <T>(expr: string) => page.evaluate<T>(`(() => { const s = window.store.getState(); return ${expr}; })()`);

  it('opens no chat from Edit with AI… on a row that went while its menu was open (#1585)', async () => {
    await store(`{ chatMode: 'ask', rightTab: 'inspect', aiOpen: false }`);
    const chat = () => storeRead<Array<string | boolean>>('[s.chatMode, s.aiOpen]');
    const item = page.locator('[role="menu"] [role="menuitem"]', { hasText: 'Edit with AI…' });
    const gone = await sections().nth(1).getAttribute('data-node');
    await sections().nth(1).locator('.layer-name').dispatchEvent('contextmenu');
    await item.waitFor();
    // As an AI run or a change on disk takes it away: a new snapshot without the section.
    await page.evaluate(`(() => {
      const { snapshot } = window.store.getState();
      const state = structuredClone(snapshot.state);
      const p = state.pages[state.site.homePageId];
      p.rootIds = p.rootIds.filter((x) => x !== '${gone}');
      delete p.nodes['${gone}'];
      window.store.setState({ snapshot: { ...snapshot, state, revision: 2 } });
    })()`);
    await item.click();
    expect(await chat()).toEqual(['ask', false]);
    // A row still there is edited.
    await sections().nth(0).locator('.layer-name').dispatchEvent('contextmenu');
    await item.click();
    expect(await chat()).toEqual(['edit', true]);
  });

  it('opens a right-clicked row’s menu where its keyboard menu opens, with Delete in view (#4157)', async () => {
    // A sidebar's width, as in the app, so there is room beside it for the menu, and its rows one line each however
    // long their names are. The menu is drawn with the app's own styles: its rows' height, and its height kept to the
    // window's, decide whether it fits beside the sidebar. Without its opening animation, which would move it while it
    // is measured.
    await page.addStyleTag({
      content:
        readFileSync(resolve('src/renderer/src/styles/tokens.css'), 'utf8') +
        readFileSync(resolve('src/renderer/src/styles/primitives.css'), 'utf8') +
        readFileSync(resolve('src/renderer/src/panels/LayersPanel.css'), 'utf8') +
        '.side-panel-view { width: 300px; } .layers-tree [role="treeitem"] { display: flex; height: 30px; } .grow { flex: 1 1 0; min-width: 0; } .ellipsis { overflow: hidden; white-space: nowrap; }' +
        // The menu's anchor placed as the app places it (styles/primitives.css), so the menu opens beside the row, as in
        // the app, rather than wherever an unplaced anchor puts it (over the row right-clicked, whose release picks an item).
        ' .menu-anchor { position: fixed; pointer-events: none; visibility: hidden; } * { animation: none !important; }'
    });
    const row = sections().nth(1);
    const menu = page.locator('[role="menu"]');
    const rect = () =>
      page.evaluate<{ left: number; top: number; deleteInView: boolean }>(`(() => {
        const m = document.querySelector('[role="menu"]').getBoundingClientRect();
        const del = [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find((r) => r.textContent.trim().startsWith('Delete'));
        const d = del?.getBoundingClientRect();
        return { left: m.left, top: m.top, deleteInView: !!d && d.top >= 0 && d.bottom <= innerHeight };
      })()`);
    // The row's own keyboard menu opens beside the sidebar, level with the row.
    await row.locator('.layer-name').click();
    await row.focus();
    await page.keyboard.press('Shift+F10');
    await menu.waitFor();
    const keyboard = await rect();
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    // A right-click opens the same menu in the same place, not at the pointer.
    await row.locator('.layer-name').click({ button: 'right' });
    await menu.waitFor();
    const pointer = await rect();
    expect(pointer.deleteInView).toBe(true);
    // Beside the sidebar, never over the rows it acts on.
    expect(pointer.left).toBeGreaterThanOrEqual(300);
    expect(pointer.top).toBeCloseTo(keyboard.top, 0);
    expect(pointer.left).toBeCloseTo(keyboard.left, 0);
    await page.keyboard.press('Escape');
  });

  it('offers no move or delete for layers selected together with a locked one (#2615)', async () => {
    const a = await sections().nth(0).getAttribute('data-node');
    const b = await sections().nth(1).getAttribute('data-node');
    const labels = async () => {
      await sections().nth(1).locator('.layer-name').dispatchEvent('contextmenu');
      await page.locator('[role="menu"] [role="menuitem"]', { hasText: 'Duplicate' }).waitFor();
      const out = await page.evaluate<string[]>(
        `[...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map((r) => r.textContent.replace(/\\s+/g, ' ').trim())`
      );
      await page.keyboard.press('Escape');
      await page.locator('[role="menu"]').waitFor({ state: 'detached' });
      // The commands' names, without the shortcut written after them.
      return out.flatMap((l) => /^(Move (up|down|within|into|to page)|Delete|Duplicate)/.exec(l)?.[0] ?? []);
    };
    const pick = `window.store.setState({ selection: { owner: { kind: 'page', id: window.home }, instancePath: [], nodeId: '${b}' }, layerSet: { owner: { kind: 'page', id: window.home }, ids: ['${a}', '${b}'], anchor: '${a}' } })`;
    await page.evaluate(pick);
    expect(await labels()).toEqual(expect.arrayContaining(['Move up', 'Move down', 'Delete', 'Duplicate']));
    // The first of the two locked; the menu is opened on the other.
    await page.evaluate(`(() => {
      const { snapshot } = window.store.getState();
      const state = structuredClone(snapshot.state);
      state.pages[window.home].nodes['${a}'].locked = true;
      window.store.setState({ snapshot: { ...snapshot, state, revision: 2 } });
    })()`);
    await page.evaluate(pick);
    expect(await labels()).toEqual(['Duplicate']);
  });

  it('names each section’s entrance and where it comes from, and tags only the ones Site styles does not choose (#3498)', async () => {
    const id = (await sections().nth(0).getAttribute('data-node'))!;
    const row = sections().nth(0);
    const name = () => row.getAttribute('aria-label');
    const plain = (await name())!;
    const edit = (change: string) =>
      page.evaluate(`(() => {
        const { snapshot } = window.store.getState();
        // Copied only along what changes, as a snapshot shares the rest.
        const state = { ...snapshot.state };
        const touch = () => {
          const p = state.pages[window.home];
          const node = { ...p.nodes['${id}'] };
          state.pages = { ...state.pages, [window.home]: { ...p, nodes: { ...p.nodes, ['${id}']: node } } };
          return node;
        };
        ${change};
        window.store.setState({ snapshot: { ...snapshot, state, revision: snapshot.revision + 1 } });
      })()`);
    const tag = () => row.locator('.layer-entrance .long').allInnerTexts();
    const detail = () => row.locator('.layer-name').getAttribute('data-entrance');
    expect(await tag()).toEqual([]);
    // Only the tokens document changes: the page's tree is the same, and the row still follows. Following the site, it
    // reads like every other section that does, so it carries no tag; its name says what it gets and from where.
    await edit("state.tokens = { ...state.tokens, motion: { entrance: 'lift', speed: 'standard' } }");
    await expect.poll(name).toBe(`${plain}, Lift entrance from Site styles`);
    expect(await tag()).toEqual([]);
    await edit("touch().appear = 'fade'");
    await expect.poll(tag).toEqual(['Fade']);
    expect(await name()).toBe(`${plain}, Fade entrance set here`);
    // Keyboard focus shows a tagged row's entrance beside the sidebar, as the tag's tooltip does for the pointer.
    expect(await detail()).toBe('Fade, set here');
    // The site's own entrance, chosen here: tagged, since it no longer follows the site.
    await edit("touch().appear = 'lift'");
    await expect.poll(name).toBe(`${plain}, Lift entrance set here`);
    expect(await tag()).toEqual(['Lift']);
    await row.locator('.layer-entrance').hover();
    await expect.poll(() => page.locator('.tip').innerText()).toContain('Lift, set here');
    await edit("touch().appear = 'none'");
    await expect.poll(tag).toEqual(['No entrance']);
    expect(await name()).toBe(`${plain}, entrance turned off here`);
    await edit('delete touch().appear');
    await expect.poll(tag).toEqual([]);
    expect(await detail()).toBeNull();
    expect(await name()).toBe(`${plain}, Lift entrance from Site styles`);
    // A site that chooses none tags nothing either, and the row's name still says where that comes from.
    await edit("state.tokens = { ...state.tokens, motion: { entrance: 'none', speed: 'standard' } }");
    await expect.poll(name).toBe(`${plain}, no entrance, from Site styles`);
    expect(await tag()).toEqual([]);
  });

  it('marks a row whose placement keeps style values of its own, and none that keeps none (#4083)', async () => {
    const id = (await sections().nth(0).getAttribute('data-node'))!;
    const row = sections().nth(0);
    const other = sections().nth(1);
    const plain = (await row.getAttribute('aria-label'))!;
    const edit = (change: string) =>
      page.evaluate(`(() => {
        const { snapshot } = window.store.getState();
        const state = { ...snapshot.state };
        const p = state.pages[window.home];
        const node = { ...p.nodes['${id}'] };
        state.pages = { ...state.pages, [window.home]: { ...p, nodes: { ...p.nodes, ['${id}']: node } } };
        ${change};
        window.store.setState({ snapshot: { ...snapshot, state, revision: snapshot.revision + 1 } });
      })()`);
    const mark = (r: typeof row) => r.locator('[data-own-styles]').count();
    // A new project's sections keep only what they started with: nothing new on any row.
    expect(await mark(row)).toBe(0);
    expect(await page.locator('.layers-tree [data-own-styles]').count()).toBe(0);
    await edit(
      "node.overrides = { ...node.overrides, root: { base: { background: '#e8f0ec' }, phone: { color: { token: 'color.primary' } } } }"
    );
    await expect.poll(() => mark(row)).toBe(1);
    expect(await row.getAttribute('aria-label')).toContain(', with style changes');
    expect(await mark(other)).toBe(0);
    await row.locator('[data-own-styles]').hover();
    await expect.poll(() => page.locator('.tip').innerText()).toContain('1 custom value and 1 site style');
    await edit('delete node.overrides');
    await expect.poll(() => mark(row)).toBe(0);
    expect(await row.getAttribute('aria-label')).toBe(plain);
    // A change to one of its parts alone marks the placement's row too.
    await edit(
      "const pid = Object.keys(state.components[node.definitionId].parts).find((p) => p !== 'root'); node.overrides = { [pid]: { base: { color: '#010101' } } }"
    );
    await expect.poll(() => mark(row)).toBe(1);
    await edit('delete node.overrides');
    await expect.poll(() => mark(row)).toBe(0);
  });

  describe('a narrow sidebar’s quiet marks (#5238)', () => {
    /** Layers' own styles and the list's layout, as the app draws a row. */
    const styles = () =>
      page.addStyleTag({
        content:
          readFileSync(resolve('src/renderer/src/styles/layout.css'), 'utf8') +
          readFileSync(resolve('src/renderer/src/panels/LayersPanel.css'), 'utf8') +
          '.grow{flex:1 1 0;min-width:0}.ellipsis{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.icon-btn{display:inline-grid;width:24px;height:24px;padding:0;flex:none}'
      });
    const width = (px: number) => page.evaluate(`document.querySelector('.side-panel-view').style.width = '${px}px'`);
    /** Its drawn width, 0 when it takes none. */
    const drawn = async (l: ReturnType<Page['locator']>) => (await l.boundingBox())?.width ?? 0;

    it('give their room to a deep name while the row’s controls show, and come back at rest', async () => {
      await styles();
      // Four stacks deep, the innermost named "Feature card".
      const home = state.site.homePageId;
      const owner = { kind: 'page' as const, id: home };
      let s = state;
      let parent: string | null = null;
      for (let i = 0; i < 4; i++) {
        s = applyOperations(s, [{ type: 'node.insert', owner, parentId: parent, index: 0, primitive: 'stack' }]).state;
        parent = parent ? (s.pages[home].nodes[parent] as { children: string[] }).children[0] : s.pages[home].rootIds[0];
      }
      const card = parent!;
      s = applyOperations(s, [{ type: 'node.rename', owner, nodeId: card, name: 'Feature card' } as EditOperation]).state;
      const put = (styled: boolean, locked = false) =>
        page.evaluate(`(() => {
          const { snapshot } = window.store.getState();
          const state = ${JSON.stringify(s).replace(/</g, '\\u003c')};
          const node = state.pages[window.home].nodes['${card}'];
          if (${styled}) node.styles = { ...node.styles, base: { ...node.styles?.base, background: '#e8f0ec' } };
          if (${locked}) node.locked = true;
          window.store.setState({ snapshot: { ...snapshot, state, revision: snapshot.revision + 1 }, selection: { owner: { kind: 'page', id: window.home }, instancePath: [], nodeId: '${card}' } });
        })()`);
      const row = page.locator(`.layers-tree [role="treeitem"][data-node="${card}"]`);
      const flag = row.locator('.layer-own-styles');
      const lock = row.locator('.layer-lock');
      const name = row.locator('.layer-name');
      const hovered = async (eye = true) => {
        await name.hover();
        await expect.poll(() => row.locator('.actions').isVisible()).toBe(true);
        expect(await row.locator('.layer-eye').isVisible()).toBe(eye);
      };

      await width(200);
      // The same row without style changes: what its name has beside the eye and options button alone.
      await put(false);
      await row.waitFor();
      expect(await row.getAttribute('aria-level')).toBe('4');
      await hovered();
      const plain = await drawn(name);
      await page.mouse.move(0, 0);

      await put(true);
      await expect.poll(() => flag.count()).toBe(1);
      expect(await drawn(flag)).toBeGreaterThan(0);
      await hovered();
      expect(await drawn(flag)).toBe(0);
      expect(await drawn(name)).toBeCloseTo(plain, 0);
      // The mark still says what it says: the row's name carries the style changes.
      expect(await row.getAttribute('aria-label')).toContain(', with style changes');
      await page.mouse.move(0, 0);
      await expect.poll(() => drawn(flag)).toBeGreaterThan(0);

      // A locked row's mark gives way the same way, and its name says it is locked.
      await put(true, true);
      await expect.poll(() => row.getAttribute('aria-label')).toContain(', with style changes, locked');
      await expect.poll(() => drawn(lock)).toBeGreaterThan(0);
      await hovered(false);
      expect([await drawn(flag), await drawn(lock)]).toEqual([0, 0]);
      await page.mouse.move(0, 0);

      // A roomy sidebar has the width for the marks and the controls together.
      await put(true);
      await width(320);
      await hovered();
      expect(await drawn(flag)).toBeGreaterThan(0);
    });

    it('keep a conditions mark, whose tooltip reads its rule, beside the row’s controls', async () => {
      await styles();
      await width(200);
      // The Services grid as a design the project holds, each of its elements hidden when everything in it is, in a narrow sidebar.
      const held = withManaged(structuredClone(state), 'features.grid');
      const id = Object.keys(held.components).find((k) => held.components[k].componentId === 'features.grid')!;
      for (const node of Object.values(held.components[id].tree!.nodes)) if (node.kind === 'element') node.collapseEmpty = true;
      await page.evaluate(
        `window.store.setState({ snapshot: { ...window.store.getState().snapshot, state: ${JSON.stringify(held).replace(/</g, '\\u003c')}, revision: 2 }, definitionMode: { definitionId: '${id}', returnPageId: window.home } })`
      );
      const row = page.locator('.layers-tree [role="treeitem"]:has(.layer-cond)').first();
      await row.waitFor();
      const cond = row.locator('.layer-cond');
      expect(await drawn(cond)).toBeGreaterThan(0);
      await row.locator('.layer-name').hover();
      await expect.poll(() => row.locator('.actions').isVisible()).toBe(true);
      expect(await drawn(cond)).toBeGreaterThan(0);
      await cond.hover();
      await expect.poll(() => page.locator('.tip').innerText()).toContain('Hidden when every item inside is hidden');
    });
  });

  it('names the page Layers shows in its head, and switches page from there (#953)', async () => {
    const about = state.site.pageOrder.find((id) => state.pages[id].route === '/about/')!;
    await expect.poll(() => subject().getAttribute('aria-label')).toBe('Home, switch page');
    expect(await page.locator('.panel-head h3').innerText()).toBe('Home');
    await subject().click();
    const rows = await switcherRows();
    expect(rows.find((r) => r.name.startsWith('Home'))).toEqual({ name: 'HomeHome page at /', checked: 'true' });
    expect(rows.find((r) => r.name.startsWith('About'))).toEqual({ name: 'About/about/', checked: 'false' });
    await page.locator('[role="menu"] [role^="menuitem"]', { hasText: 'About' }).click();
    await expect.poll(() => storeRead<string>('s.pageId')).toBe(about);
    await expect.poll(() => subject().innerText()).toBe('About');
    // The Headings view keeps the same head.
    await page.locator('.layers-views [role="tab"]', { hasText: 'Headings' }).click();
    await expect.poll(() => page.locator('.panel-head h3').innerText()).toBe('About');
    // It has no native title, and its short name needs no tooltip.
    expect(await subject().getAttribute('title')).toBeNull();
    await subject().hover();
    await page.waitForTimeout(700);
    expect(await page.locator('.tip').count()).toBe(0);
  });

  it('names the row controls with the app tooltip, and no native title (#2970)', async () => {
    expect(await page.locator('.side-panel-view [title]').count()).toBe(0);
    const row = sections().nth(0);
    await row.hover();
    const options = row.locator('.actions button');
    await options.hover();
    await expect.poll(() => page.locator('.tip').count()).toBe(1);
    // Named, not described: the button has its own name.
    expect(await page.locator('.tip .tip-name').innerText()).toBe('Layer options');
    // The button keeps its own name, and the tooltip adds no description of its own.
    expect(await options.getAttribute('aria-label')).toMatch(/ options$/);
    expect(await options.getAttribute('aria-describedby')).toBeNull();
  });

  /** Stands for the Inspector, which this bundle leaves out: a section with a field, drawn while the panel shows it. */
  const standInInspector = () =>
    page.evaluate(`(() => {
      const panel = document.body.appendChild(document.createElement('div'));
      panel.id = 'dock-panel-inspect';
      const draw = (s) => (panel.innerHTML = s.dockOpen && s.rightTab === 'inspect' ? '<div class="section"><div class="section-body"><input aria-label="First field"></div></div>' : '');
      draw(window.store.getState());
      window.store.subscribe(draw);
    })()`);
  const inspectItem = () => page.getByRole('menuitem', { name: 'Inspect', exact: true });
  const focusedLabel = () => page.evaluate<string | null>(`document.activeElement?.getAttribute('aria-label') ?? null`);

  for (const from of [
    { name: 'the panel closed', patch: `{ dockOpen: false, aiOpen: false, rightTab: 'inspect' }` },
    { name: 'the AI column in its place', patch: `{ dockOpen: false, aiOpen: true, rightTab: 'inspect' }` },
    { name: 'Site styles showing', patch: `{ dockOpen: true, rightTab: 'styles' }` },
    { name: 'Site styles showing', patch: `{ dockOpen: true, rightTab: 'styles' }` },
    { name: 'the Inspector already open', patch: `{ dockOpen: true, rightTab: 'inspect' }` }
  ])
    it(`offers Inspect in a row's menu, which shows that element in the Inspector and moves focus there, from ${from.name} (#1586)`, async () => {
      await store(from.patch);
      await standInInspector();
      const row = sections().nth(1);
      const node = await row.getAttribute('data-node');
      await row.click({ button: 'right' });
      // With the other ways into the element, ahead of the AI's.
      const labels = await page.locator('[role="menu"] [role="menuitem"]').allInnerTexts();
      expect(labels.findIndex((l) => l.startsWith('Edit with AI'))).toBe(labels.findIndex((l) => l.trim() === 'Inspect') + 1);
      await inspectItem().click();
      await expect.poll(focusedLabel).toBe('First field');
      expect(await storeRead('[s.dockOpen, s.aiOpen, s.rightTab, s.selection?.nodeId, s.layerSet]')).toEqual([
        true,
        false,
        'inspect',
        node,
        null
      ]);
      // The menu's own hand-back of focus to the row, which comes after it closes, does not take it back.
      await page.waitForTimeout(100);
      expect(await focusedLabel()).toBe('First field');
    });

  it('acts on the row its menu names when the selection has moved on, and not at all once that element has gone (#1586)', async () => {
    await standInInspector();
    await store(`{ dockOpen: true, rightTab: 'styles' }`);
    const named = await sections().nth(1).getAttribute('data-node');
    const other = await sections().nth(2).getAttribute('data-node');
    await sections().nth(1).click({ button: 'right' });
    // Meanwhile another element is selected, with a third picked beside it.
    await page.evaluate(`(() => {
      const ref = (nodeId) => ({ owner: { kind: 'page', id: window.home }, instancePath: [], nodeId });
      window.store.setState({ selection: ref(${JSON.stringify(other)}), layerSet: { owner: ref('').owner, ids: [${JSON.stringify(other)}, ${JSON.stringify(named)}], anchor: ${JSON.stringify(other)} } });
    })()`);
    await inspectItem().click();
    await expect.poll(focusedLabel).toBe('First field');
    expect(await storeRead('[s.selection?.nodeId, s.layerSet]')).toEqual([named, null]);

    await store(`{ rightTab: 'styles', selection: null }`);
    await sections().nth(1).click({ button: 'right' });
    await inspectItem().waitFor();
    // Taken out of the project while the menu is open.
    await page.evaluate(`(() => {
      const { snapshot } = window.store.getState();
      const state = structuredClone(snapshot.state);
      const tree = state.pages[window.home];
      tree.rootIds = tree.rootIds.filter((id) => id !== ${JSON.stringify(named)});
      delete tree.nodes[${JSON.stringify(named)}];
      window.store.setState({ snapshot: { ...snapshot, state, revision: 2 }, selection: null });
    })()`);
    await inspectItem().click();
    await page.waitForTimeout(100);
    expect(await storeRead('[s.rightTab, s.selection]')).toEqual(['styles', null]);
    expect(await focusedLabel()).not.toBe('First field');
  });

  it('stops waiting to move focus once another element is picked (#1586)', async () => {
    await store(`{ dockOpen: true, rightTab: 'styles' }`);
    // An element with no sections, as an empty slot has: only its name, until another is selected.
    const named = await sections().nth(1).getAttribute('data-node');
    await page.evaluate(`(() => {
      const panel = document.body.appendChild(document.createElement('div'));
      panel.id = 'dock-panel-inspect';
      const draw = (s) => (panel.innerHTML = s.selection?.nodeId === ${JSON.stringify(named)} ? '<div class="insp-name"><h3 tabindex="-1">Main</h3></div>' : '<div class="section"><div class="section-body"><input aria-label="First field"></div></div>');
      draw(window.store.getState());
      window.store.subscribe(draw);
    })()`);
    // Left alone, the name takes focus once nothing more has been drawn.
    await sections().nth(1).locator('.layer-name').dispatchEvent('contextmenu');
    await inspectItem().click();
    await expect
      .poll(() => page.evaluate<string | undefined>(`document.activeElement?.closest('.insp-name')?.textContent`), { timeout: 3000 })
      .toBe('Main');
    await sections().nth(1).locator('.layer-name').dispatchEvent('contextmenu');
    await inspectItem().click();
    await page.waitForTimeout(150);
    await sections().nth(2).locator('.layer-name').click();
    await page.waitForTimeout(1200);
    expect(await focusedLabel()).not.toBe('First field');
  });

  it('inspects an element picked in a repeated item that can’t be told from here, and stays in the site’s preview (#1586)', async () => {
    await standInInspector();
    await store(`{ mode: 'preview', rightTab: 'styles' }`);
    // A part of a placed component whose list the design holds, named by an item that list doesn't hold, as an entry
    // layout's list that leaves out its own entry names one.
    // The Services grid as a design drawn from data, with a card's title named by an item its list doesn't hold, as an
    // entry layout's list that leaves out its own entry names one.
    const drawn = withManaged(state, 'features.grid');
    const [pageId, grid] = Object.entries(drawn.pages).flatMap(([id, p]) =>
      Object.values(p.nodes).flatMap((n) =>
        n.kind === 'instance' && drawn.components[n.definitionId]?.componentId === 'features.grid' ? [[id, n.id] as const] : []
      )
    )[0];
    const ref = { owner: { kind: 'page' as const, id: pageId }, instancePath: [grid], nodeId: 'card-title', itemPath: ['not-listed'] };
    expect(refExists(drawn, ref)).toBe(false);
    await page.evaluate(
      `window.store.setState({ snapshot: { ...window.store.getState().snapshot, state: ${JSON.stringify(drawn).replace(/</g, '\\u003c')}, revision: 2 } })`
    );
    await page.evaluate(`window.inspectElement(${JSON.stringify(ref)})`);
    await expect.poll(focusedLabel).toBe('First field');
    expect(await storeRead('[s.mode, s.rightTab, s.selection]')).toEqual(['preview', 'inspect', ref]);
  });

  it('leaves a post’s preview for Inspect, since the Inspector shows only the post there (#1586)', async () => {
    await standInInspector();
    const node = await sections().nth(1).getAttribute('data-node');
    await store(`{ mode: 'preview', postView: 'preview', post: { collectionId: 'posts', entryId: 'en_one' }, rightTab: 'styles' }`);
    await sections().nth(1).click({ button: 'right' });
    // Chosen with the keyboard.
    await inspectItem().focus();
    await page.keyboard.press('Enter');
    await expect.poll(focusedLabel).toBe('First field');
    expect(await storeRead('[s.mode, s.rightTab, s.selection?.nodeId]')).toEqual(['edit', 'inspect', node]);
  });

  it('labels a component or layout with its kind, and opens a page from it even when it is the page underneath (#953)', async () => {
    await store(`{ definitionMode: { definitionId: 'foundation.hero.split', returnPageId: window.home } }`);
    await expect.poll(() => subject().innerText()).toBe('Component: Split hero');
    await subject().click();
    // Nothing is chosen: Layers shows the component, not the page under it.
    expect((await switcherRows()).filter((r) => r.checked === 'true')).toEqual([]);
    await page.locator('[role="menu"] [role^="menuitem"]', { hasText: 'Home' }).click();
    await expect.poll(() => storeRead<boolean>('s.definitionMode === null && s.pageId === window.home')).toBe(true);
    await expect.poll(() => subject().innerText()).toBe('Home');

    const name = state.collections.posts.settings.name;
    await store(`{ templateMode: { collectionId: 'posts', entryId: null } }`);
    await expect.poll(() => subject().innerText()).toBe(`Layout: ${name}`);
    await store(`{ templateMode: { collectionId: 'posts', entryId: null, archive: true } }`);
    await expect.poll(() => subject().innerText()).toBe(`Layout: ${name} index`);
    await subject().click();
    expect((await switcherRows()).filter((r) => r.checked === 'true')).toEqual([]);
    // Choosing the page under the layout leaves the layout for the page.
    await page.locator('[role="menu"] [role^="menuitem"]', { hasText: 'Home' }).click();
    await expect.poll(() => storeRead<boolean>('s.templateMode === null && s.pageId === window.home')).toBe(true);
    await expect.poll(() => subject().innerText()).toBe('Home');
  });

  it('shows a collection layout’s headings, not the page’s underneath, and selects them in the layout (#2305)', async () => {
    const layout = state.collections.posts.settings.template!;
    const title = Object.values(layout.nodes).find((n) => n.kind === 'text' && n.tag === 'h1')!.id;
    const headings = page.getByRole('tab', { name: 'Headings' });
    const rows = () =>
      page.evaluate<string[]>(`[...document.querySelectorAll('.outline-view .outline-row')].map((r) => r.getAttribute('aria-label'))`);
    await store(`{ templateMode: { collectionId: 'posts', entryId: null } }`);
    await headings.click();
    await expect.poll(rows).toEqual(['Heading 1, Entry’s title']);
    expect(await page.locator('#layers-view-tree').isHidden()).toBe(true);
    await page.locator('.outline-view .outline-row').first().click();
    expect(await storeRead('s.selection')).toEqual({ owner: { kind: 'template', id: 'posts' }, instancePath: [], nodeId: title });
    // The index layout's own: the website gives its pages their Heading 1 above it.
    await store(`{ templateMode: { collectionId: 'posts', entryId: null, archive: true } }`);
    await expect.poll(() => page.locator('.outline-view .outline-given').count()).toBe(1);
    expect(await headings.getAttribute('aria-selected')).toBe('true');
  });

  it('opens a layout’s headings from Project health, and keeps a layout open for the outline command (#2305)', async () => {
    const rows = () =>
      page.evaluate<string[]>(`[...document.querySelectorAll('.outline-view .outline-row')].map((r) => r.getAttribute('aria-label'))`);
    expect(await page.evaluate(`window.openOutline({ kind: 'template', id: 'posts' })`)).toBe(true);
    expect(await storeRead('[s.templateMode?.collectionId, !!s.templateMode?.archive, s.layersView]')).toEqual(['posts', false, 'outline']);
    await expect.poll(rows).toEqual(['Heading 1, Entry’s title']);
    // With nothing named, the layout being edited shows its own headings, not the page's under it.
    await store(`{ layersView: 'layers' }`);
    await page.evaluate(`window.openOutline()`);
    expect(await storeRead('[s.templateMode?.collectionId, s.layersView]')).toEqual(['posts', 'outline']);
  });
  it('keeps the selection bar’s count and noun whole at any width, dropping "selected" first (#4174)', async () => {
    await page.addStyleTag({ content: readFileSync(resolve('src/renderer/src/panels/LayersPanel.css'), 'utf8') + '.grow{flex:1 1 0}' });
    // Sixteen sections, all picked together.
    await page.evaluate(`(() => {
      const { snapshot } = window.store.getState();
      const state = structuredClone(snapshot.state);
      const tree = state.pages[window.home];
      const first = tree.rootIds[0];
      for (let i = 0; tree.rootIds.length < 16; i++) {
        const id = 'extra' + i;
        tree.nodes[id] = { ...structuredClone(tree.nodes[first]), id };
        tree.rootIds.push(id);
      }
      const owner = { kind: 'page', id: window.home };
      window.store.setState({ snapshot: { ...snapshot, state, revision: 2 }, selection: { owner, instancePath: [], nodeId: first }, layerSet: { owner, ids: [...tree.rootIds], anchor: first } });
    })()`);
    const noun = page.locator('.layers-picked-noun');
    await noun.waitFor();
    expect(await noun.textContent()).toBe('16 sections');
    for (const width of [420, 320, 260, 230, 210, 200]) {
      await page.evaluate(`document.querySelector('.layers-foot').style.width = '${width}px'`);
      const fit = await page.evaluate<{ nounRight: number; countRight: number; wordHidden: boolean; gap: number }>(`(() => {
        const count = document.querySelector('.layers-picked-count').getBoundingClientRect();
        const noun = document.querySelector('.layers-picked-noun').getBoundingClientRect();
        const word = document.querySelector('.layers-picked-word').getBoundingClientRect();
        return { nounRight: noun.right, countRight: count.right, wordHidden: word.top >= count.bottom - 1 || word.right > count.right, gap: word.left - noun.right };
      })()`);
      expect(fit.nounRight, `${width}px`).toBeLessThanOrEqual(fit.countRight + 0.5);
      // At the roomiest width the whole phrase shows; narrower, "selected" is what gives way.
      if (width === 420) expect(fit.wordHidden).toBe(false);
    }
    expect(await page.locator('.layers-picked-count').textContent()).toBe('16 sections selected');
  });
  describe('Find and Collapse all (#4168)', () => {
    const find = () => page.locator('.layers-find input');
    const rows = () => page.locator('.layers-tree [role="treeitem"]');
    const live = () =>
      page.evaluate<string>(`[...document.querySelectorAll('[aria-live="polite"], [role="status"]')].map((e) => e.textContent).join('|')`);
    /**
     * Puts sections at the top of the home page, in order, each holding a stack holding a paragraph named `deep` (and
     * the section named `section`, when given), all closed.
     */
    const nest = async (specs: Array<{ deep: string; section?: string }>) => {
      const home = state.site.homePageId;
      const owner = { kind: 'page' as const, id: home };
      let s = state;
      const run = (ops: EditOperation[]) => (s = applyOperations(s, ops).state);
      const kids = (id: string) => (s.pages[home].nodes[id] as { children: string[] }).children;
      const out: Array<{ deep: string; section: string }> = [];
      for (const [i, spec] of specs.entries()) {
        run([{ type: 'node.insert', owner, parentId: null, index: i, primitive: 'stack' }]);
        const section = s.pages[home].rootIds[i];
        run([{ type: 'node.insert', owner, parentId: section, index: 0, primitive: 'stack' }]);
        const inner = kids(section)[0];
        run([{ type: 'node.insert', owner, parentId: inner, index: 0, primitive: 'paragraph', text: 'Plain words' }]);
        const deep = kids(inner)[0];
        run([{ type: 'node.rename', owner, nodeId: deep, name: spec.deep } as EditOperation]);
        if (spec.section) run([{ type: 'node.rename', owner, nodeId: section, name: spec.section } as EditOperation]);
        out.push({ deep, section });
      }
      await page.evaluate(`(() => {
        const { snapshot } = window.store.getState();
        window.store.setState({ snapshot: { ...snapshot, state: ${JSON.stringify(s).replace(/</g, '\\u003c')}, revision: snapshot.revision + 1 } });
      })()`);
      await page.locator(`.layers-tree [role="treeitem"][data-node="${out[0].section}"]`).waitFor();
      return out;
    };
    const nameDeep = async (name: string) => (await nest([{ deep: name }]))[0];
    const row = (id: string) => page.locator(`.layers-tree [role="treeitem"][data-node="${id}"]`);

    it('finds a layer inside a closed section, counts it, and gives back the tree as it was', async () => {
      const { deep, section } = await nameDeep('Zebra crossing');
      expect(await row(section).getAttribute('aria-expanded')).toBe('false');
      const before = await rows().count();
      await find().fill('zebra CROSS');
      // The match, under its section and the layer holding it, both opened for it; nothing else.
      await expect.poll(() => rows().count()).toBe(3);
      expect(await row(deep).getAttribute('aria-level')).toBe('3');
      expect(await row(section).getAttribute('aria-expanded')).toBe('true');
      expect(await page.locator('.layers-find-count').textContent()).toContain('1 match');
      await expect.poll(live).toContain('1 match');
      // Not dragged while finding: a drop could land beside layers the find leaves out.
      expect(await row(deep).getAttribute('draggable')).toBe('false');
      await find().fill('no such layer anywhere');
      await expect.poll(() => rows().count()).toBe(0);
      await expect.poll(live).toContain('No layer matches “no such layer anywhere”');
      // Escape clears the find: the section closed again, as it was.
      await find().press('Escape');
      expect(await find().inputValue()).toBe('');
      await expect.poll(() => rows().count()).toBe(before);
      expect(await row(section).getAttribute('aria-expanded')).toBe('false');
      expect(await row(section).getAttribute('draggable')).toBe('true');
      // Arrow down selects the first match, as an arrow in the tree does; clearing then shows its row, with focus on it.
      await find().fill('zebra');
      await find().press('ArrowDown');
      expect(await page.evaluate(`document.activeElement?.dataset.node`)).toBe(deep);
      expect(await storeRead<string>('s.selection?.nodeId')).toBe(deep);
      await find().focus();
      await find().press('Escape');
      await expect.poll(() => page.evaluate(`document.activeElement?.dataset.node`)).toBe(deep);
      expect(await row(section).getAttribute('aria-expanded')).toBe('true');
    });

    it('selects and renames a found row, and shows the selection’s row once the find clears', async () => {
      const { deep, section } = await nameDeep('Zebra crossing');
      await find().fill('zebra');
      await row(deep).locator('.layer-name').click();
      expect(await storeRead<string>('s.selection?.nodeId')).toBe(deep);
      await row(deep).press('F2');
      const input = row(deep).locator('input');
      expect(await input.inputValue()).toBe('Zebra crossing');
      await input.press('Escape');
      await expect.poll(() => input.count()).toBe(0);
      // A rename landing (as the project comes back from the main process) that no longer matches: the row goes.
      await page.evaluate(`(() => {
        const { snapshot } = window.store.getState();
        const state = structuredClone(snapshot.state);
        state.pages[state.site.homePageId].nodes['${deep}'].name = 'Plain stripes';
        window.store.setState({ snapshot: { ...snapshot, state, revision: snapshot.revision + 1 } });
      })()`);
      await expect.poll(() => row(deep).count()).toBe(0);
      await expect.poll(live).toContain('No layer matches');
      await find().fill('');
      // The section opened for the selection stays open, its row shown.
      await expect.poll(() => row(section).getAttribute('aria-expanded')).toBe('true');
      expect(await row(deep).getAttribute('aria-selected')).toBe('true');
    });

    it('leaves the tree as it was for what is picked among the matches, opening only the last pick’s branch', async () => {
      const [a, b] = await nest([{ deep: 'Zebra one' }, { deep: 'Zebra two' }]);
      await find().fill('zebra');
      await row(a.deep).locator('.layer-name').click();
      await row(b.deep).locator('.layer-name').click();
      await find().press('Escape');
      await expect.poll(() => row(b.section).getAttribute('aria-expanded')).toBe('true');
      expect(await row(a.section).getAttribute('aria-expanded')).toBe('false');
      expect(await page.evaluate(`document.activeElement?.dataset.node`)).toBe(b.deep);
    });

    it('never selects together the matches and a layer between them that the find leaves out', async () => {
      const [a, b, c] = await nest([
        { deep: 'One', section: 'Zebra A' },
        { deep: 'Two', section: 'Plain B' },
        { deep: 'Three', section: 'Zebra C' }
      ]);
      await find().fill('zebra');
      await expect.poll(() => rows().count()).toBe(2);
      await row(a.section).locator('.layer-name').click();
      await row(c.section)
        .locator('.layer-name')
        .click({ modifiers: ['Shift'] });
      expect(await storeRead<[string | undefined, unknown]>('[s.selection?.nodeId, s.layerSet]')).toEqual([a.section, null]);
      await row(a.section).focus();
      await page.keyboard.press('ControlOrMeta+a');
      expect(await storeRead<unknown>('s.layerSet')).toBeNull();
      // Nor alone: Shift+↓ from a row with nothing selected would pick the sibling below, which the find leaves out.
      await store('{ selection: null, layerSet: null }');
      await row(a.section).focus();
      await page.keyboard.press('Shift+ArrowDown');
      expect(await storeRead<string | null>('s.selection?.nodeId ?? null')).not.toBe(b.section);
      // Once the find clears, the same picks take the layer between too.
      await find().fill('');
      await row(a.section).locator('.layer-name').click();
      await row(c.section)
        .locator('.layer-name')
        .click({ modifiers: ['Shift'] });
      expect(((await storeRead<string[] | undefined>('s.layerSet?.ids')) ?? []).toSorted()).toEqual(
        [a.section, b.section, c.section].toSorted()
      );
    });

    it('finds in the shared header and footer too', async () => {
      const shell = page.locator('.layers-tree [role="treeitem"][data-owner^="shell:"][aria-level="1"]').first();
      const name = (await shell.getAttribute('data-name'))!;
      await find().fill(name);
      await expect.poll(() => page.locator('.layers-tree [role="treeitem"][data-owner^="shell:"]').count()).toBeGreaterThan(0);
    });

    it('closes every branch with Collapse all, those holding the selection too, and opens them with Expand all', async () => {
      // The menu's anchor placed as the app places it, so the menu opens at the options button however long the tree is.
      await page.addStyleTag({ content: '.menu-anchor { position: fixed; pointer-events: none; visibility: hidden; }' });
      const { deep, section } = await nameDeep('Zebra crossing');
      const before = await rows().count();
      const options = page.locator('.panel-head .layers-head-options');
      await options.click();
      await page.locator('[role="menu"] [role="menuitem"]', { hasText: 'Expand all' }).click();
      await expect.poll(() => rows().count()).toBeGreaterThan(before);
      expect(await page.locator('.layers-tree [role="treeitem"][aria-expanded="false"][data-node]').count()).toBe(0);
      await store(`{ selection: { owner: { kind: 'page', id: window.home }, instancePath: [], nodeId: '${deep}' } }`);
      await options.click();
      await page.locator('[role="menu"] [role="menuitem"]', { hasText: 'Collapse all' }).click();
      await expect.poll(() => rows().count()).toBe(before);
      expect(await row(section).getAttribute('aria-expanded')).toBe('false');
      await expect.poll(live).toContain('All layers collapsed');
      // The selection stays as it was; picking it again shows it.
      expect(await storeRead<string>('s.selection?.nodeId')).toBe(deep);
      await store(`{ selection: { owner: { kind: 'page', id: window.home }, instancePath: [], nodeId: '${deep}' } }`);
      await expect.poll(() => row(section).getAttribute('aria-expanded')).toBe('true');
    });
  });

  describe('dropping into Layers (#4655)', () => {
    const row = (id: string) => page.locator(`.layers-tree [role="treeitem"][data-node="${id}"]`);
    /** Show `s` as the project now, as a newer version. */
    const push = (s: ProjectState) =>
      page.evaluate(`(() => {
        const { snapshot } = window.store.getState();
        window.store.setState({ snapshot: { ...snapshot, state: ${JSON.stringify(s).replace(/</g, '\\u003c')}, revision: snapshot.revision + 1 } });
      })()`);
    /** Select `id` on the home page, which opens every branch around it. */
    const pick = (id: string) => store(`{ selection: { owner: { kind: 'page', id: window.home }, instancePath: [], nodeId: '${id}' } }`);
    /** A component placed in the Section that shows two slots, Main and a Sidebar for text only. */
    const withSplit = async () => {
      const p = await withSection();
      const made = applyOperations(p.state, [
        {
          type: 'component.upsert',
          name: 'Split',
          insertAs: 'element',
          properties: {},
          nodes: [
            { kind: 'element', id: 'root', children: ['mainCol', 'sideCol'], styles: { base: { layout: 'grid', columns: 2 } } },
            { kind: 'element', id: 'mainCol', children: ['main'] },
            { kind: 'slot', id: 'main', slot: 'main' },
            { kind: 'element', id: 'sideCol', children: ['side'] },
            { kind: 'slot', id: 'side', slot: 'sidebar' }
          ],
          slots: { main: { label: 'Main' }, sidebar: { label: 'Sidebar', primitives: ['text'] } }
        } as EditOperation
      ]);
      const definitionId = made.results[0].definitionId as string;
      const placed = applyOperations(made.state, [
        { type: 'node.insert', owner: p.owner, parentId: p.section, slot: 'content', definitionId }
      ]);
      const split = placed.results[0].nodeId as string;
      await push(placed.state);
      await pick(split);
      await row(split).waitFor();
      return { ...p, state: placed.state, split };
    };
    /** A Section at the top of the home page holding a Grid with a paragraph, all closed. */
    const withSection = async () => {
      const home = state.site.homePageId;
      const owner = { kind: 'page' as const, id: home };
      let s = state;
      const run = (ops: EditOperation[]) => {
        const out = applyOperations(s, ops);
        s = out.state;
        return out.results[0].nodeId as string;
      };
      const section = run([{ type: 'node.insert', owner, parentId: null, index: 0, componentId: 'layout.section' }]);
      const grid = run([{ type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'grid' }]);
      const words = run([{ type: 'node.insert', owner, parentId: grid, primitive: 'paragraph', text: 'Plain words' }]);
      await page.evaluate(`(() => {
        const { snapshot } = window.store.getState();
        window.store.setState({ snapshot: { ...snapshot, state: ${JSON.stringify(s).replace(/</g, '\\u003c')}, revision: snapshot.revision + 1 } });
      })()`);
      await row(section).waitFor();
      return { state: s, owner, section, grid, words, next: s.pages[home].rootIds[1] };
    };
    /** Start a drag of `spec` from Insert, its places in `ats` checked as the canvas checks them (insertDestination). */
    const dragOf = async (
      p: { state: ProjectState; owner: OwnerRef },
      spec: InsertSpec,
      name: string,
      ats: Array<{ parentId: string | null; slot?: string; index: number }>
    ) => {
      const role = insertRole(p.state, spec);
      const dest = insertDestination(p.state, p.owner, role, incomingOrder(p.state, spec), (at) => insertOps(at, spec, role));
      const checks = Object.fromEntries(
        ats.map((a) => [JSON.stringify([a.parentId, a.slot ?? null, a.index]), dest.place({ owner: p.owner, ...a })])
      );
      await page.evaluate(
        `window.dragWith(${JSON.stringify(name)}, ${JSON.stringify(role)}, ${JSON.stringify(checks).replace(/</g, '\\u003c')})`
      );
    };
    /** Aim the drag at a point `at` of the way down a row (0: its top, 1: its bottom), in its middle. */
    const aim = async (id: string, at: number) => {
      const b = (await row(id).boundingBox())!;
      return page.evaluate<{
        at: { parentId: string | null; slot?: string; index?: number } | null;
        refused: string | null;
        label: string;
      } | null>(`window.aimAt(${b.x + b.width / 2}, ${b.y + b.height * at})`);
    };
    const classes = (id: string) => row(id).getAttribute('class');
    const treeDrop = () => page.evaluate<unknown>('window.overlay().treeDrop');

    it('names the place a tile would land in, as the canvas checks it, and shows it on the row and the page', async () => {
      const p = await withSection();
      await dragOf(p, { primitive: 'paragraph' }, 'Paragraph', [
        { parentId: p.section, slot: 'content', index: 1 },
        { parentId: null, index: 0 },
        { parentId: null, index: 2 }
      ]);
      // Into the Section, at the end of its content.
      expect(await aim(p.section, 0.5)).toMatchObject({ at: { parentId: p.section, slot: 'content', index: 1 }, refused: null });
      expect(await classes(p.section)).toContain('drop-inside');
      expect(await treeDrop()).toEqual({ owner: p.owner, parentId: p.section, slot: 'content', before: null, own: 0 });
      // Over its top edge: before it, between the page's sections.
      const before = await aim(p.section, 0.1);
      expect(before).toMatchObject({ at: { parentId: null, index: 0 }, refused: null });
      expect(before!.label).toMatch(/^Paragraph in a new section at the top of /);
      expect(await classes(p.section)).toContain('drop-before');
      expect(await classes(p.section)).not.toContain('drop-inside');
      expect(await treeDrop()).toEqual({ owner: p.owner, parentId: null, before: p.section, own: 0 });
      // Onto the next section's row: the first lets go.
      await aim(p.next, 0.9);
      expect(await classes(p.section)).not.toMatch(/drop-/);
      // The drag ends: nothing it showed stays.
      await page.evaluate('window.letGo()');
      expect(await page.locator('.layers-tree [class*="drop-"]').count()).toBe(0);
      expect(await treeDrop()).toBeNull();
    });

    it('refuses, before the drop, a place the canvas refuses, and says why', async () => {
      const p = await withSection();
      await dragOf(p, { componentId: 'layout.section' }, 'Section', [
        { parentId: p.section, slot: 'content', index: 1 },
        { parentId: null, index: 1 }
      ]);
      const inside = await aim(p.section, 0.5);
      expect(inside).toEqual({
        at: null,
        refused: 'A section goes between the page’s sections or into an empty place for content, not here.',
        label: 'Can’t place Section here'
      });
      expect(await classes(p.section)).toContain('drop-refused');
      expect(await row(p.section).locator('[data-testid="layer-drop-reason"]').textContent()).toBe(inside!.refused);
      // The page outlines the list as refused, with no line.
      expect(await treeDrop()).toMatchObject({ parentId: p.section, slot: 'content', refused: true });
      // Between sections it goes.
      expect(await aim(p.section, 0.9)).toMatchObject({ at: { parentId: null, index: 1 }, refused: null });
      expect(await row(p.section).locator('[data-testid="layer-drop-reason"]').count()).toBe(0);
      await page.evaluate('window.letGo()');
    });

    it('opens a closed branch held under a tile, and aims again once it has; one passed over stays closed', async () => {
      const p = await withSection();
      await dragOf(p, { primitive: 'paragraph' }, 'Paragraph', [
        { parentId: p.section, slot: 'content', index: 1 },
        { parentId: p.grid, index: 1 }
      ]);
      expect(await row(p.section).getAttribute('aria-expanded')).toBe('false');
      // Passed over on the way somewhere else: nothing opens.
      await aim(p.section, 0.5);
      await aim(p.next, 0.5);
      await page.waitForTimeout(800);
      expect(await row(p.section).getAttribute('aria-expanded')).toBe('false');
      await page.evaluate('window.log.refreshed = 0');
      // Held there: it opens, and the drag is aimed again where the pointer now is.
      await aim(p.section, 0.5);
      await expect.poll(() => row(p.section).getAttribute('aria-expanded'), { timeout: 3000 }).toBe('true');
      await expect.poll(() => page.evaluate<number>('window.log.refreshed')).toBeGreaterThan(0);
      // Its Grid is a row of its own now, a place of its own.
      expect(await aim(p.grid, 0.5)).toMatchObject({ at: { parentId: p.grid, index: 1 }, refused: null });
      await page.evaluate('window.letGo()');
    });

    it('opens a closed branch held under dragged layers, shows on the page where they land, and lets go when they drop', async () => {
      const p = await withSection();
      const fire = (type: string, id: string, at = 0.5) =>
        page.evaluate(`(() => {
          const el = document.querySelector('.layers-tree [role="treeitem"][data-node="${id}"]');
          const r = el.getBoundingClientRect();
          el.dispatchEvent(new DragEvent('${type}', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer(), clientX: r.x + r.width / 2, clientY: r.y + r.height * ${at} }));
        })()`);
      await fire('dragstart', p.next);
      await fire('dragover', p.section);
      // Into the Section's content, the dragged section left out of where it was.
      expect(await treeDrop()).toEqual({ owner: p.owner, parentId: p.section, slot: 'content', before: null, skip: [p.next] });
      await expect.poll(() => row(p.section).getAttribute('aria-expanded'), { timeout: 3000 }).toBe('true');
      // Escape ends a drag with dragend alone: nothing it showed stays.
      await fire('dragend', p.next);
      expect(await treeDrop()).toBeNull();
    });

    it('keeps the wait to open a branch the drag has entered, when the row it left lets go after (#4167)', async () => {
      const p = await withSection();
      await page.evaluate(`(() => {
        const row = (id) => document.querySelector('.layers-tree [role="treeitem"][data-node="' + id + '"]');
        const data = new DataTransfer();
        window.fire = (type, id, other) => {
          const r = row(id).getBoundingClientRect();
          row(id).dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data, relatedTarget: other ? row(other) : null, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }));
        };
      })()`);
      const fire = (type: string, id: string, other?: string) =>
        page.evaluate(`window.fire(${JSON.stringify(type)}, ${JSON.stringify(id)}, ${JSON.stringify(other ?? null)})`);
      const home = p.state.pages[p.owner.id].rootIds[2];
      await fire('dragstart', home);
      await fire('dragover', p.next);
      // The browser's order: the row entered hears first, then the one left. No dragover follows.
      await page.evaluate(
        `window.fire('dragenter', ${JSON.stringify(p.section)}, ${JSON.stringify(p.next)}); window.fire('dragleave', ${JSON.stringify(p.next)}, ${JSON.stringify(p.section)});`
      );
      expect(await classes(p.section)).toContain('drop-inside');
      expect(await treeDrop()).toMatchObject({ parentId: p.section, slot: 'content', skip: [home] });
      await expect.poll(() => row(p.section).getAttribute('aria-expanded'), { timeout: 3000 }).toBe('true');
      // Gone from the row to none: what it showed goes with it.
      await fire('dragleave', p.section);
      await expect.poll(() => classes(p.section)).not.toMatch(/drop-/);
      expect(await treeDrop()).toBeNull();
      await fire('dragend', home);
    });

    it('refuses a tile held over a placement that shows several slots, as the canvas does, for one of its slot rows', async () => {
      const p = await withSplit();
      const several = insertDestination(p.state, p.owner, 'element', 0, (at) => insertOps(at, { primitive: 'paragraph' }, 'element')).place(
        { owner: p.owner, parentId: p.split, index: 0 }
      ).refused;
      expect(several).toMatch(/more than one place for content/);
      await dragOf(p, { primitive: 'paragraph' }, 'Paragraph', [
        { parentId: p.split, index: 0 },
        { parentId: p.split, slot: 'main', index: 0 }
      ]);
      // Onto the placement's own row: not into its first slot, which the page doesn't take either.
      expect(await aim(p.split, 0.5)).toMatchObject({ at: null, refused: several });
      expect(await classes(p.split)).toContain('drop-refused');
      expect(await page.locator('[data-testid="layer-drop-reason"]').allInnerTexts()).toEqual([several]);
      expect(await treeDrop()).toEqual({ owner: p.owner, parentId: p.split, before: null, own: 0, refused: true });
      await page.evaluate('window.letGo()');
    });

    it('takes a section at the page’s end from under the last row of the last section, open', async () => {
      const home = state.site.homePageId;
      const owner = { kind: 'page' as const, id: home };
      const first = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }]);
      const last = first.results[0].nodeId as string;
      const filled = applyOperations(first.state, [
        { type: 'node.insert', owner, parentId: last, slot: 'content', primitive: 'paragraph', text: 'Last words' }
      ]);
      const words = filled.results[0].nodeId as string;
      const s = filled.state;
      await push(s);
      await pick(words);
      await row(words).waitFor();
      const end = s.pages[home].rootIds.length;
      await dragOf({ state: s, owner }, { componentId: 'layout.section' }, 'Section', [
        { parentId: last, slot: 'content', index: 0 },
        { parentId: last, slot: 'content', index: 1 },
        { parentId: null, index: end }
      ]);
      // Under the last row: after the last section, at the page's end.
      expect(await aim(words, 0.8)).toMatchObject({ at: { owner, parentId: null, index: end }, refused: null });
      expect(await classes(words)).toContain('drop-after');
      // Its line at the top level, where sections are, not at the row's own depth.
      expect(await row(words).getAttribute('style')).toMatch(/--drop-depth: 0(;|$)/);
      expect(await treeDrop()).toEqual({ owner, parentId: null, before: null, own: 0 });
      // Over its top half, a place inside the section still, which takes no section.
      expect(await aim(words, 0.2)).toMatchObject({ at: null, refused: SECTION_TOP });
      await page.evaluate('window.letGo()');
    });

    it('takes a section at the page’s end from under an open, empty last section’s slot row', async () => {
      const home = state.site.homePageId;
      const owner = { kind: 'page' as const, id: home };
      const added = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }]);
      const last = added.results[0].nodeId as string;
      const s = added.state;
      await push(s);
      // Selected, so the tree shows its row; a selection opens only the branches around it.
      await pick(last);
      await row(last).waitFor();
      const end = s.pages[home].rootIds.length;
      await dragOf({ state: s, owner }, { componentId: 'layout.section' }, 'Section', [
        { parentId: last, slot: 'content', index: 0 },
        { parentId: null, index: end }
      ]);
      // Held over the closed section, it opens onto its empty Content slot.
      expect(await aim(last, 0.4)).toMatchObject({ at: null, refused: SECTION_TOP });
      await expect.poll(() => row(last).getAttribute('aria-expanded'), { timeout: 3000 }).toBe('true');
      const content = page.locator(`.layers-tree [data-row="page:${home}:${last}:slot:content"]`);
      await content.waitFor();
      const b = (await content.boundingBox())!;
      const at = (f: number) =>
        page.evaluate<{ at: unknown; refused: string | null } | null>(`window.aimAt(${b.x + b.width / 2}, ${b.y + b.height * f})`);
      expect(await at(0.8)).toMatchObject({ at: { owner, parentId: null, index: end }, refused: null });
      expect(await content.getAttribute('class')).toContain('drop-after');
      expect(await treeDrop()).toEqual({ owner, parentId: null, before: null, own: 0 });
      // Over its top half, into the slot, which is empty (#6417).
      expect(await at(0.2)).toMatchObject({ at: { owner, parentId: last, slot: 'content', index: 0 }, refused: null });
      expect(await content.getAttribute('class')).toContain('drop-inside');
      await page.evaluate('window.letGo()');
    });

    it('lets go of a place whose row leaves the tree while it is aimed at', async () => {
      const p = await withSection();
      await pick(p.words);
      await row(p.grid).waitFor();
      await dragOf(p, { primitive: 'paragraph' }, 'Paragraph', [{ parentId: p.grid, index: 1 }]);
      expect(await aim(p.grid, 0.5)).toMatchObject({ at: { parentId: p.grid, index: 1 }, refused: null });
      expect(await treeDrop()).toMatchObject({ parentId: p.grid });
      // A live edit takes the Grid away under the pointer.
      await push(applyOperations(p.state, [{ type: 'node.remove', owner: p.owner, nodeId: p.grid }]).state);
      await row(p.grid).waitFor({ state: 'detached' });
      expect(await treeDrop()).toBeNull();
      await page.evaluate('window.letGo()');
    });

    it('lets go of what dragged layers showed when a live edit takes them out of the tree', async () => {
      const p = await withSection();
      const fire = (type: string, id: string, at = 0.5) =>
        page.evaluate(`(() => {
          const el = document.querySelector('.layers-tree [role="treeitem"][data-node="${id}"]');
          const r = el.getBoundingClientRect();
          el.dispatchEvent(new DragEvent('${type}', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer(), clientX: r.x + r.width / 2, clientY: r.y + r.height * ${at} }));
        })()`);
      await fire('dragstart', p.next);
      await fire('dragover', p.section, 0.1);
      expect(await treeDrop()).toMatchObject({ parentId: null, before: p.section, skip: [p.next] });
      await push(applyOperations(p.state, [{ type: 'node.remove', owner: p.owner, nodeId: p.next }]).state);
      await row(p.next).waitFor({ state: 'detached' });
      await expect.poll(treeDrop).toBeNull();
      // The drag ended with them: held over a row again, nothing is shown.
      await fire('dragover', p.section, 0.1);
      expect(await treeDrop()).toBeNull();
    });

    it('aims a drag held still again when the tree draws new rows under it', async () => {
      const p = await withSection();
      await page.evaluate('window.setInsertDragging(true)');
      await dragOf(p, { primitive: 'paragraph' }, 'Paragraph', []);
      await aim(p.next, 0.5);
      // Off the rows for now, the drag still going.
      await page.evaluate('window.letGo()');
      await page.evaluate('window.log.refreshed = 0');
      await pick(p.words);
      await row(p.words).waitFor();
      await expect.poll(() => page.evaluate<number>('window.log.refreshed')).toBeGreaterThan(0);
      await page.evaluate('window.setInsertDragging(false)');
      await page.evaluate('window.letGo()');
    });

    it('shows a slot a moved layer doesn’t fit refused before the drop, on the row and the page', async () => {
      const p = await withSplit();
      await pick(p.words);
      await row(p.grid).waitFor();
      const fire = (type: string, sel: string, at = 0.5) =>
        page.evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(sel)});
          const r = el.getBoundingClientRect();
          el.dispatchEvent(new DragEvent('${type}', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer(), clientX: r.x + r.width / 2, clientY: r.y + r.height * ${at} }));
        })()`);
      const node = (id: string) => `.layers-tree [role="treeitem"][data-node="${id}"]`;
      const slotRow = (slot: string) => `.layers-tree [data-row="page:${p.owner.id}:${p.split}:slot:${slot}"]`;
      await fire('dragstart', node(p.grid));
      // Held over the closed placement, it opens onto its slots.
      await fire('dragover', node(p.split));
      await expect.poll(() => row(p.split).getAttribute('aria-expanded'), { timeout: 3000 }).toBe('true');
      await page.locator(slotRow('sidebar')).waitFor();
      // The Sidebar takes text only: a Grid is refused there before it is dropped, and the page draws no line.
      await fire('dragover', slotRow('sidebar'));
      expect(await treeDrop()).toMatchObject({ parentId: p.split, slot: 'sidebar', refused: true });
      expect(await page.locator(slotRow('sidebar')).getAttribute('class')).toContain('drop-refused');
      expect(await page.locator(`${slotRow('sidebar')} [data-testid="layer-drop-reason"]`).count()).toBe(1);
      // A live edit lets the Sidebar take anything: asked again, it takes the Grid now.
      const loose = structuredClone(p.state);
      const def = loose.pages[p.owner.id].nodes[p.split];
      if (def.kind === 'instance') delete loose.components[def.definitionId].slots!.sidebar.primitives;
      await push(loose);
      await fire('dragover', slotRow('sidebar'));
      await expect.poll(treeDrop).toEqual({ owner: p.owner, parentId: p.split, slot: 'sidebar', before: null, skip: [p.grid] });
      expect(await page.locator(slotRow('sidebar')).getAttribute('class')).not.toContain('drop-refused');
      await fire('dragleave', slotRow('sidebar'));
      // The first update over a row is its dragenter alone, all a row scrolled under the pointer may get (#4167).
      await page.evaluate(`window.emptyLabel = document.querySelector(${JSON.stringify(`${slotRow('main')} .layer-slot-empty`)})`);
      await fire('dragenter', slotRow('main'));
      expect(await treeDrop()).toEqual({ owner: p.owner, parentId: p.split, slot: 'main', before: null, skip: [p.grid] });
      await expect.poll(() => page.locator(slotRow('main')).getAttribute('class')).toContain('drop-inside');
      // Its Empty label is hidden but still in the row: the drag may be over it, and the release goes there.
      expect(await page.evaluate('[window.emptyLabel.isConnected, window.emptyLabel.hidden]')).toEqual([true, true]);
      // Dropped, nothing it showed stays.
      await fire('drop', slotRow('main'));
      expect(await treeDrop()).toBeNull();
      await fire('dragend', node(p.grid));
    });

    it('takes a tile at the top of an empty page, from the page’s empty body', async () => {
      const home = state.site.homePageId;
      const owner = { kind: 'page' as const, id: home };
      const empty = structuredClone(state);
      empty.pages[home].rootIds = [];
      empty.pages[home].nodes = {};
      await page.evaluate(`(() => {
        const { snapshot } = window.store.getState();
        window.store.setState({ snapshot: { ...snapshot, state: ${JSON.stringify(empty).replace(/</g, '\\u003c')}, revision: snapshot.revision + 1 } });
      })()`);
      const body = page.locator('.layers-tree [data-empty-drop="page"]');
      await body.waitFor();
      await dragOf({ state: empty, owner }, { componentId: 'layout.section' }, 'Section', [{ parentId: null, index: 0 }]);
      const b = (await body.boundingBox())!;
      const aimed = await page.evaluate<{ at: unknown; refused: string | null; label: string } | null>(
        `window.aimAt(${b.x + b.width / 2}, ${b.y + b.height / 2})`
      );
      expect(aimed).toMatchObject({ at: { owner, parentId: null, index: 0 }, refused: null });
      expect(aimed!.label).toMatch(/^Section at the top of /);
      expect(await body.getAttribute('class')).toContain('drop-inside');
      expect(await treeDrop()).toEqual({ owner, parentId: null, before: null, own: 0 });
      await page.evaluate('window.letGo()');
      expect(await body.getAttribute('class')).not.toContain('drop-inside');
      expect(await treeDrop()).toBeNull();
    });

    it('opens Layers from its rail button once a tile from Insert is held over it, and not otherwise', async () => {
      await page.evaluate('window.mountRail()');
      const button = page.locator('[data-rail="layers"]');
      await button.waitFor();
      const tab = () => storeRead<string>('`${s.leftTab}:${s.layersView}`');
      await store(`{ leftTab: 'insert', layersView: 'outline' }`);
      // No drag: a pointer passing over it opens nothing.
      await button.hover();
      await page.waitForTimeout(600);
      expect(await tab()).toBe('insert:outline');
      await page.mouse.move(0, 0);
      await page.evaluate('window.setInsertDragging(true)');
      await button.hover();
      await expect.poll(tab, { timeout: 3000 }).toBe('layers:layers');
      await page.evaluate('window.setInsertDragging(false)');
    });
  });
});

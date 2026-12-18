/**
 * A large collection's list in Content's main area, in a real browser (#4303): only the rows in and near the writer's
 * view are in the page, however many records the collection holds, and the keyboard, the find's Escape, the focus
 * handed on from a record taken away, the way back from a record far down, and the list's place kept while another
 * view has the writer's, still reach every record, drawn or not.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { entryListView } from '../../src/renderer/src/lib/entry-list';
import { appCss } from './control-heights';
// Imported only so a change to the list reaches this test through the import graph (test:changed runs the tests a
// branch's changes reach). The page bundles them for the browser below.
import '../../src/renderer/src/panels/EntryList.tsx?raw';
import '../../src/renderer/src/components/WindowedRows.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://entry-list-window.test';
/** A box on the page, as getBoundingClientRect gives it. */
type Box = { top: number; bottom: number; height: number };
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostWriter } from ${src('renderer/src/panels/PostWriter')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { applyOperations } from ${src('pipeline/apply')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks(window.__packs);',
  'window.mount = (state) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  // No sidebar is mounted here, so it is hidden: the main list then offers the status filter itself, which a sidebar on
  // screen would offer as its scopes instead (#5910).
  "    leftTab: null, workspace: 'posts', post: null, postView: 'write', contentCollection: 'team', contentIndex: false",
  '  }));',
  // The writer, hidden while another workspace or view has its place, as the editor hides it (never unmounted).
  '  const Writer = () => {',
  '    const [hidden, setHidden] = useState(false);',
  '    window.setHidden = (v) => flushSync(() => setHidden(v));',
  "    return h('div', { id: 'writer' }, h(PostWriter, { hidden }), h('button', { id: 'elsewhere' }, 'Elsewhere'));",
  '  };',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(Writer)));",
  '};',
  // Main's side of an edit: applied by the engine, the project sent on.
  'window.edit = async (batch) => {',
  '  const s = useStore.getState().snapshot;',
  '  const r = applyOperations(s.state, batch.operations);',
  '  const revision = s.revision + 1;',
  '  useStore.setState({ snapshot: { ...s, state: r.state, revision } });',
  '  return { ok: true, revision, results: r.results };',
  '};',
  'window.so = {',
  '  post: () => useStore.getState().post?.entryId ?? null,',
  '  close: () => flushSync(() => useStore.setState({ post: null })),',
  '  open: (entryId) => flushSync(() => useStore.setState({ post: { collectionId: "team", entryId } })),',
  '  set: (patch) => flushSync(() => useStore.setState(patch)),',
  '  picked: () => useStore.getState().contentPicked,',
  // The project changed elsewhere (a sync, a collaborator, an Undo): the record taken away.
  '  remove: (entryId) => { const s = useStore.getState().snapshot; const state = applyOperations(s.state, [{ type: "entry.remove", collectionId: "team", entryId }]).state; flushSync(() => useStore.setState({ snapshot: { ...s, state, revision: s.revision + 1 } })); }',
  '};'
].join('\n');

const BRIDGE = `
  const answers = {
    'project.apply': (batch) => window.edit(batch)
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (answers[path] ? answers[path](...args) : path === 'on' ? () => {} : Promise.resolve(undefined))
  });
  window.builder = any('');
`;

/** The writer's place in the editor, as tall as a short window: its list scrolls under the find. */
const FRAME = `#root, #writer { width: 900px; height: 640px; display: flex; flex-direction: column; } .post-writer { min-height: 0; }`;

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
        name: 'entry-list-window',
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

const RECORDS = 600;
const id = (n: number) => `en_r${String(n).padStart(4, '0')}`;
/** A Team of RECORDS members, every 50th a draft; one far down the list has a name of its own, for the find. And a
 *  collection of Partners, to be listed in between. */
function team(): ProjectState {
  const ops: EditOperation[] = [
    {
      type: 'collection.create',
      collectionId: 'team',
      name: 'Team',
      kind: 'structured',
      singularName: 'Team member',
      route: '/team/',
      fields: {}
    } as EditOperation
  ];
  for (let n = 1; n <= RECORDS; n++)
    ops.push({
      type: 'entry.create',
      collectionId: 'team',
      entryId: id(n),
      title: n === 450 ? 'Zebra Quist' : `Member ${n}`,
      draft: n % 50 === 0
    } as EditOperation);
  ops.push(
    {
      type: 'collection.create',
      collectionId: 'partners',
      name: 'Partners',
      kind: 'structured',
      singularName: 'Partner',
      route: '/partners/',
      fields: {}
    } as EditOperation,
    { type: 'entry.create', collectionId: 'partners', entryId: 'en_mill', title: 'Mill Works' } as EditOperation
  );
  return applyOperations(createStarterState('business', 'Riverside Studio', false), ops).state;
}

describe.skipIf(!browserInstalled)("a large collection's list in Content's main area (#4303)", { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const state = team();
  /** Every record, in the order the list shows them. */
  const ORDER = entryListView(state.collections.team, '', 'all', state.collections, { authors: state.authors }).rows.map((r) => r.id);
  const ZEBRA = ORDER.indexOf(id(450));

  const so = <R = unknown>(name: string, arg?: unknown): Promise<R> =>
    page.evaluate(([name, arg]) => (globalThis as unknown as { so: Record<string, (a: unknown) => unknown> }).so[name](arg), [
      name,
      arg
    ] as const) as Promise<R>;
  async function mount() {
    await page.evaluate((state) => (globalThis as unknown as { mount(s: unknown): void }).mount(state), state as unknown);
    await page.locator('[role="option"]').first().waitFor();
  }
  const setHidden = (v: boolean) => page.evaluate((v) => (globalThis as unknown as { setHidden(v: boolean): void }).setHidden(v), v);
  const drawn = () => page.locator('[role="option"]').count();
  const find = () => page.locator('input[aria-label^="Find "]');
  const body = () => page.locator('.entry-list-scroll');
  /** The record whose row has the focus, and its place in the list. */
  const focused = () =>
    page.evaluate(() => {
      const el = (
        globalThis as unknown as {
          document: {
            activeElement: { dataset?: Record<string, string>; getAttribute?(n: string): string | null; tagName?: string } | null;
          };
        }
      ).document.activeElement;
      return { entry: el?.dataset?.entry ?? el?.tagName ?? null, pos: el?.getAttribute?.('aria-posinset') ?? null };
    });
  /** Whether a record's row is in the page, wholly inside the list's view and clear of the find over it. */
  const inView = (entry: string) =>
    page.evaluate((entry) => {
      const doc = (globalThis as unknown as { document: { querySelector(s: string): { getBoundingClientRect(): Box } | null } }).document;
      const row = doc.querySelector(`[data-entry="${entry}"]`);
      const box = doc.querySelector('.entry-list-scroll');
      const tools = doc.querySelector('.entry-list-tools');
      if (!row || !box || !tools) return false;
      const r = row.getBoundingClientRect();
      return r.height > 0 && r.top >= tools.getBoundingClientRect().bottom - 1 && r.bottom <= box.getBoundingClientRect().bottom + 1;
    }, entry);
  /** Scroll the list: halfway, to its end, or to a place in px; and where it is scrolled to. */
  const scroll = (to: 'half' | 'end' | number) =>
    body().evaluate((el, to) => {
      const b = el as unknown as { scrollTop: number; scrollHeight: number };
      b.scrollTop = to === 'half' ? b.scrollHeight / 2 : to === 'end' ? b.scrollHeight : to;
    }, to);
  const scrolled = () => body().evaluate((el) => (el as unknown as { scrollTop: number }).scrollTop);
  /** Two frames of the page's, so what a frame does has been drawn. */
  const frames = () =>
    page.evaluate(() => {
      const page = globalThis as unknown as { requestAnimationFrame(f: () => void): number };
      return new Promise<void>((r) => page.requestAnimationFrame(() => page.requestAnimationFrame(r)));
    });
  /** The rows drawn, in the page's order: each one's record, its place and the list's size as it says them, where its
   *  top is from the view's, and whether it is in the view under the find. */
  const rows = () =>
    page.locator('[role="option"]').evaluateAll((els) =>
      els.map((el) => {
        const row = el as unknown as {
          dataset: Record<string, string>;
          getAttribute(n: string): string | null;
          getBoundingClientRect(): Box;
          ownerDocument: { querySelector(s: string): { getBoundingClientRect(): Box } };
        };
        const view = row.ownerDocument.querySelector('.entry-list-scroll').getBoundingClientRect();
        const under = row.ownerDocument.querySelector('.entry-list-tools').getBoundingClientRect().bottom;
        const r = row.getBoundingClientRect();
        return {
          entry: row.dataset.entry,
          pos: Number(row.getAttribute('aria-posinset')),
          size: Number(row.getAttribute('aria-setsize')),
          top: r.top - view.top,
          shown: r.height > 0 && r.bottom > under + 1 && r.top < view.bottom - 1
        };
      })
    );
  /** Whether every row drawn is the record at its place in `want`, says the list holds `want.length`, and some show. */
  const drawsOf = async (want: string[]) => {
    const all = await rows();
    return all.some((r) => r.shown) && all.every((r) => r.size === want.length && want[r.pos - 1] === r.entry);
  };
  /** Whether some rows are in the view, and all of those are between places `from` and `to`. */
  const inRange = async (from: number, to: number) => {
    const shown = (await rows()).filter((r) => r.shown);
    return shown.length > 0 && shown.every((r) => r.pos > from && r.pos < to);
  };
  /** The first record in the view under the find, and where its row's top is. */
  const firstShown = async () => {
    const r = (await rows()).find((r) => r.shown);
    return r ? { entry: r.entry, top: Math.round(r.top) } : null;
  };

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    context.setDefaultTimeout(10_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const css = `${appCss('panels/PostsPanel.css', 'panels/EntryList.css')}\n${FRAME}`;
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script>${BRIDGE}window.__packs = ${JSON.stringify(listThemes()).replace(/</g, '\\u003c')};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('draws only the rows near the view, each saying its place in the whole list, as it is scrolled and found', async () => {
    await mount();
    expect(ORDER).toHaveLength(RECORDS);
    await expect.poll(drawn).toBeLessThan(60);
    expect(await drawsOf(ORDER)).toBe(true);
    expect((await rows())[0]).toMatchObject({ entry: ORDER[0], pos: 1, size: RECORDS });
    expect(await page.locator(`[data-entry="${ORDER[RECORDS - 1]}"]`).count()).toBe(0);
    // The scroller is as tall as the whole list, so its scrollbar is the whole list's.
    expect(await body().evaluate((el) => (el as unknown as { scrollHeight: number }).scrollHeight)).toBeGreaterThan(RECORDS * 30);
    await scroll('half');
    await expect.poll(() => inRange(150, 450)).toBe(true);
    expect(await drawsOf(ORDER)).toBe(true);
    expect(await drawn()).toBeLessThan(60);
    await scroll('end');
    await expect.poll(() => inView(ORDER[RECORDS - 1])).toBe(true);
    expect(await drawsOf(ORDER)).toBe(true);
    expect(await drawn()).toBeLessThan(60);
    // Every row drawn but the list's first has its hairline, the first after a spacer too; Draft's column is as wide on
    // a published row as on a draft, so the columns hold wherever the list is.
    const columns = () =>
      page
        .locator('.entry-list-status')
        .evaluateAll((els) => [
          ...new Set(
            els.map((e) => Math.round((e as unknown as { getBoundingClientRect(): { width: number } }).getBoundingClientRect().width))
          )
        ]);
    expect(await columns()).toHaveLength(1);
    // A find draws only the rows it keeps, at their places in what it found.
    await scroll(0);
    await find().fill('Member 1');
    const found = entryListView(state.collections.team, 'Member 1', 'all', state.collections, { authors: state.authors }).rows.map(
      (r) => r.id
    );
    expect(found.length).toBeGreaterThan(100);
    await expect.poll(() => drawsOf(found)).toBe(true);
    expect(await drawn()).toBeLessThan(60);
  });

  it('offers no picking or row options while no sidebar is on screen to act on them (#5910)', async () => {
    await mount();
    const listbox = page.getByRole('listbox');
    expect(await listbox.getAttribute('aria-multiselectable')).toBeNull();
    expect(await page.locator('.entry-list-pick').count()).toBe(0);
    const first = page.locator('[role="option"]').first();
    expect(await first.getAttribute('aria-keyshortcuts')).toBeNull();
    await first.focus();
    await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+a`);
    expect(await so('picked')).toBeNull();
    expect(await page.locator('[data-testid="entry-list-bulk-actions"]').count()).toBe(0);
    // Space opens the entry, as Enter does, in a list that picks nothing.
    await page.keyboard.press('Space');
    await expect.poll(() => so('post')).toBe(ORDER[0]);
    expect(await so('picked')).toBeNull();
  });

  it('moves the focus over every record with the arrows, Home and End, drawn or not, and up to the find from the first', async () => {
    await mount();
    await page.locator('[role="option"]').first().focus();
    // Scrolled away from the focused row: it stays in the page (the list's tab stop), and Down reaches the row after it,
    // which is not.
    await scroll('half');
    await expect.poll(() => page.locator(`[data-entry="${ORDER[1]}"]`).count()).toBe(0);
    expect(await page.locator(`[data-entry="${ORDER[0]}"]`).count()).toBe(1);
    await page.keyboard.press('ArrowDown');
    await expect.poll(focused).toEqual({ entry: ORDER[1], pos: '2' });
    expect(await inView(ORDER[1])).toBe(true);
    await page.keyboard.press('End');
    await expect.poll(focused).toEqual({ entry: ORDER[RECORDS - 1], pos: String(RECORDS) });
    expect(await inView(ORDER[RECORDS - 1])).toBe(true);
    await scroll(0);
    await expect.poll(() => page.locator(`[data-entry="${ORDER[RECORDS - 2]}"]`).count()).toBe(0);
    // The row with the focus keeps the list's one tab stop, scrolled out of view as it is.
    expect(
      await page
        .locator('[role="option"][tabindex="0"]')
        .evaluateAll((els) => els.map((e) => (e as unknown as { dataset: Record<string, string> }).dataset.entry))
    ).toEqual([ORDER[RECORDS - 1]]);
    await page.keyboard.press('ArrowUp');
    await expect.poll(focused).toEqual({ entry: ORDER[RECORDS - 2], pos: String(RECORDS - 1) });
    await page.keyboard.press('Home');
    await expect.poll(focused).toEqual({ entry: ORDER[0], pos: '1' });
    // One tab stop, wherever focus has been.
    expect(await page.locator('[role="option"][tabindex="0"]').count()).toBe(1);
    // Up from the first goes back to the find, and Down from the find into the list again.
    await page.keyboard.press('ArrowUp');
    await expect.poll(focused).toEqual({ entry: 'INPUT', pos: null });
    await page.keyboard.press('ArrowDown');
    await expect.poll(focused).toEqual({ entry: ORDER[0], pos: '1' });
    // Focus only: nothing was opened.
    expect(await so('post')).toBe(null);
    expect(await drawn()).toBeLessThan(80);
  });

  it('keeps a found row focused, in its place in the whole list, once Escape leaves the find', async () => {
    await mount();
    await find().fill('Zebra');
    await expect.poll(drawn).toBe(1);
    await page.keyboard.press('ArrowDown');
    await expect.poll(focused).toEqual({ entry: id(450), pos: '1' });
    await page.keyboard.press('Escape');
    await expect.poll(focused).toEqual({ entry: id(450), pos: String(ZEBRA + 1) });
    expect(await find().inputValue()).toBe('');
    await expect.poll(() => inView(id(450))).toBe(true);
    expect(await drawsOf(ORDER)).toBe(true);
    expect(await drawn()).toBeLessThan(60);
  });

  it('hands focus to the row now in the place of a focused record taken away, drawn or not', async () => {
    await mount();
    await page.locator('[role="option"]').first().focus();
    await page.keyboard.press('End');
    await expect.poll(focused).toEqual({ entry: ORDER[RECORDS - 1], pos: String(RECORDS) });
    // The last record goes: the one before it, now the last, takes the focus.
    await so('remove', ORDER[RECORDS - 1]);
    await expect.poll(focused).toEqual({ entry: ORDER[RECORDS - 2], pos: String(RECORDS - 1) });
    // Far up the list, with the row after it out of the page: that row takes the focus, at the place it now has.
    await page.keyboard.press('Home');
    await expect.poll(focused).toEqual({ entry: ORDER[0], pos: '1' });
    await scroll('end');
    await expect.poll(() => page.locator(`[data-entry="${ORDER[1]}"]`).count()).toBe(0);
    await so('remove', ORDER[0]);
    await expect.poll(focused).toEqual({ entry: ORDER[1], pos: '1' });
    expect(await inView(ORDER[1])).toBe(true);
    // Midway down, the list then scrolled to its end: the record after it, not drawn, takes its place and the focus.
    await scroll('half');
    await expect.poll(() => inRange(150, 450)).toBe(true);
    const mid = (await rows()).find((r) => r.shown)!;
    await page.locator(`[data-entry="${mid.entry}"]`).focus();
    const after = ORDER[ORDER.indexOf(mid.entry!) + 1];
    await scroll('end');
    await expect.poll(() => page.locator(`[data-entry="${after}"]`).count()).toBe(0);
    await so('remove', mid.entry);
    await expect.poll(focused).toEqual({ entry: after, pos: String(mid.pos) });
    expect(await inView(after)).toBe(true);
  });

  it('comes back from a record far down the list with its row in view and focused', async () => {
    await mount();
    await page.locator('[role="option"]').first().focus();
    await page.keyboard.press('End');
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowUp');
    const far = ORDER[RECORDS - 4];
    await expect.poll(focused).toEqual({ entry: far, pos: String(RECORDS - 3) });
    await page.keyboard.press('Enter');
    await expect.poll(() => so('post')).toBe(far);
    await expect.poll(() => page.locator('.entry-list').count()).toBe(0);
    // Closed, with focus gone with the writer it was in: the list again, scrolled to that row, with the focus on it.
    await page.evaluate(() => (globalThis as unknown as { document: { activeElement: { blur(): void } } }).document.activeElement.blur());
    await so('close');
    await expect.poll(focused).toEqual({ entry: far, pos: String(RECORDS - 3) });
    await expect.poll(() => inView(far)).toBe(true);
    expect(await drawn()).toBeLessThan(60);
  });

  it('keeps its find and the rows it showed while another view has the writer’s place', async () => {
    await mount();
    await scroll(9000);
    await expect.poll(() => inRange(100, RECORDS + 1)).toBe(true);
    await frames();
    const before = await firstShown();
    expect(before).not.toBe(null);
    const top = await scrolled();
    expect(top).toBeGreaterThan(0);
    // Focus somewhere else meanwhile: never taken back by the list.
    await page.locator('#elsewhere').focus();
    await setHidden(true);
    expect(await page.locator('.entry-list').count()).toBe(0);
    await frames();
    await setHidden(false);
    await expect.poll(firstShown).toEqual(before);
    expect(await drawsOf(ORDER)).toBe(true);
    expect(await drawn()).toBeLessThan(60);
    expect(await focused()).toEqual({ entry: 'BUTTON', pos: null });
    // Its first row gone meanwhile: scrolled as far as it was, about the rows that were there.
    await setHidden(true);
    await so('remove', before!.entry);
    await setHidden(false);
    await expect.poll(async () => Math.abs((await scrolled()) - top)).toBeLessThan(80);
    await expect.poll(() => inRange(100, RECORDS)).toBe(true);
    // A find and a filter are kept too, with the rows they found.
    await scroll(0);
    await find().fill('Member 2');
    await page.getByRole('radio', { name: /^Drafts/ }).click();
    const team = structuredClone(state.collections.team);
    delete team.entries[before!.entry!];
    const drafts = entryListView(team, 'Member 2', 'drafts', state.collections, { authors: state.authors }).rows.map((r) => r.id);
    expect(drafts.length).toBeGreaterThan(0);
    await expect.poll(() => drawsOf(drafts)).toBe(true);
    await setHidden(true);
    await setHidden(false);
    await expect.poll(() => find().inputValue()).toBe('Member 2');
    expect(await page.getByRole('radio', { name: /^Drafts/ }).getAttribute('aria-checked')).toBe('true');
    await expect.poll(() => drawsOf(drafts)).toBe(true);
  });

  it('starts afresh for another collection listed meanwhile, and for an entry opened from elsewhere', async () => {
    await mount();
    await find().fill('Member 2');
    await page.getByRole('radio', { name: /^Ready/ }).click();
    // Another collection listed, then this one again: unfound and unfiltered.
    await so('set', { contentCollection: 'partners' });
    await expect.poll(() => page.locator('h2').first().innerText()).toBe('Partners');
    await so('set', { contentCollection: 'team' });
    await expect.poll(() => page.locator('h2').first().innerText()).toBe('Team');
    expect(await find().inputValue()).toBe('');
    expect(await page.getByRole('radio', { name: /^All/ }).getAttribute('aria-checked')).toBe('true');
    // A draft opened from elsewhere (the sidebar, a new entry made) while Ready is chosen: closed, the list shows it.
    await page.getByRole('radio', { name: /^Ready/ }).click();
    await so('open', id(100));
    await expect.poll(() => page.locator('.entry-list').count()).toBe(0);
    await so('close');
    await expect.poll(() => page.getByRole('radio', { name: /^All/ }).getAttribute('aria-checked')).toBe('true');
    // So does one opened while another view covers the list, kept as it was: shown again after, the list starts afresh.
    await page.getByRole('radio', { name: /^Ready/ }).click();
    await setHidden(true);
    await so('open', id(100));
    await so('close');
    await setHidden(false);
    await expect.poll(() => page.getByRole('radio', { name: /^All/ }).getAttribute('aria-checked')).toBe('true');
  });

  it('keeps a row’s check as far from its picture or glyph as the row’s columns are from one another (#6923)', async () => {
    await mount();
    await so('set', { leftTab: 'posts' });
    await page.locator('.entry-list-pick').first().waitFor();
    /** The first row's spacing in px, and where every drawn row's text starts. */
    const spacing = () =>
      page.locator('[role="listbox"]').evaluate((list) => {
        type El = { getBoundingClientRect(): { left: number; right: number; width: number; height: number } };
        const root = list as unknown as { querySelector(s: string): El; querySelectorAll(s: string): Iterable<El> };
        const box = (s: string) => root.querySelector(`[role="option"] ${s}`).getBoundingClientRect();
        const row = root.querySelector('[role="option"]').getBoundingClientRect();
        const [check, pick, thumb, text] = ['.entry-list-check', '.entry-list-pick', '.entry-list-thumb', '.entry-list-text'].map(box);
        return {
          target: [pick.width, pick.height],
          checkStart: check.left - row.left,
          checkToThumb: thumb.left - check.right,
          thumbToText: text.left - thumb.right,
          targetPastThumb: Math.max(0, pick.right - thumb.left),
          textStarts: new Set([...root.querySelectorAll('.entry-list-text')].map((e) => e.getBoundingClientRect().left)).size
        };
      });
    const spaced = (gap: number, pad: number) => ({
      target: [24, 24],
      checkStart: pad,
      checkToThumb: gap,
      thumbToText: gap,
      targetPastThumb: 0,
      textStarts: 1
    });
    /** The list as one with pictures draws it: only the classes differ in what sizes the columns. */
    const picture = (on: boolean) =>
      page.locator('[role="listbox"]').evaluate((list, on) => {
        (list as unknown as { classList: { toggle(c: string, on: boolean): void } }).classList.toggle('pictured', on);
      }, on);
    const wide = spaced(14, 10);
    expect(await spacing()).toEqual(wide);
    await picture(true);
    expect(await spacing()).toEqual(wide);
    // A narrow writer closes the columns up, the check with them.
    await page.addStyleTag({ content: '#root, #writer { width: 600px; }' });
    const narrow = spaced(10, 8);
    await expect.poll(spacing).toEqual(narrow);
    await picture(false);
    expect(await spacing()).toEqual(narrow);
  });
});

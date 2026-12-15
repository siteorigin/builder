/**
 * A collection's Table view in Content's main area, in a real browser (#5202): chosen beside List and kept for the
 * collection, only the rows near the view drawn, sorted by a heading, moved over by the arrows, and a cell changed in
 * place with Enter, saved as one `entry.update` (focus moving down), put back with Escape, and refused beside the cell
 * when the value is not one the field takes. A synced collection's table changes nothing.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { entryListView } from '../../src/renderer/src/lib/entry-list';
import { appCss } from './control-heights';
// Imported only so a change to the table reaches this test through the import graph (test:changed runs the tests a
// branch's changes reach). The page bundles them for the browser below.
import '../../src/renderer/src/panels/EntryList.tsx?raw';
import '../../src/renderer/src/panels/EntryTable.tsx?raw';
import '../../src/renderer/src/lib/entry-table.ts?raw';
import '../../src/renderer/src/components/WindowedRows.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://entry-table.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostWriter } from ${src('renderer/src/panels/PostWriter')};`,
  `import { toggleSidebar, useStore } from ${src('renderer/src/store')};`,
  `import { applyOperations } from ${src('pipeline/apply')};`,
  `import { settleEdits } from ${src('renderer/src/lib/leave')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks(window.__packs);',
  'let root = null;',
  'window.batches = [];',
  'window.mount = (state) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', workspace: 'posts', post: null, postView: 'write', contentCollection: 'team', contentIndex: false",
  '  }));',
  "  root ??= createRoot(document.getElementById('root'));",
  "  flushSync(() => root.render(h('div', { id: 'writer' }, h(PostWriter, { hidden: false }))));",
  '};',
  'window.unmount = () => flushSync(() => root.render(null));',
  // Main's side of an edit: applied by the engine, the project sent on.
  'window.edit = async (batch) => {',
  '  window.batches.push(batch.operations);',
  '  const s = useStore.getState().snapshot;',
  '  const r = applyOperations(s.state, batch.operations);',
  '  const revision = s.revision + 1;',
  '  useStore.setState({ snapshot: { ...s, state: r.state, revision } });',
  '  return { ok: true, revision, results: r.results };',
  '};',
  'window.so = {',
  // Changed elsewhere (a collaborator, an Undo): the project moves on without this table sending anything.
  '  change: (op) => { const s = useStore.getState().snapshot; const state = applyOperations(s.state, [op]).state; flushSync(() => useStore.setState({ snapshot: { ...s, state, revision: s.revision + 1 } })); },',
  '  value: ({ entryId, field }) => useStore.getState().snapshot.state.collections.team.entries[entryId].values[field] ?? null,',
  '  post: () => useStore.getState().post?.entryId ?? null,',
  // The opening whose table has the sidebar put away (#5308).
  '  tableShown: () => useStore.getState().entryTableShown,',
  '  toggleSidebar: () => toggleSidebar(),',
  // A new entry begun in the sidebar, its title typed there.
  "  sidebarDraft: (title) => useStore.setState({ newEntry: { opening: 'w', collectionId: 'team', title, at: 'sidebar', busy: false, id: 99, seq: 1 } }),",
  // A section's jump to its drafts in Content (#3018).
  "  askDrafts: () => useStore.setState({ contentRequest: { opening: 'w', collectionId: 'team', kind: 'drafts', seq: 7 } }),",
  '  request: () => useStore.getState().contentRequest,',
  '  panels: (p) => useStore.setState(p),',
  '  modal: () => { const m = useStore.getState().modal; return m ? { kind: m.kind, target: m.target } : null; },',
  '  exported: () => window.exported ?? [],',
  '  draft: (entryId) => useStore.getState().snapshot.state.collections.team.entries[entryId].draft,',
  // Edits typed and not saved, as Save and Close Project count them.
  '  drafts: () => useStore.getState().drafting,',
  "  errors: () => useStore.getState().toasts.filter((t) => t.kind === 'error').map((t) => t.text),",
  '  copies: () => useStore.getState().toasts.flatMap((t) => (t.action?.copies ? [t.action.copies.text] : [])),',
  // What saving the project (Cmd+S) says could not be saved, the field typed in left as a save leaves it.
  '  settle: async () => { const r = await settleEdits(); r.finish(); window.refused = r.refused; return r.problems; },',
  // Keep editing: back to the field the settle found refusing.
  '  keepEditing: () => window.refused?.focus()',
  '};'
].join('\n');

const BRIDGE = `
  const answers = {
    'project.apply': (batch) => window.edit(batch),
    'project.exportCollectionCsv': (...args) => { (window.exported ??= []).push(args); return Promise.resolve({ ok: false }); }
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (answers[path] ? answers[path](...args) : path === 'on' ? () => {} : Promise.resolve(undefined))
  });
  window.builder = any('');
`;

const FRAME = `#root, #writer { width: 1000px; height: 640px; display: flex; flex-direction: column; } .post-writer { min-height: 0; }`;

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
        name: 'entry-table',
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

const RECORDS = 300;
const id = (n: number) => `en_r${String(n).padStart(4, '0')}`;
/** A Team of RECORDS members, each with a role, years and whether they lead; every 25th a draft. */
function team(synced = false): ProjectState {
  const ops: EditOperation[] = [
    {
      type: 'collection.create',
      collectionId: 'team',
      name: 'Team',
      kind: 'structured',
      singularName: 'Team member',
      route: '/team/',
      fields: {
        role: { type: 'string', label: 'Role', default: '' },
        years: { type: 'number', label: 'Years', default: 0, min: 0 },
        lead: { type: 'boolean', label: 'Lead', default: false }
      }
    } as EditOperation
  ];
  for (let n = 1; n <= RECORDS; n++)
    ops.push({
      type: 'entry.create',
      collectionId: 'team',
      entryId: id(n),
      title: `Member ${n}`,
      draft: n % 25 === 0,
      values: { role: n % 2 ? 'Potter' : 'Glazer', years: (n * 7) % 40 }
    } as EditOperation);
  const state = applyOperations(createStarterState('business', 'Riverside Studio', false), ops).state;
  if (synced) state.collections.team.settings = { ...state.collections.team.settings, sourceId: 'src_sheet' } as never;
  return state;
}

describe.skipIf(!browserInstalled)("a collection's Table view in Content's main area (#5202)", { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const state = team();
  const ORDER = entryListView(state.collections.team, '', 'all', state.collections, { authors: state.authors }).rows.map((r) => r.id);

  const so = <R = unknown>(name: string, arg?: unknown): Promise<R> =>
    page.evaluate(([name, arg]) => (globalThis as unknown as { so: Record<string, (a: unknown) => unknown> }).so[name](arg), [
      name,
      arg
    ] as const) as Promise<R>;
  const mount = (s: ProjectState = state) =>
    page.evaluate((s) => (globalThis as unknown as { mount(s: unknown): void }).mount(s), s as unknown);
  const batches = () => page.evaluate(() => (globalThis as unknown as { batches: unknown[][] }).batches);
  const grid = () => page.locator('table[role="grid"]');
  const cell = (entry: string, col: number) => page.locator(`tr[data-entry="${entry}"] > [data-col="${col}"]`);
  /** The column of a heading, by its label. */
  const colOf = (label: string) =>
    page
      .locator('thead th', { hasText: label })
      .first()
      .evaluate((th) => Number((th as unknown as { dataset: Record<string, string> }).dataset.col));
  /** Where keyboard focus is: the row and column of the cell holding it, and whether it is a cell's editor. */
  const focused = () =>
    page.evaluate(() => {
      const el = (
        globalThis as unknown as { document: { activeElement: { closest(s: string): { dataset: Record<string, string> } | null } | null } }
      ).document.activeElement;
      return {
        entry: el?.closest('tr')?.dataset.entry ?? null,
        col: Number(el?.closest('[data-col]')?.dataset.col ?? -1),
        editor: !!el?.closest('[data-editor]')
      };
    });
  /** The records of the rows drawn, in the page's order. */
  const drawnRows = () =>
    page
      .locator('tr[data-entry]')
      .evaluateAll((els) => els.map((e) => (e as unknown as { dataset: Record<string, string> }).dataset.entry));
  /** Two frames of the page's, so what a frame does has been drawn. */
  const frames = () =>
    page.evaluate(() => {
      const g = globalThis as unknown as { requestAnimationFrame(f: () => void): number };
      return new Promise<void>((r) => g.requestAnimationFrame(() => g.requestAnimationFrame(r)));
    });
  const toTable = async () => {
    await page.getByRole('radio', { name: 'Table' }).click();
    await grid().waitFor();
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

  it('is chosen beside List and kept for the collection, drawing only the rows near its view', async () => {
    await mount();
    await page.locator('[role="option"]').first().waitFor();
    await toTable();
    expect(await page.locator('thead th').allInnerTexts()).toEqual(['Open', 'Title', 'Status', 'Updated', 'Role', 'Years', 'Lead']);
    expect(await grid().getAttribute('aria-rowcount')).toBe(String(RECORDS + 1));
    await expect.poll(async () => (await drawnRows()).length).toBeLessThan(80);
    expect((await drawnRows())[0]).toBe(ORDER[0]);
    // Shown again: still a table.
    await page.evaluate(() => (globalThis as unknown as { unmount(): void }).unmount());
    await mount();
    await grid().waitFor();
    expect(await page.locator('[role="option"]').count()).toBe(0);
    await page.getByRole('radio', { name: 'List' }).click();
    await page.locator('[role="option"]').first().waitFor();
  });

  it('sorts by a heading, ascending, descending, then the list’s own order', async () => {
    await mount();
    await toTable();
    const years = await colOf('Years');
    const sortBy = page.locator(`thead th[data-col="${years}"] button`);
    const yearsOf = (n: number) => (n * 7) % 40;
    const by = (sign: number) =>
      [...ORDER].sort((a, b) => sign * (yearsOf(Number(a.slice(4))) - yearsOf(Number(b.slice(4)))) || ORDER.indexOf(a) - ORDER.indexOf(b));
    const byYears = by(1);
    // Rows alike keep the list's order either way.
    const byYearsDown = by(-1);
    await sortBy.click();
    expect(await page.locator(`thead th[data-col="${years}"]`).getAttribute('aria-sort')).toBe('ascending');
    await expect.poll(async () => (await drawnRows()).slice(0, 5)).toEqual(byYears.slice(0, 5));
    await sortBy.click();
    expect(await page.locator(`thead th[data-col="${years}"]`).getAttribute('aria-sort')).toBe('descending');
    await expect.poll(async () => (await drawnRows()).slice(0, 5)).toEqual(byYearsDown.slice(0, 5));
    await sortBy.click();
    expect(await page.locator(`thead th[data-col="${years}"]`).getAttribute('aria-sort')).toBeNull();
    await expect.poll(async () => (await drawnRows()).slice(0, 5)).toEqual(ORDER.slice(0, 5));
  });

  it('saves with Tab and moves across, and refuses a cell changed meanwhile until saved again', async () => {
    await mount();
    await toTable();
    const role = await colOf('Role');
    const years = await colOf('Years');
    await cell(ORDER[2], role).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('Kiln master');
    await page.keyboard.press('Tab');
    await expect.poll(focused).toEqual({ entry: ORDER[2], col: years, editor: false });
    expect(await so('value', { entryId: ORDER[2], field: 'role' })).toBe('Kiln master');
    // Shift+Tab saves and moves back.
    await page.keyboard.press('Enter');
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('3');
    await page.keyboard.press('Shift+Tab');
    await expect.poll(focused).toEqual({ entry: ORDER[2], col: role, editor: false });
    expect(await so('value', { entryId: ORDER[2], field: 'years' })).toBe(3);
    expect(await batches()).toHaveLength(2);
    // Someone else changes the role while it is being changed here: saving says so rather than writing over it.
    const before = await so<string>('value', { entryId: ORDER[2], field: 'role' });
    await page.keyboard.press('Enter');
    await so('change', { type: 'entry.update', collectionId: 'team', entryId: ORDER[2], values: { role: 'Head of kilns' } });
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('Thrower');
    await page.keyboard.press('Enter');
    await expect.poll(() => cell(ORDER[2], role).locator('[role="alert"]').innerText()).toMatch(/changed meanwhile to “Head of kilns”/);
    expect(await so('value', { entryId: ORDER[2], field: 'role' })).toBe('Head of kilns');
    expect(await batches()).toHaveLength(2);
    expect(await focused()).toEqual({ entry: ORDER[2], col: role, editor: true });
    // Save and Close Project count it as not saved.
    expect(await so('drafts')).toBe(1);
    // Saved again, knowingly, it replaces it, even typed back to what the cell first held.
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type(before);
    expect(await so('drafts')).toBe(1);
    await page.keyboard.press('Enter');
    await expect.poll(() => so('value', { entryId: ORDER[2], field: 'role' })).toBe(before);
    expect(await so('drafts')).toBe(0);
    // Changed meanwhile again and then left: the other change is kept, never saved over, and the value typed stays in its
    // cell with why, an unsaved draft, until it is saved or put back.
    await cell(ORDER[2], role).focus();
    await page.keyboard.press('Enter');
    await so('change', { type: 'entry.update', collectionId: 'team', entryId: ORDER[2], values: { role: 'Head of kilns' } });
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('Wedger');
    await page.keyboard.press('Enter');
    await expect.poll(() => cell(ORDER[2], role).locator('[role="alert"]').count()).toBe(1);
    await page.locator('input[aria-label^="Find "]').focus();
    await frames();
    expect(await so('value', { entryId: ORDER[2], field: 'role' })).toBe('Head of kilns');
    expect(await cell(ORDER[2], role).locator('input').inputValue()).toBe('Wedger');
    expect(await so('drafts')).toBe(1);
    expect(await batches()).toHaveLength(3);
    // Taking up another cell lets it go, said and offered back to copy.
    await cell(ORDER[4], role).focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => cell(ORDER[2], role).locator('[data-editor]').count()).toBe(0);
    const title = state.collections.team.entries[ORDER[2]].title;
    expect(await so('errors')).toContain(`Your change to Role for “${title}” wasn’t saved: Role changed meanwhile to “Head of kilns”.`);
    expect(await so<string[]>('copies')).toContain('Wedger');
    await page.keyboard.press('Escape');
    await expect.poll(focused).toEqual({ entry: ORDER[4], col: role, editor: false });
    expect(await so('drafts')).toBe(0);
    // Opened and left as it was, nothing is sent, whether by Enter or by leaving it.
    await cell(ORDER[4], role).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await cell(ORDER[5], role).dblclick();
    await page.locator('input[aria-label^="Find "]').focus();
    await expect.poll(() => cell(ORDER[5], role).locator('[data-editor]').count()).toBe(0);
    expect(await batches()).toHaveLength(3);
    // A choice is saved as text is, with Enter: picking it alone (an arrow key over it) sends nothing.
    const status = await colOf('Status');
    await so('change', { type: 'entry.update', collectionId: 'team', entryId: ORDER[7], draft: true });
    await cell(ORDER[7], status).focus();
    await page.keyboard.press('Enter');
    await cell(ORDER[7], status).locator('select').selectOption('published');
    await frames();
    expect(await batches()).toHaveLength(3);
    expect(await so('draft', ORDER[7])).toBe(true);
    // Saving the project saves it, the choice still open.
    expect(await so<string[]>('settle')).toEqual([]);
    await expect.poll(() => so('draft', ORDER[7])).toBe(false);
    // The keyboard is back on its cell.
    await expect.poll(focused).toEqual({ entry: ORDER[7], col: status, editor: false });
    expect(await batches()).toHaveLength(4);
    // The only row found, moved out of the find by another's change while its cell is half changed: not saved, but
    // offered back to copy.
    await page.locator('input[aria-label^="Find "]').fill('Member 300');
    await expect.poll(drawnRows).toHaveLength(1);
    const [only] = await drawnRows();
    const had = await so('value', { entryId: only, field: 'years' });
    await cell(only, years).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('2');
    await so('change', { type: 'entry.update', collectionId: 'team', entryId: only, title: 'Member three hundred' });
    await expect.poll(() => grid().count()).toBe(0);
    expect(await so('value', { entryId: only, field: 'years' })).toBe(had);
    await expect.poll(async () => (await so<string[]>('copies')).filter((t) => t === '2')).toEqual(['2']);
    await so('change', { type: 'entry.update', collectionId: 'team', entryId: only, title: 'Member 300' });
    await grid().waitFor();
    // Removed elsewhere while its cell is being changed (the table gives way to no matches): offered back once.
    await cell(only, role).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('Glaze lead');
    await so('change', { type: 'entry.remove', collectionId: 'team', entryId: only });
    await expect.poll(() => grid().count()).toBe(0);
    await expect.poll(async () => (await so<string[]>('copies')).filter((t) => t === 'Glaze lead')).toEqual(['Glaze lead']);
    expect(await so('drafts')).toBe(0);
  });

  it('keeps a row being changed while the find would drop it, and a cell it refused when List is chosen', async () => {
    await mount();
    await toTable();
    const years = await colOf('Years');
    await page.locator('input[aria-label^="Find "]').fill('Potter');
    await expect.poll(async () => (await drawnRows()).length).toBeGreaterThan(1);
    const [first, second] = await drawnRows();
    await cell(first, years).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('21');
    // Someone else moves it out of the find: it stays where it was, the value typed still in it.
    await so('change', { type: 'entry.update', collectionId: 'team', entryId: first, values: { role: 'Glazer' } });
    await frames();
    expect((await drawnRows()).slice(0, 2)).toEqual([first, second]);
    expect(await cell(first, years).locator('input').inputValue()).toBe('21');
    expect(await focused()).toEqual({ entry: first, col: years, editor: true });
    // Saved, it goes, as the find says.
    await page.keyboard.press('Enter');
    await expect.poll(() => so('value', { entryId: first, field: 'years' })).toBe(21);
    await expect.poll(drawnRows).not.toContain(first);
    // A value refused stays to correct; left (List chosen), it is put back and said so.
    const was = await so('value', { entryId: second, field: 'years' });
    await cell(second, years).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('many');
    await page.keyboard.press('Enter');
    await expect.poll(() => cell(second, years).locator('[role="alert"]').count()).toBe(1);
    expect(await so('drafts')).toBe(1);
    // Saving the project says it wasn't saved, and keeps it open to correct.
    expect(await so<string[]>('settle')).toHaveLength(1);
    expect(await cell(second, years).locator('input').inputValue()).toBe('many');
    expect(await so('drafts')).toBe(1);
    // Keep editing goes back to it.
    await page.locator('input[aria-label^="Find "]').focus();
    await so('keepEditing');
    await expect.poll(focused).toEqual({ entry: second, col: years, editor: true });
    await page.keyboard.press('Escape');
    await expect.poll(focused).toEqual({ entry: second, col: years, editor: false });
    // Refused again, then left for List: put back, and said so.
    await page.keyboard.press('Enter');
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('many');
    await page.keyboard.press('Enter');
    await expect.poll(() => cell(second, years).locator('[role="alert"]').count()).toBe(1);
    await page.getByRole('radio', { name: 'List' }).click();
    await expect.poll(() => grid().count()).toBe(0);
    expect((await so<string[]>('errors')).some((t) => /^Your change to Years for “Member \d+” wasn’t saved/.test(t))).toBe(true);
    expect(await so('drafts')).toBe(0);
    expect(await so('value', { entryId: second, field: 'years' })).toBe(was);
    // The notice offers the words back to copy.
    expect(await so('copies')).toContain('many');
    // Back in the Table, the same cell saved with a good value retires that notice; one about another cell stays.
    await page.getByRole('radio', { name: 'Table' }).click();
    await expect.poll(() => grid().count()).toBe(1);
    await cell(second, years).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('7');
    await page.keyboard.press('Enter');
    await expect.poll(() => so('value', { entryId: second, field: 'years' })).toBe(7);
    await expect.poll(async () => (await so<string[]>('errors')).filter((t) => /^Your change to Years for/.test(t)).length).toBe(0);
  });

  it('moves over the cells with the arrows from the find, and changes one in place with Enter, saved as one entry.update', async () => {
    await mount();
    await toTable();
    const years = await colOf('Years');
    await page.locator('input[aria-label^="Find "]').focus();
    await page.keyboard.press('ArrowDown');
    await expect.poll(focused).toEqual({ entry: ORDER[0], col: 0, editor: false });
    // Up from the first row reaches the headings, and up again the find.
    await page.keyboard.press('ArrowUp');
    await expect.poll(focused).toEqual({ entry: null, col: 0, editor: false });
    await page.keyboard.press('ArrowDown');
    for (let i = 0; i < years; i++) await page.keyboard.press('ArrowRight');
    await expect.poll(focused).toEqual({ entry: ORDER[0], col: years, editor: false });
    // Enter changes it; typed and saved with Enter, focus goes down a row, on the same column.
    await page.keyboard.press('Enter');
    await expect.poll(focused).toEqual({ entry: ORDER[0], col: years, editor: true });
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('12');
    await page.keyboard.press('Enter');
    await expect.poll(focused).toEqual({ entry: ORDER[1], col: years, editor: false });
    expect(await so('value', { entryId: ORDER[0], field: 'years' })).toBe(12);
    expect(await batches()).toEqual([[{ type: 'entry.update', collectionId: 'team', entryId: ORDER[0], values: { years: 12 } }]]);
    expect(await cell(ORDER[0], years).innerText()).toBe('12');
    // Typing over a cell starts changing it with what is typed; Escape puts it back, sending nothing.
    await page.keyboard.type('9');
    await expect.poll(focused).toEqual({ entry: ORDER[1], col: years, editor: true });
    await page.keyboard.press('Escape');
    await expect.poll(focused).toEqual({ entry: ORDER[1], col: years, editor: false });
    expect(await batches()).toHaveLength(1);
    // A value the field does not take is said beside the cell, which stays open with it; nothing is sent.
    await page.keyboard.press('Enter');
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('many');
    await page.keyboard.press('Enter');
    await expect.poll(() => cell(ORDER[1], years).locator('[role="alert"]').count()).toBe(1);
    expect(await cell(ORDER[1], years).locator('input').getAttribute('aria-invalid')).toBe('true');
    // The caret stays in it, to correct the value.
    expect(await focused()).toEqual({ entry: ORDER[1], col: years, editor: true });
    expect(await batches()).toHaveLength(1);
    await page.keyboard.press('Escape');
    await expect.poll(focused).toEqual({ entry: ORDER[1], col: years, editor: false });
    // A yes/no changes with Space at once.
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press(' ');
    await expect.poll(() => so('value', { entryId: ORDER[1], field: 'lead' })).toBe(true);
    // Said as Yes to a screen reader, the box itself hidden from it.
    await expect.poll(() => page.locator('td:focus .sr-only').textContent()).toBe('Yes');
    // Enter on the first column opens the entry.
    await page.keyboard.press('Home');
    await expect.poll(focused).toEqual({ entry: ORDER[1], col: 0, editor: false });
    await page.keyboard.press('Enter');
    await expect.poll(() => so('post')).toBe(ORDER[1]);
  });

  it('lets go of a cell whose field becomes a choice while it is changed, saving nothing as that kind', async () => {
    await mount();
    await toTable();
    const role = await colOf('Role');
    const [first] = await drawnRows();
    const had = await so('value', { entryId: first, field: 'role' });
    // One of the choices it becomes, so only its kind changing lets it go.
    const typed = had === 'Glazer' ? 'Potter' : 'Glazer';
    await cell(first, role).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type(typed);
    await so('change', {
      type: 'collection.update',
      collectionId: 'team',
      fields: {
        role: {
          type: 'enum',
          label: 'Role',
          default: 'Potter',
          options: [
            { value: 'Potter', label: 'Potter' },
            { value: 'Glazer', label: 'Glazer' }
          ]
        },
        years: { type: 'number', label: 'Years', default: 0, min: 0 },
        lead: { type: 'boolean', label: 'Lead', default: false }
      }
    });
    await expect.poll(() => cell(first, role).locator('[data-editor]').count()).toBe(0);
    await frames();
    expect(await so('value', { entryId: first, field: 'role' })).toEqual(had);
    expect(await batches()).toHaveLength(0);
    expect(await so<string[]>('errors')).toContainEqual(expect.stringMatching(/wasn’t saved: Its field became another kind meanwhile\.$/));
    expect(await so<string[]>('copies')).toContain(typed);
    expect(await so('drafts')).toBe(0);
  });

  it('dates a scheduled record by its release in the list and the table, the next one first (#6009)', async () => {
    const at = (entryId: string, publishAt: string) =>
      ({ type: 'entry.update', collectionId: 'team', entryId, publishAt }) as EditOperation;
    await mount(applyOperations(team(), [at(id(1), '2999-09-30T11:59:00Z'), at(id(2), '2999-03-07T11:59:00Z')]).state);
    // With the sidebar hidden (none is mounted here), the main list offers the status filter itself (#5910).
    await so('panels', { leftTab: null });
    await page.getByRole('radio', { name: /^Scheduled/ }).click();
    const rows = page.locator('.entry-list-row');
    await expect
      .poll(() => rows.evaluateAll((els) => els.map((e) => (e as unknown as { dataset: { entry: string } }).dataset.entry)))
      .toEqual([id(2), id(1)]);
    expect(await rows.first().getAttribute('aria-label')).toMatch(/^Member 2, scheduled for .*2999 at /);
    expect(await rows.first().locator('time').textContent()).toContain('2999');
    // The order the list says it is in is Scheduled's own (#6009), wherever it is chosen.
    expect(await page.locator('.entry-list-order select option:checked').textContent()).toBe('Next release first');
    await toTable();
    const status = cell(id(1), await colOf('Status'));
    expect(await status.locator('time').textContent()).toContain('2999');
    // The whole of the badge and time, never cut short at the cell's end, even where the time runs far longer.
    const whole = () =>
      status.locator('.entry-cell-text').evaluate((text) => {
        type Box = { bottom: number; right: number };
        type El = {
          scrollWidth: number;
          clientWidth: number;
          getBoundingClientRect(): Box;
          querySelector(s: string): El;
          closest(s: string): El;
        };
        const el = text as unknown as El;
        const [time, box] = [el.querySelector('time').getBoundingClientRect(), el.closest('td').getBoundingClientRect()];
        return el.scrollWidth <= el.clientWidth && time.right <= box.right && time.bottom <= box.bottom;
      });
    expect(await whole()).toBe(true);
    await status.locator('time').evaluate((time) => {
      (time as unknown as { textContent: string }).textContent += ' Australian Eastern Daylight Time';
    });
    expect(await whole()).toBe(true);
  });

  /** An open choice's words fit it, never cut short. */
  const fits = (select: Locator) =>
    select.evaluate((el) => {
      const select = el as unknown as { clientWidth: number; selectedOptions: Array<{ text: string }> };
      const g = globalThis as unknown as {
        getComputedStyle(e: unknown): { font: string; paddingLeft: string; paddingRight: string };
        document: { createElement(t: 'canvas'): { getContext(k: '2d'): { font: string; measureText(s: string): { width: number } } } };
      };
      const style = g.getComputedStyle(el);
      const pen = g.document.createElement('canvas').getContext('2d');
      pen.font = style.font;
      const room = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return pen.measureText(select.selectedOptions[0].text).width <= room;
    });

  it('names a release still ahead while its Status is changed, never calling it Ready (#6105)', async () => {
    const later = (entryId: string, draft: boolean, publishAt: string) =>
      ({ type: 'entry.update', collectionId: 'team', entryId, draft, publishAt }) as EditOperation;
    await mount(applyOperations(team(), [later(id(1), false, '2999-09-30T11:59:00Z'), later(id(2), true, '2999-03-07T08:15:00Z')]).state);
    await toTable();
    const status = await colOf('Status');
    const select = (n: number) => cell(id(n), status).locator('select');
    const choices = (n: number) => select(n).locator('option').allTextContents();
    /** What the closed choice says: its chosen option. */
    const chosen = (n: number) => select(n).locator('option:checked').textContent();
    const stored = cell(id(1), status).locator('time');
    const time = await stored.textContent();
    expect(await cell(id(1), status).locator('.badge').textContent()).toBe('Scheduled');

    await cell(id(1), status).dblclick();
    expect(await chosen(1)).toBe(`Scheduled for ${time}`);
    // As a screen reader has it.
    expect(await select(1).ariaSnapshot()).toContain(`option "Scheduled for ${time}" [selected]`);
    expect(await choices(1)).toEqual(['Draft', `Scheduled for ${time}`]);
    expect(await fits(select(1))).toBe(true);
    // Left as it was, nothing is sent and the time is kept.
    await page.keyboard.press('Tab');
    await expect.poll(() => select(1).count()).toBe(0);
    expect(await batches()).toHaveLength(0);
    expect(await stored.getAttribute('datetime')).toBe('2999-09-30T11:59:00.000Z');

    await cell(id(2), status).dblclick();
    expect(await chosen(2)).toBe('Draft');
    const [, schedule] = await choices(2);
    expect(schedule).toMatch(/^Schedule for .*2999/);
    expect(schedule).not.toContain(time);
    await select(2).selectOption('published');
    expect(await select(2).ariaSnapshot()).toContain(`option "${schedule}" [selected]`);
    expect(await fits(select(2))).toBe(true);
  });

  it('offers Ready again once a draft’s release time passes while its Status is open (#6105)', async () => {
    await page.clock.install({ time: new Date('2030-03-07T08:00:00Z') });
    await mount(
      applyOperations(team(), [
        { type: 'entry.update', collectionId: 'team', entryId: id(2), draft: true, publishAt: '2030-03-07T09:00:00Z' } as EditOperation
      ]).state
    );
    await toTable();
    const status = await colOf('Status');
    await cell(id(2), status).dblclick();
    const select = cell(id(2), status).locator('select');
    const other = select.locator('option[value="published"]');
    await select.selectOption('published');
    expect(await other.textContent()).toMatch(/^Schedule for /);
    // The only time in the collection is a draft's, and the column still has room for it.
    expect(await fits(select)).toBe(true);
    await page.clock.fastForward('59:00');
    expect(await other.textContent()).toMatch(/^Schedule for /);
    await page.clock.fastForward('02:00');
    await expect.poll(() => other.textContent()).toBe('Ready');
  });

  it('lets go of a date cell whose column comes to mean another date, as the collection becomes articles', async () => {
    await mount();
    await toTable();
    const date = await colOf('Updated');
    const [first] = await drawnRows();
    await cell(first, date).focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => cell(first, date).locator('[data-editor]').count()).toBe(1);
    await so('change', { type: 'collection.update', collectionId: 'team', kind: 'editorial' });
    await expect.poll(() => colOf('Publication date')).toBe(date);
    await expect.poll(() => cell(first, date).locator('[data-editor]').count()).toBe(0);
    expect(await batches()).toHaveLength(0);
  });

  it('changes nothing in place in a collection synced from a source, whose cells open the entry', async () => {
    const synced = team(true);
    await mount(synced);
    await toTable();
    const role = await colOf('Role');
    expect(await grid().getAttribute('aria-readonly')).toBe('true');
    expect(await cell(ORDER[0], role).getAttribute('aria-readonly')).toBe('true');
    await cell(ORDER[0], role).focus();
    await page.keyboard.press('F2');
    await page.keyboard.type('x');
    await expect.poll(focused).toEqual({ entry: ORDER[0], col: role, editor: false });
    expect(await batches()).toEqual([]);
    await page.keyboard.press('Enter');
    await expect.poll(() => so('post')).toBe(ORDER[0]);
  });

  it('comes back to the table from an entry by the collection’s crumb, even when the choice could not be kept (#5308)', async () => {
    // Storage that refuses every write: the table is chosen for this showing only.
    await page.evaluate(() => {
      (globalThis as unknown as { Storage: { prototype: { setItem(): void } } }).Storage.prototype.setItem = () => {
        throw new Error('QuotaExceededError');
      };
    });
    await mount();
    await toTable();
    // The sidebar gives the table its width while it shows, and gets it back with List.
    expect(await so('tableShown')).toBe('w');
    await page.locator(`tr[data-entry="${ORDER[2]}"] .entry-table-open button`).click();
    await expect.poll(() => so('post')).toBe(ORDER[2]);
    expect(await so('tableShown')).toBeNull();
    await page.locator('.post-crumbs button', { hasText: 'Team' }).click();
    await grid().waitFor();
    await expect.poll(() => so('post')).toBeNull();
    expect(await page.locator('[role="option"]').count()).toBe(0);
    expect(await so('tableShown')).toBe('w');
    // Its row's way in has focus, so the keyboard carries on from there.
    await expect.poll(focused).toEqual({ entry: ORDER[2], col: 0, editor: false });
    await page.getByRole('radio', { name: 'List' }).click();
    await page.locator('[role="option"]').first().waitFor();
    expect(await so('tableShown')).toBeNull();
  });

  /** The sheet, its row's way in and title, and the cell with focus, where they are drawn now. */
  const across = (entry: string) =>
    page.evaluate((entry) => {
      const d = (
        globalThis as unknown as {
          document: { querySelector(s: string): { getBoundingClientRect(): { left: number; right: number } } | null };
        }
      ).document;
      const box = (s: string) => {
        const r = d.querySelector(s)?.getBoundingClientRect();
        return r ? { left: Math.round(r.left), right: Math.round(r.right) } : null;
      };
      const wrap = d.querySelector('.entry-table-wrap') as unknown as { scrollLeft: number; scrollWidth: number; clientWidth: number };
      const active = (
        d as unknown as { activeElement: { closest(s: string): { getBoundingClientRect(): { left: number; right: number } } | null } }
      ).activeElement;
      const at = active?.closest('[data-col]')?.getBoundingClientRect();
      return {
        scrolled: wrap.scrollLeft,
        wider: wrap.scrollWidth > wrap.clientWidth,
        wrap: box('.entry-table-wrap'),
        open: box(`tr[data-entry="${entry}"] > [data-col="0"]`),
        title: box(`tr[data-entry="${entry}"] > [data-col="1"]`),
        focus: at ? { left: Math.round(at.left), right: Math.round(at.right) } : null
      };
    }, entry);
  /** A sheet narrower than its columns, as a window of 1100 pixels leaves it. */
  const narrow = () => page.addStyleTag({ content: '#root, #writer { width: 560px; }' });

  it('keeps each row’s way in and title in view as the table scrolls across, the cell moved to beside them (#5723)', async () => {
    await narrow();
    await mount();
    await toTable();
    const role = await colOf('Role');
    const lead = await colOf('Lead');
    await cell(ORDER[4], role).focus();
    await page.keyboard.press('End');
    await expect.poll(focused).toEqual({ entry: ORDER[4], col: lead, editor: false });
    await frames();
    const end = await across(ORDER[4]);
    expect(end.wider).toBe(true);
    expect(end.scrolled).toBeGreaterThan(0);
    // The way in and the title stay at the sheet's start, side by side, wherever it is scrolled to.
    expect(Math.abs(end.open!.left - end.wrap!.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(end.title!.left - end.open!.right)).toBeLessThanOrEqual(1);
    // The cell moved to is drawn beside them, never under them.
    expect(end.focus!.left).toBeGreaterThanOrEqual(end.title!.right - 1);
    expect(end.focus!.right).toBeLessThanOrEqual(end.wrap!.right + 1);
    // Back across: each cell moved to comes out from under the title, not behind it.
    for (let col = lead - 1; col >= 2; col--) {
      await page.keyboard.press('ArrowLeft');
      await expect.poll(focused).toEqual({ entry: ORDER[4], col, editor: false });
      await frames();
      const at = await across(ORDER[4]);
      expect(at.focus!.left).toBeGreaterThanOrEqual(at.title!.right - 1);
    }
    // The row with the cell being worked on is marked across the sheet, its title included.
    expect(await page.locator(`tr[data-entry="${ORDER[4]}"]`).getAttribute('class')).toMatch(/\bcurrent\b/);
    expect(await page.locator('tr.current').count()).toBe(1);
    // Drawn so: its pinned title tinted apart from the next row's.
    const paint = (entry: string) =>
      cell(entry, 1).evaluate(
        (td) =>
          (globalThis as unknown as { getComputedStyle(e: unknown): { backgroundImage: string } }).getComputedStyle(td).backgroundImage
      );
    expect(await paint(ORDER[4])).not.toBe(await paint(ORDER[5]));
    // Under the pointer, its title keeps the tint.
    const tinted = await paint(ORDER[4]);
    await cell(ORDER[4], 1).hover();
    expect(await paint(ORDER[4])).toBe(tinted);
    // And across the rest of the row.
    const tint = (entry: string) =>
      cell(entry, role).evaluate(
        (td) =>
          (globalThis as unknown as { getComputedStyle(e: unknown): { backgroundColor: string } }).getComputedStyle(td).backgroundColor
      );
    await page.mouse.move(0, 0);
    expect(await tint(ORDER[4])).not.toBe(await tint(ORDER[5]));
    // Being changed, the row keeps its title in view too.
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Enter');
    await expect.poll(focused).toEqual({ entry: ORDER[4], col: lead - 1, editor: true });
    await frames();
    const editing = await across(ORDER[4]);
    expect(editing.focus!.left).toBeGreaterThanOrEqual(editing.title!.right - 1);
    expect(Math.abs(editing.open!.left - editing.wrap!.left)).toBeLessThanOrEqual(1);
    await page.keyboard.press('Escape');
    // Narrower than the title and a wide cell together: the cell is shown from its start, beside the title.
    await page.addStyleTag({ content: '#root, #writer { width: 460px; }' });
    await frames();
    await cell(ORDER[4], lead).focus();
    for (let col = lead - 1; col >= role; col--) {
      await page.keyboard.press('ArrowLeft');
      await expect.poll(focused).toEqual({ entry: ORDER[4], col, editor: false });
      await frames();
      const at = await across(ORDER[4]);
      expect(at.focus!.left).toBeGreaterThanOrEqual(at.title!.right - 1);
    }
    expect((await across(ORDER[4])).focus!.right).toBeGreaterThan((await across(ORDER[4])).wrap!.right);
  });

  it('comes back from an entry opened in a cell to that cell, scrolled across as it was (#5723)', async () => {
    await narrow();
    // Synced: every cell is only read here, so Enter on one opens its entry.
    await mount(team(true));
    await toTable();
    const lead = await colOf('Lead');
    await cell(ORDER[6], 2).focus();
    await page.keyboard.press('End');
    await expect.poll(focused).toEqual({ entry: ORDER[6], col: lead, editor: false });
    await frames();
    // One cell back, the sheet still scrolled to its end: an offset focusing that cell afresh would not scroll it to.
    await page.keyboard.press('ArrowLeft');
    await expect.poll(focused).toEqual({ entry: ORDER[6], col: lead - 1, editor: false });
    await frames();
    const left = await across(ORDER[6]);
    const before = left.scrolled;
    expect(before).toBeGreaterThan(0);
    expect(left.focus!.right).toBeLessThan(left.wrap!.right - 50);
    expect(left.focus!.left).toBeGreaterThanOrEqual(left.title!.right - 1);
    await page.keyboard.press('Enter');
    await expect.poll(() => so('post')).toBe(ORDER[6]);
    await page.locator('.post-crumbs button', { hasText: 'Team' }).click();
    await grid().waitFor();
    await expect.poll(() => so('post')).toBeNull();
    // On the cell it was left from, scrolled across to it, the row's title still beside it.
    await expect.poll(focused).toEqual({ entry: ORDER[6], col: lead - 1, editor: false });
    await frames();
    const after = await across(ORDER[6]);
    expect(after.scrolled).toBe(before);
    expect(Math.abs(after.open!.left - after.wrap!.left)).toBeLessThanOrEqual(1);
    expect(after.focus!.left).toBeGreaterThanOrEqual(after.title!.right - 1);
    expect(after.focus!.right).toBeLessThanOrEqual(after.wrap!.right + 1);
    expect(await page.locator(`tr[data-entry="${ORDER[6]}"]`).getAttribute('class')).toMatch(/\bcurrent\b/);
    // The keyboard carries on from there.
    await page.keyboard.press('ArrowLeft');
    await expect.poll(focused).toEqual({ entry: ORDER[6], col: lead - 2, editor: false });
    // The sheet narrowed while the entry is open: the cell it comes back to is brought into view beside the title.
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowLeft');
    await expect.poll(focused).toEqual({ entry: ORDER[6], col: lead - 1, editor: false });
    await page.keyboard.press('Enter');
    await expect.poll(() => so('post')).toBe(ORDER[6]);
    // Still room for the cell beside the title, which shows it whole (narrower, it is shown from its start).
    await page.addStyleTag({ content: '#root, #writer { width: 480px; }' });
    await page.locator('.post-crumbs button', { hasText: 'Team' }).click();
    await grid().waitFor();
    await expect.poll(focused).toEqual({ entry: ORDER[6], col: lead - 1, editor: false });
    await frames();
    const narrowed = await across(ORDER[6]);
    expect(narrowed.focus!.left).toBeGreaterThanOrEqual(narrowed.title!.right - 1);
    expect(narrowed.focus!.right).toBeLessThanOrEqual(narrowed.wrap!.right + 1);
  });

  it('comes back to a wide cell scrolled across to read the rest of it, and pins only the way in when there is no room (#5723)', async () => {
    // Room beside the pins for less than Role is wide.
    await page.addStyleTag({ content: '#root, #writer { width: 460px; }' });
    await mount(team(true));
    await toTable();
    const role = await colOf('Role');
    await cell(ORDER[6], role).focus();
    await frames();
    // Scrolled across by hand to read Role's end, its start under the title.
    const before = await page.evaluate(() => {
      const wrap = (globalThis as unknown as { document: { querySelector(s: string): { scrollLeft: number } } }).document.querySelector(
        '.entry-table-wrap'
      );
      wrap.scrollLeft += 60;
      return wrap.scrollLeft;
    });
    await frames();
    const read = await across(ORDER[6]);
    expect(read.focus!.left).toBeLessThan(read.title!.right - 20);
    expect(read.focus!.right).toBeGreaterThan(read.title!.right + 20);
    await page.keyboard.press('Enter');
    await expect.poll(() => so('post')).toBe(ORDER[6]);
    await page.locator('.post-crumbs button', { hasText: 'Team' }).click();
    await grid().waitFor();
    await expect.poll(focused).toEqual({ entry: ORDER[6], col: role, editor: false });
    await frames();
    // As it was left: the part being read still shows.
    expect((await across(ORDER[6])).scrolled).toBe(before);
    // Moved to by the arrows, a wide cell is shown from its start.
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
    await expect.poll(focused).toEqual({ entry: ORDER[6], col: role, editor: false });
    await frames();
    const moved = await across(ORDER[6]);
    expect(moved.focus!.left).toBeGreaterThanOrEqual(moved.title!.right - 1);
    // Narrower than the pins and a column together (a large zoom): the title scrolls with the rest, the way in pinned.
    await page.addStyleTag({ content: '#root, #writer { width: 360px; }' });
    await frames();
    await expect.poll(() => cell(ORDER[6], 1).getAttribute('class')).not.toMatch(/entry-table-pin/);
    expect((await page.locator('thead th[data-col="1"]').getAttribute('class')) ?? '').not.toMatch(/entry-table-pin/);
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    await expect.poll(focused).toEqual({ entry: ORDER[6], col: 1, editor: false });
    await page.keyboard.press('End');
    await frames();
    const loose = await across(ORDER[6]);
    expect(loose.focus!.left).toBeGreaterThanOrEqual(loose.open!.right - 1);
    expect(loose.focus!.right).toBeLessThanOrEqual(loose.wrap!.right + 1);
  });

  it('keeps a cell being changed in view as the title is pinned and let go of with the sheet’s width (#5723)', async () => {
    await page.addStyleTag({ content: '#root, #writer { width: 460px; }' });
    await mount();
    await toTable();
    const years = await colOf('Years');
    await cell(ORDER[3], years).focus();
    await page.keyboard.press('Enter');
    await expect.poll(focused).toEqual({ entry: ORDER[3], col: years, editor: true });
    await frames();
    const pinned = await across(ORDER[3]);
    expect(pinned.focus!.left).toBeGreaterThanOrEqual(pinned.title!.right - 1);
    // Too narrow to pin the title: it scrolls with the rest, and the editor stays in view.
    await page.addStyleTag({ content: '#root, #writer { width: 360px; }' });
    await expect.poll(() => cell(ORDER[3], 1).getAttribute('class')).not.toMatch(/entry-table-pin/);
    await frames();
    const loose = await across(ORDER[3]);
    expect(loose.focus!.left).toBeGreaterThanOrEqual(loose.open!.right - 1);
    expect(loose.focus!.right).toBeLessThanOrEqual(loose.wrap!.right + 1);
    // Wide enough again: the title pinned once more, never over the editor.
    await page.addStyleTag({ content: '#root, #writer { width: 460px; }' });
    await expect.poll(() => cell(ORDER[3], 1).getAttribute('class')).toMatch(/entry-table-pin/);
    await frames();
    const again = await across(ORDER[3]);
    expect(again.focus!.left).toBeGreaterThanOrEqual(again.title!.right - 1);
    expect(await focused()).toEqual({ entry: ORDER[3], col: years, editor: true });
    await page.keyboard.press('Escape');
  });

  it('shows a wide cell from its start when the title comes to be pinned beside it (#5723)', async () => {
    // Too narrow to pin the title, with room for Role whole.
    await page.addStyleTag({ content: '#root, #writer { width: 400px; }' });
    await mount();
    await toTable();
    const role = await colOf('Role');
    await expect.poll(() => cell(ORDER[2], 1).getAttribute('class')).not.toMatch(/entry-table-pin/);
    await cell(ORDER[2], 2).focus();
    for (let col = 3; col <= role; col++) await page.keyboard.press('ArrowRight');
    await expect.poll(focused).toEqual({ entry: ORDER[2], col: role, editor: false });
    await frames();
    const whole = await across(ORDER[2]);
    expect(whole.focus!.right).toBeLessThanOrEqual(whole.wrap!.right + 1);
    // Wide enough to pin the title, Role wider than the room beside it: its start shows, never only its end.
    await page.addStyleTag({ content: '#root, #writer { width: 460px; }' });
    await expect.poll(() => cell(ORDER[2], 1).getAttribute('class')).toMatch(/entry-table-pin/);
    await frames();
    const pinned = await across(ORDER[2]);
    expect(Math.abs(pinned.focus!.left - pinned.title!.right)).toBeLessThanOrEqual(1);
    expect(pinned.focus!.left).toBeLessThan(pinned.wrap!.right);
  });

  it('opens a cell double-clicked where it shows in part clear of the title (#5723)', async () => {
    await narrow();
    await mount();
    await toTable();
    // Status's start under the title, its end showing.
    await page.evaluate(() => {
      (globalThis as unknown as { document: { querySelector(s: string): { scrollLeft: number } } }).document.querySelector(
        '.entry-table-wrap'
      ).scrollLeft = 60;
    });
    await frames();
    const shown = await page.evaluate((entry) => {
      const d = (
        globalThis as unknown as {
          document: { querySelector(s: string): { getBoundingClientRect(): { left: number; right: number; top: number; bottom: number } } };
        }
      ).document;
      const status = d.querySelector(`tr[data-entry="${entry}"] > [data-col="2"]`).getBoundingClientRect();
      const title = d.querySelector(`tr[data-entry="${entry}"] > [data-col="1"]`).getBoundingClientRect();
      return { x: (title.right + status.right) / 2, y: (status.top + status.bottom) / 2, under: status.left < title.right - 20 };
    }, ORDER[2]);
    expect(shown.under).toBe(true);
    await page.mouse.dblclick(shown.x, shown.y);
    await expect.poll(focused).toEqual({ entry: ORDER[2], col: 2, editor: true });
    await frames();
    const open = await across(ORDER[2]);
    expect(open.focus!.left).toBeGreaterThanOrEqual(open.title!.right - 1);
    await page.keyboard.press('Escape');
  });

  it('brings an editor left open by a refusal clear of the title when Tab goes back into it (#5723)', async () => {
    await page.addStyleTag({ content: '#root, #writer { width: 460px; }' });
    await mount();
    await toTable();
    const years = await colOf('Years');
    await cell(ORDER[2], years).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('many');
    await page.keyboard.press('Enter');
    await expect.poll(() => cell(ORDER[2], years).locator('[role="alert"]').count()).toBe(1);
    // Left for the title, the editor stays open with why; the sheet scrolled until its start is under the title.
    await cell(ORDER[2], 1).click();
    await expect.poll(focused).toEqual({ entry: ORDER[2], col: 1, editor: false });
    await page.evaluate(
      ({ col, entry }) => {
        const d = (
          globalThis as unknown as {
            document: { querySelector(s: string): { scrollLeft: number; getBoundingClientRect(): { left: number } } };
          }
        ).document;
        const wrap = d.querySelector('.entry-table-wrap');
        const at = d.querySelector(`tr[data-entry="${entry}"] > [data-col="${col}"]`).getBoundingClientRect().left;
        const pin = d.querySelector(`tr[data-entry="${entry}"] > [data-col="1"]`).getBoundingClientRect();
        wrap.scrollLeft += at - (pin as unknown as { right: number }).right + 40;
      },
      { col: years, entry: ORDER[2] }
    );
    await frames();
    const hidden = await page.evaluate(
      ({ col, entry }) => {
        const d = (
          globalThis as unknown as { document: { querySelector(s: string): { getBoundingClientRect(): { left: number; right: number } } } }
        ).document;
        return (
          d.querySelector(`tr[data-entry="${entry}"] > [data-col="${col}"]`).getBoundingClientRect().left <
          d.querySelector(`tr[data-entry="${entry}"] > [data-col="1"]`).getBoundingClientRect().right - 20
        );
      },
      { col: years, entry: ORDER[2] }
    );
    expect(hidden).toBe(true);
    await page.keyboard.press('Tab');
    await expect.poll(focused).toEqual({ entry: ORDER[2], col: years, editor: true });
    await frames();
    const back = await across(ORDER[2]);
    expect(back.focus!.left).toBeGreaterThanOrEqual(back.title!.right - 1);
    await page.keyboard.press('Escape');
  });

  it('changes a yes/no with one click on its box while its cell shows only in part (#5723)', async () => {
    await narrow();
    await mount();
    await toTable();
    const lead = await colOf('Lead');
    const pos = await page.evaluate(() => {
      const d = (
        globalThis as unknown as {
          document: { querySelector(s: string): { scrollLeft: number; scrollWidth: number; clientWidth: number } };
        }
      ).document;
      const wrap = d.querySelector('.entry-table-wrap');
      // Lead's end cut off at the sheet's edge, its box still showing.
      wrap.scrollLeft = wrap.scrollWidth - wrap.clientWidth - 50;
      return wrap.scrollLeft;
    });
    await frames();
    const box = await cell(ORDER[1], lead).locator('input[type="checkbox"]').boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await expect.poll(() => so('value', { entryId: ORDER[1], field: 'lead' })).toBe(true);
    expect((await across(ORDER[1])).scrolled).toBe(pos);
  });

  it('brings a wide cell out from under the title when the find’s Down moves into it (#5723)', async () => {
    await page.addStyleTag({ content: '#root, #writer { width: 460px; }' });
    await mount();
    await toTable();
    const role = await colOf('Role');
    await cell(ORDER[0], role).focus();
    await frames();
    await page.evaluate(() => {
      (globalThis as unknown as { document: { querySelector(s: string): { scrollLeft: number } } }).document.querySelector(
        '.entry-table-wrap'
      ).scrollLeft += 60;
    });
    await page.locator('input[aria-label^="Find "]').focus();
    await page.keyboard.press('ArrowDown');
    await expect.poll(focused).toEqual({ entry: ORDER[0], col: role, editor: false });
    await frames();
    const at = await across(ORDER[0]);
    expect(at.focus!.left).toBeGreaterThanOrEqual(at.title!.right - 1);
  });

  it('shows a new entry begun in the sidebar in the table’s list, takes a jump’s drafts, and gives the sidebar back when asked (#5308)', async () => {
    await mount();
    await so('sidebarDraft', 'Kiln notes');
    const typed = () => page.locator('.entry-list-add input, .entry-list-add textarea').first().inputValue();
    // Begun in the sidebar, its form is the main list's while List shows: the sidebar beside it narrows the entries
    // rather than listing them, so it has no form to name one in (#5910). One form, with the title typed.
    await expect.poll(typed).toBe('Kiln notes');
    expect(await page.locator('.entry-list-add').count()).toBe(1);
    await toTable();
    await expect.poll(typed).toBe('Kiln notes');
    // A jump to the collection's drafts filters the table, the sidebar being put away.
    await so('askDrafts');
    await expect.poll(() => page.getByRole('radio', { name: /^Drafts/ }).getAttribute('aria-checked')).toBe('true');
    expect(await so('request')).toBeNull();
    await expect.poll(async () => (await drawnRows()).every((r) => Number(r!.slice(4)) % 25 === 0)).toBe(true);
    // Asked for (the shortcut, its rail button), the sidebar shows beside the table with the working set's scopes: the
    // draft stays the main list's, still one form with its title (#5910).
    await so('toggleSidebar');
    expect(await so('tableShown')).toBeNull();
    await grid().waitFor();
    expect(await page.locator('.entry-list-add').count()).toBe(1);
    expect(await typed()).toBe('Kiln notes');
  });

  it('shows a sidebar hidden before or while the table shows the first time it is asked for again (#5308)', async () => {
    await mount();
    await so('panels', { leftTab: null });
    await toTable();
    // Hidden before the table came: nothing is put away, so showing the sidebar shows it at once.
    expect(await so('tableShown')).toBeNull();
    await so('panels', { leftTab: 'posts' });
    expect(await so('tableShown')).toBeNull();
    // Put away by the table, then hidden some other way (its shortcut, a small window giving the right side its room):
    // nothing is put away any longer, so the next time it is asked for, it shows.
    await page.getByRole('radio', { name: 'List' }).click();
    await page.getByRole('radio', { name: 'Table' }).click();
    expect(await so('tableShown')).toBe('w');
    await so('panels', { leftTab: null });
    expect(await so('tableShown')).toBeNull();
    await so('panels', { leftTab: 'posts' });
    expect(await so('tableShown')).toBeNull();
    await grid().waitFor();
  });

  it('keeps the collection’s import, export and settings in reach, beside the List or Table switch (#6273)', async () => {
    await mount();
    const button = page.getByRole('button', { name: 'Team options' });
    await page.locator('[role="option"]').first().waitFor();
    // In List the sidebar holds them.
    expect(await button.count()).toBe(0);
    await toTable();
    const choose = async (name: RegExp) => {
      await button.click();
      await page.getByRole('menuitem', { name }).click();
    };
    await button.click();
    const names = await page.getByRole('menu').getByRole('menuitem').allTextContents();
    for (const start of ['Collection settings…', 'Edit entry layout', 'Import…', 'Export as a spreadsheet (.csv)…'])
      expect(names.some((n) => n.startsWith(start))).toBe(true);
    // The table picks nothing and sorts by its headings.
    expect(
      await page
        .getByRole('menu')
        .getByText(/Select all|Sort|Show full titles/)
        .count()
    ).toBe(0);
    await page.keyboard.press('Escape');
    await choose(/^Export as a spreadsheet/);
    await expect.poll(() => so('exported')).toEqual([['w', 'team']]);
    await choose(/^Import…/);
    await expect.poll(() => so('modal')).toEqual({ kind: 'import', target: { collectionId: 'team' } });
    // Still the table.
    expect(await grid().count()).toBe(1);
    await so('panels', { modal: null });
    await choose(/^Collection settings…/);
    const settings = page.getByRole('dialog', { name: /Team/ });
    await settings.waitFor();
    // Closed, focus is back on the options it was opened from.
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'detached' });
    await expect.poll(() => page.locator(':focus').getAttribute('aria-label')).toBe('Team options');
  });

  it('offers a synced collection’s table its export and source, and no import (#6273)', async () => {
    await mount(team(true));
    await toTable();
    await page.getByRole('button', { name: 'Team options' }).click();
    const names = await page.getByRole('menu').getByRole('menuitem').allTextContents();
    expect(names.some((n) => n.startsWith('Export as a spreadsheet'))).toBe(true);
    expect(names.some((n) => n.startsWith('Detach to local collection'))).toBe(true);
    expect(names.some((n) => n.startsWith('Import'))).toBe(false);
  });

  it('says a cell is changed in place under the pointer and on focus, and a cell only read says nothing (#5308)', async () => {
    await mount();
    await toTable();
    const role = await colOf('Role');
    const cue = (entry: string, col: number) =>
      cell(entry, col)
        .locator('.entry-cell-cue')
        .evaluateAll((els) =>
          els.map((e) => (globalThis as unknown as { getComputedStyle(e: unknown): { opacity: string } }).getComputedStyle(e).opacity)
        );
    expect(await cue(ORDER[1], role)).toEqual(['0']);
    await cell(ORDER[1], role).hover();
    await expect.poll(() => cue(ORDER[1], role)).toEqual(['1']);
    // By keyboard: the cell moved to says so too.
    await cell(ORDER[3], role).focus();
    await page.keyboard.press('ArrowDown');
    await expect.poll(focused).toEqual({ entry: ORDER[4], col: role, editor: false });
    await expect.poll(() => cue(ORDER[4], role)).toEqual(['1']);
    await page.evaluate(() => (globalThis as unknown as { unmount(): void }).unmount());
    // Synced: nothing is changed here, so no cell says it is.
    await mount(team(true));
    await toTable();
    expect(await cell(ORDER[0], role).locator('.entry-cell-cue').count()).toBe(0);
  });
});

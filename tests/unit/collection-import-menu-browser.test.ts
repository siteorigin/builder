/**
 * Every collection offers the imports that fit it (#1917), in the real Content panel and store in a real browser over
 * a stand-in for the preload bridge that applies edits with the engine: a second collection of articles imports
 * WordPress and Markdown posts into itself, not Posts; a collection of records imports a spreadsheet or JSON file,
 * reviewed column by column and landing as one change, and exports itself as a spreadsheet; a synced one only exports.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { RecordTable } from '@shared/record-table';
import { createStarterState } from '@catalogue/starters';
import { assetUsages } from '@engine/apply';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://collection-import.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostsPanel } from ${src('renderer/src/panels/PostsPanel')};`,
  `import { RecordImportDialog } from ${src('renderer/src/panels/RecordImportDialog')};`,
  `import { ConfirmHost } from ${src('renderer/src/components/ConfirmDialog')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { applyOperations } from ${src('engine/apply')};`,
  'window.mount = (state, assetUsage, collection) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: null, postView: 'write', contentCollection: collection",
  '  }));',
  // The review is the editor's own dialog, shown over whichever panel asked for it (Editor.tsx).
  '  const Review = () => { const m = useStore((s) => s.modal); return m && m.kind === "record-import" ? h(RecordImportDialog, { key: m.id, collectionId: m.collectionId, opening: m.opening, table: m.table }) : null; };',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h(PostsPanel), h(Review), h(ConfirmHost))));",
  '};',
  // Main's side of an edit: checked against the revision it was planned for, applied by the engine, the project sent on.
  'window.edit = async (batch) => {',
  '  window.batches.push(batch);',
  '  let s = useStore.getState().snapshot;',
  // Another change lands just before this one: the project is a revision on from the one the edit was planned for.
  '  if (window.changeFirst) {',
  '    const ops = window.changeFirst; window.changeFirst = null;',
  '    useStore.setState({ snapshot: { ...s, state: applyOperations(s.state, ops).state, revision: s.revision + 1 } });',
  '    s = useStore.getState().snapshot;',
  '  }',
  "  if (batch.expectedRevision !== undefined && batch.expectedRevision !== s.revision) return { ok: false, revision: s.revision, error: { code: 'STALE_REVISION', message: 'Stale' } };",
  '  let r;',
  "  try { r = applyOperations(s.state, batch.operations); } catch (e) { return { ok: false, revision: s.revision, error: { code: 'VALIDATION_FAILED', message: e.message } }; }",
  '  const revision = s.revision + 1;',
  '  useStore.setState({ snapshot: { ...s, state: r.state, revision } });',
  "  return { ok: true, revision, entryId: 'h1', results: r.results };",
  '};',
  'window.so = {',
  '  snapshot: () => useStore.getState().snapshot,',
  '  changeFirst: (ops) => { window.changeFirst = ops; },',
  '  toasts: () => useStore.getState().toasts.map((t) => t.text),',
  '  batches: () => window.batches,',
  '  asked: () => window.asked,',
  '  answer: (a) => { window.answers = a; }',
  '};'
].join('\n');

/** The preload bridge: edits go through `edit` above; the import and export calls are recorded, and answered from `window.answers`. */
const BRIDGE = `
  window.batches = [];
  window.asked = [];
  window.answers = {};
  const recorded = (name) => (...args) => { window.asked.push([name, ...args]); return Promise.resolve(window.answers[name] ?? { ok: false }); };
  const answers = {
    'project.apply': (batch) => window.edit(batch),
    'project.snapshot': () => Promise.resolve(window.so.snapshot()),
    'project.reviewPostImport': recorded('reviewPostImport'),
    'project.readRecordFile': recorded('readRecordFile'),
    'project.exportCollectionCsv': recorded('exportCollectionCsv')
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (answers[path] ? answers[path](...args) : path === 'on' ? () => {} : Promise.resolve(undefined))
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
        name: 'collection-import',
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

/** Posts, Notices (a second collection of articles) and Courses (records, with a published course at /courses/summer/). */
function site(): ProjectState {
  return run(
    createStarterState('business', 'Riverside College', false),
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'collection.create', collectionId: 'notices', name: 'Notices', kind: 'editorial', hasBody: true, pages: { detail: true, archive: true }, route: '/notices/' },
    {
      type: 'collection.create',
      collectionId: 'courses',
      name: 'Courses',
      singularName: 'Course',
      kind: 'structured',
      hasBody: false,
      pages: { detail: true, archive: true },
      route: '/courses/',
      fields: { code: { type: 'string', label: 'Course code', default: '' }, tuition: { type: 'number', label: 'Tuition', default: 0 } }
    },
    { type: 'entry.create', collectionId: 'courses', entryId: 'en_summer01', title: 'Summer', slug: 'summer', draft: false, values: { tuition: 900 } }
  );
}

const table = (rows: string[][]): RecordTable => ({ name: 'courses.csv', format: 'csv', columns: rows[0], rows: rows.slice(1) });

describe.skipIf(!browserInstalled)('the imports each collection offers (#1917)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  const so = <R = unknown>(name: string, arg?: unknown): Promise<R> => page.evaluate(([name, arg]) => (globalThis as unknown as { so: Record<string, (a: unknown) => unknown> }).so[name](arg), [name, arg] as const) as Promise<R>;
  const project = async () => (await so<{ state: ProjectState }>('snapshot')).state;
  async function mount(state: ProjectState, collection: string) {
    await page.evaluate(([state, usage, collection]) => (globalThis as unknown as { mount(s: unknown, u: unknown, c: string): void }).mount(state, usage, collection), [state as unknown, assetUsages(state), collection] as const);
  }
  const options = async (collection: string) => {
    await page.getByTestId(`collection-options-${collection}`).click();
    return page.getByRole('menu');
  };
  const items = async (collection: string) => {
    const menu = await options(collection);
    const names = await menu.getByRole('menuitem').allTextContents();
    await page.keyboard.press('Escape');
    return names;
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
        : route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>` })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('imports WordPress and Markdown posts into the collection of articles shown, not Posts', async () => {
    await mount(site(), 'notices');
    const menu = await options('notices');
    await menu.getByRole('menuitem', { name: /Import a WordPress export/ }).click();
    // Each read with an ID of its own, which names its progress and its Cancel (#3691).
    const read = expect.stringMatching(/^post-read-/);
    await expect.poll(() => so('asked')).toEqual([['reviewPostImport', 'wordpress', 'w', 'notices', read]]);
    await (await options('notices')).getByRole('menuitem', { name: /Import a folder of Markdown posts/ }).click();
    await expect.poll(() => so<unknown[][]>('asked').then((a) => a[1])).toEqual(['reviewPostImport', 'markdown', 'w', 'notices', read]);
    // Articles are not records: no spreadsheet import or export.
    expect((await items('notices')).some((t) => /spreadsheet/i.test(t))).toBe(false);
  });

  it('offers a collection of records a spreadsheet’s import and export, and never WordPress', async () => {
    await mount(site(), 'courses');
    const names = await items('courses');
    expect(names.some((t) => /WordPress|Markdown/.test(t))).toBe(false);
    expect(names.some((t) => t.startsWith('Import from a spreadsheet or JSON file…'))).toBe(true);
    expect(names.some((t) => t.startsWith('Export as a spreadsheet (.csv)…'))).toBe(true);
    await so('answer', { exportCollectionCsv: { ok: true, path: '/Users/me/Documents/courses.csv', entries: 1 } });
    await (await options('courses')).getByRole('menuitem', { name: /Export as a spreadsheet/ }).click();
    await expect.poll(() => so('asked')).toEqual([['exportCollectionCsv', 'w', 'courses']]);
    await expect.poll(() => so('toasts')).toContain('Exported 1 entry to courses.csv.');
  });

  it('a synced collection of records exports, but imports nothing, empty or not', async () => {
    const s = site();
    s.collections.courses.settings.sourceId = 'feed';
    delete s.collections.courses.entries.en_summer01;
    await mount(s, 'courses');
    const names = await items('courses');
    expect(names.some((t) => t.startsWith('Export as a spreadsheet') && t.includes('to read in a spreadsheet'))).toBe(true);
    expect(names.some((t) => /^Import/.test(t))).toBe(false);
    expect(await page.getByText('No courses yet.').count()).toBe(1);
    expect(await page.getByTestId('records-import-empty').count()).toBe(0);
  });

  it('a collection connected to a source, before its first sync, offers no manual Add or import in its empty state (#3187)', async () => {
    const s = site();
    delete s.collections.courses.entries.en_summer01;
    s.sources = { feed: { id: 'feed', name: 'Course feed', collectionId: 'courses' } } as unknown as ProjectState['sources'];
    await mount(s, 'courses');
    await expect.poll(() => page.getByText('No courses yet.').count()).toBe(1);
    expect(await page.getByRole('button', { name: /Add the first/ }).count()).toBe(0);
    expect(await page.getByTestId('records-import-empty').count()).toBe(0);
    expect(await page.getByRole('button', { name: /^Import/ }).count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Sync now' }).count()).toBe(1);
  });

  it('a synced collection of records with entries offers no import either', async () => {
    const s = site();
    s.collections.courses.settings.sourceId = 'feed';
    await mount(s, 'courses');
    const names = await items('courses');
    expect(names.some((t) => t.startsWith('Export as a spreadsheet'))).toBe(true);
    expect(names.some((t) => /^Import/.test(t))).toBe(false);
  });

  it('offers an empty collection of records its import', async () => {
    const s = site();
    delete s.collections.courses.entries.en_summer01;
    await mount(s, 'courses');
    await page.getByRole('button', { name: 'Import from a file into Courses…' }).click();
    await expect.poll(() => so('asked')).toEqual([['readRecordFile', 'w', 'courses']]);
    // The file could not be read (the bridge said so): no review opens.
    expect(await page.getByRole('dialog').count()).toBe(0);
  });

  it('says why a collection of articles without pages of its own can’t take posts', async () => {
    const s = site();
    s.collections.notices.settings.pages = { detail: false, archive: false };
    await mount(s, 'notices');
    const menu = await options('notices');
    const item = menu.getByRole('menuitem', { name: /Import a WordPress export/ });
    expect(await item.getAttribute('aria-disabled')).toBe('true');
    expect(await item.textContent()).toContain('turn entry pages on in Collection settings');
  });

  it('reviews a spreadsheet column by column, and imports it as one change of drafts and updates', async () => {
    await mount(site(), 'courses');
    await so('answer', {
      readRecordFile: { ok: true, table: table([['Name', 'slug', 'Course code', 'Fee'], ['Soil science', '', 'SOIL-101', '1200'], ['Summer school', 'summer', 'SUM-1', '1.234,5']]) }
    });
    await (await options('courses')).getByRole('menuitem', { name: /Import from a spreadsheet/ }).click();
    await expect.poll(() => so('asked')).toEqual([['readRecordFile', 'w', 'courses']]);
    const dialog = page.getByRole('dialog', { name: 'Import into Courses' });
    await dialog.waitFor();
    // Named as the collection names them, the slug and code are suggested; Name and Fee are the author's to choose.
    expect(await dialog.getByTestId('record-import-column-0').inputValue()).toBe('');
    expect(await dialog.getByTestId('record-import-column-1').inputValue()).toBe('slug');
    expect(await dialog.getByTestId('record-import-column-2').inputValue()).toBe('field:code');
    await expect.poll(() => dialog.getByTestId('record-import-problems').textContent()).toContain('need a title');
    await dialog.getByTestId('record-import-column-0').selectOption('title');
    await dialog.getByTestId('record-import-column-3').selectOption('field:tuition');
    // The summer course already here is left as it is, so its fee is not read.
    await expect.poll(() => dialog.getByTestId('record-import-confirm').textContent()).toBe('Import 1 course');
    expect(await dialog.getByTestId('record-import-existing').textContent()).toBe('1 record names a course already in Courses, by slug.');
    // Updated, its fee written with a comma is named by its row and column, and nothing can be imported.
    await dialog.getByTestId('record-import-update').check();
    await expect.poll(() => dialog.getByTestId('record-import-problems').textContent()).toContain('Row 3, Fee: “1.234,5” is not a number');
    expect(await dialog.getByTestId('record-import-confirm').isDisabled()).toBe(true);
    // Left out, the fee column changes nothing.
    await dialog.getByTestId('record-import-column-3').selectOption('');
    await expect.poll(() => dialog.getByTestId('record-import-confirm').textContent()).toBe('Import 1 course and update 1');
    // The project changes just before the import lands: refused, said, and the review stays, planned again as it is now.
    await so('changeFirst', [{ type: 'entry.create', collectionId: 'courses', entryId: 'en_soils99', title: 'Soils', slug: 'soil-science' }]);
    await dialog.getByTestId('record-import-confirm').click();
    await expect.poll(() => so('toasts')).toContain('The project changed while you were choosing. Choose again.');
    expect(await dialog.getByTestId('record-import-column-0').inputValue()).toBe('title');
    await expect.poll(() => dialog.getByTestId('record-import-confirm').isEnabled()).toBe(true);
    await dialog.getByTestId('record-import-confirm').click();
    await dialog.waitFor({ state: 'detached' });
    const batches = await so<Array<{ operations: Array<{ type: string; slug?: string }>; expectedRevision?: number }>>('batches');
    expect(batches.map((b) => b.expectedRevision)).toEqual([1, 2]);
    expect(batches[1].operations.map((o) => o.type)).toEqual(['entry.create', 'entry.update']);
    // Planned again, the new course takes the next free slug.
    expect(batches[1].operations[0].slug).toBe('soil-science-2');
    const after = await project();
    const soil = Object.values(after.collections.courses.entries).find((e) => e.slug === 'soil-science-2');
    expect(soil).toMatchObject({ title: 'Soil science', draft: true, values: { code: 'SOIL-101' } });
    expect(after.collections.courses.entries.en_summer01).toMatchObject({ title: 'Summer school', draft: false, values: { tuition: 900, code: 'SUM-1' } });
    await expect.poll(() => so('toasts')).toContain('Imported 1 course as a draft and updated 1 course in Courses.');
  });

  it('imports new records published when chosen, keeping a draft its status names, and files them under new terms (#2129)', async () => {
    // Courses filed under categories, with none yet but Earth.
    await mount(run(site(), { type: 'collection.createTerm', collectionId: 'courses', taxonomyId: 'categories', label: 'Earth' }), 'courses');
    await so('answer', {
      readRecordFile: { ok: true, table: table([['title', 'Status', 'Category', 'Author'], ['Soil science', '', 'Earth, Lab work', 'Ana'], ['Botany', 'draft', 'Earth', '']]) }
    });
    await (await options('courses')).getByRole('menuitem', { name: /Import from a spreadsheet/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Import into Courses' });
    await dialog.waitFor();
    // Named as other spreadsheets name them, the status, grouping and author are suggested.
    expect(await dialog.getByTestId('record-import-column-1').inputValue()).toBe('status');
    expect(await dialog.getByTestId('record-import-column-2').inputValue()).toBe('terms:categories');
    expect(await dialog.getByTestId('record-import-column-3').inputValue()).toBe('author');
    await expect.poll(() => dialog.getByTestId('record-import-new').textContent()).toBe('2, as drafts to publish once checked.');
    expect(await dialog.getByTestId('record-import-terms').textContent()).toBe('1 term the file names, added to Courses.');
    await dialog.getByTestId('record-import-publish').check();
    await expect.poll(() => dialog.getByTestId('record-import-new').textContent()).toBe('2, as 1 draft and 1 published.');
    // Choosing drafts again takes it back.
    await dialog.getByTestId('record-import-draft').check();
    await expect.poll(() => dialog.getByTestId('record-import-new').textContent()).toBe('2, as drafts to publish once checked.');
    await dialog.getByTestId('record-import-publish').check();
    await dialog.getByTestId('record-import-confirm').click();
    await dialog.waitFor({ state: 'detached' });
    const batches = await so<Array<{ operations: Array<{ type: string }> }>>('batches');
    expect(batches[0].operations.map((o) => o.type)).toEqual(['collection.createTerm', 'entry.create', 'entry.create']);
    const after = await project();
    const entry = (slug: string) => Object.values(after.collections.courses.entries).find((e) => e.slug === slug);
    expect(entry('soil-science')).toMatchObject({ draft: false, author: 'Ana', terms: { categories: ['earth', 'lab-work'] } });
    expect(entry('botany')).toMatchObject({ draft: true, terms: { categories: ['earth'] } });
    await expect.poll(() => so('toasts')).toContain('Imported 2 courses as 1 draft and 1 published in Courses.');
  });
});

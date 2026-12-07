/**
 * Every collection offers the imports that fit it (#1917), through the one Import dialog (#3695), in the real Content
 * panel and store in a real browser over a stand-in for the preload bridge that applies edits with the engine: each
 * entry point opens Import for the collection it was asked from (Posts with none), which reads a file or folder
 * dropped or chosen there and hands it to its review, or says why it can't be imported; a second collection of
 * articles imports into itself, not Posts; a collection of records imports a spreadsheet or JSON file, reviewed column
 * by column and landing as one change, and exports itself as a spreadsheet; a synced one only exports.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { RecordTable } from '@shared/record-table';
import { createStarterState } from '@catalogue/starters';
import { assetUsages } from '@pipeline/apply';
import { run } from './fixtures/seo-site';

/** Each read's own ID, which names its progress and its Cancel (#3691). */
const READ = expect.stringMatching(/^post-read-/);
const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://collection-import.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostsPanel } from ${src('renderer/src/panels/PostsPanel')};`,
  `import { RecordImportDialog } from ${src('renderer/src/panels/RecordImportDialog')};`,
  `import { ImportDialog } from ${src('renderer/src/panels/ImportDialog')};`,
  `import { ConfirmHost } from ${src('renderer/src/components/ConfirmDialog')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { applyOperations } from ${src('pipeline/apply')};`,
  'window.mount = (state, assetUsage, collection) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: null, postView: 'write', contentCollection: collection",
  '  }));',
  // The review is the editor's own dialog, shown over whichever panel asked for it (Editor.tsx).
  '  const Review = () => { const m = useStore((s) => s.modal); return m && m.kind === "import" ? h(ImportDialog, { key: m.id, id: m.id, opening: m.opening, target: m.target, opener: m.opener }) : m && m.kind === "record-import" ? h(RecordImportDialog, { key: m.id, collectionId: m.collectionId, opening: m.opening, table: m.table }) : null; };',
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
  '  cancelled: () => window.cancelled,',
  '  answer: (a) => { window.answers = a; },',
  // The dialog open now: its kind, and where it was opened for.
  '  modal: () => { const m = useStore.getState().modal; return m ? { kind: m.kind, target: m.target, preview: m.preview?.id } : null; },',
  // Files dropped on Import, each with the path on this computer the bridge gives it (none for one named "nowhere").
  '  drop: (names) => { const dt = new DataTransfer(); for (const n of names) dt.items.add(new File(["x"], n)); const el = document.querySelector("[data-testid=import-drop]"); for (const type of ["dragenter", "dragover", "drop"]) el.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true })); }',
  '};'
].join('\n');

/** The preload bridge: edits go through `edit` above; the import and export calls are recorded, and answered from `window.answers`. */
const BRIDGE = `
  window.batches = [];
  window.asked = [];
  window.cancelled = [];
  window.answers = {};
  const recorded = (name) => (...args) => { window.asked.push([name, ...args]); return Promise.resolve(window.answers[name] ?? { ok: false }); };
  const answers = {
    'project.apply': (batch) => window.edit(batch),
    'project.snapshot': () => Promise.resolve(window.so.snapshot()),
    'project.reviewContentImport': recorded('reviewContentImport'),
    'project.cancelPostImport': (id) => { window.cancelled.push(id); return Promise.resolve(); },
    'project.exportCollectionCsv': recorded('exportCollectionCsv'),
    pathForFile: (file) => (file.name === 'nowhere' ? '' : '/drops/' + file.name)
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
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'collection-import',
        enforce: 'pre',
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

/** Posts, Notices (a second collection of articles) and Courses (records, with a published course at /courses/summer/). */
function site(): ProjectState {
  return run(
    createStarterState('business', 'Riverside College', false),
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'collection.create',
      collectionId: 'notices',
      name: 'Notices',
      kind: 'editorial',
      hasBody: true,
      pages: { detail: true, archive: true },
      route: '/notices/'
    },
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
    {
      type: 'entry.create',
      collectionId: 'courses',
      entryId: 'en_summer01',
      title: 'Summer',
      slug: 'summer',
      draft: false,
      values: { tuition: 900 }
    }
  );
}

const table = (rows: string[][]): RecordTable => ({ name: 'courses.csv', format: 'csv', columns: rows[0], rows: rows.slice(1) });

describe.skipIf(!browserInstalled)('the imports each collection offers (#1917)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  const so = <R = unknown>(name: string, arg?: unknown): Promise<R> =>
    page.evaluate(([name, arg]) => (globalThis as unknown as { so: Record<string, (a: unknown) => unknown> }).so[name](arg), [
      name,
      arg
    ] as const) as Promise<R>;
  const project = async () => (await so<{ state: ProjectState }>('snapshot')).state;
  async function mount(state: ProjectState, collection: string) {
    await page.evaluate(
      ([state, usage, collection]) =>
        (globalThis as unknown as { mount(s: unknown, u: unknown, c: string): void }).mount(state, usage, collection),
      [state as unknown, assetUsages(state), collection] as const
    );
  }
  const options = async (collection: string) => {
    await page.getByTestId(`collection-options-${collection}`).click();
    return page.getByRole('menu');
  };
  /** Import… in `collection`'s options, then Choose a file… in the dialog it opens. */
  const chooseFile = async (collection: string) => {
    await (await options(collection)).getByRole('menuitem', { name: /^Import…/ }).click();
    await page.getByRole('dialog', { name: 'Import', exact: true }).getByRole('button', { name: 'Choose a file…' }).click();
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
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('opens Import from a collection of articles’ options, for that collection, not Posts', async () => {
    await mount(site(), 'notices');
    const names = await items('notices');
    // One Import, whatever the file: never one item for each format.
    expect(names.filter((t) => /^Import/.test(t))).toEqual([
      'Import…A WordPress export, database dump or backup, or a folder of Markdown posts'
    ]);
    // Articles are not records: no spreadsheet export.
    expect(names.some((t) => /spreadsheet/i.test(t))).toBe(false);
    await (await options('notices')).getByRole('menuitem', { name: /^Import…/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Import', exact: true });
    await dialog.waitFor();
    expect(await dialog.getByText('Into Notices').count()).toBe(1);
    // Posts is the project's blog: an import into Notices leaves an export's pages out, and says where they come in (#4200).
    expect(await dialog.locator('.import-dialog-formats li').first().textContent()).toContain(
      'Its pages are left out here: File › Import… or Import… in Pages’ options brings them in as pages of the site, with its posts into Posts.'
    );
    expect(await dialog.locator('.import-dialog-formats b').allTextContents()).toEqual([
      'A WordPress export, database dump or backup',
      'A folder of Markdown posts'
    ]);
    // A WordPress site's database dump is offered beside its export (#3701).
    expect(await dialog.locator('.import-dialog-formats').textContent()).toContain(
      'or the site’s database dump (.sql or .sql.gz) from its host or a backup plugin'
    );
    // A backup is chosen as an export is, and needs no uploads folder beside it: Duplicator's (#3704, #3707) or All-in-One WP
    // Migration's (#3703).
    expect(await dialog.locator('.import-dialog-formats li').first().textContent()).toContain(
      'or an export and its uploads in one ZIP file; or choose a backup that holds them instead: Duplicator’s (.zip or .daf) or All-in-One WP Migration’s (.wpress).'
    );
    // Nothing is read until a file or folder is chosen or dropped.
    expect(await so('asked')).toEqual([]);
    await dialog.getByRole('button', { name: 'Choose a file…' }).click();
    await expect.poll(() => so('asked')).toEqual([['reviewContentImport', 'w', { collectionId: 'notices' }, { choose: 'file' }, READ]]);
    await dialog.getByRole('button', { name: 'Choose a folder…' }).click();
    await expect
      .poll(() => so<unknown[][]>('asked').then((a) => a[1]))
      .toEqual(['reviewContentImport', 'w', { collectionId: 'notices' }, { choose: 'folder' }, READ]);
    // The chooser was closed: the dialog stays, saying nothing.
    expect(await dialog.getByTestId('import-message').count()).toBe(0);
  });

  it('opens Import for Posts from the header while there is no collection', async () => {
    const bare = createStarterState('business', 'Riverside College', false);
    await mount(bare, null as unknown as string);
    await page.getByTestId('posts-import').click();
    const dialog = page.getByRole('dialog', { name: 'Import', exact: true });
    await dialog.waitFor();
    expect(await dialog.getByText('Into Posts').count()).toBe(1);
    await dialog.getByRole('button', { name: 'Choose a folder…' }).click();
    await expect.poll(() => so('asked')).toEqual([['reviewContentImport', 'w', { collectionId: null }, { choose: 'folder' }, READ]]);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
  });

  it('opens Import from the Journal starter’s Journal, its blog, which brings an export’s pages too (#4200)', async () => {
    const journal = createStarterState('journal', 'Kitchen notes', false);
    const [id] = Object.keys(journal.collections);
    await mount(journal, id);
    await (await options(id)).getByRole('menuitem', { name: /^Import…/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Import', exact: true });
    await dialog.waitFor();
    expect(await dialog.getByText('Into Journal').count()).toBe(1);
    const wordpress = await dialog.locator('.import-dialog-formats li').first().textContent();
    expect(wordpress).toContain('Its pages come in as pages of the site.');
    expect(wordpress).not.toContain('left out');
    await dialog.getByRole('button', { name: 'Choose a file…' }).click();
    await expect.poll(() => so('asked')).toEqual([['reviewContentImport', 'w', { collectionId: id }, { choose: 'file' }, READ]]);
  });

  it('opens Import from an empty collection of articles, beside writing the first', async () => {
    const s = site();
    s.collections.notices.entries = {};
    await mount(s, 'notices');
    await page.getByRole('button', { name: 'Import into Notices…' }).click();
    await page.getByRole('dialog', { name: 'Import', exact: true }).getByText('Into Notices').waitFor();
    expect(await so('modal')).toMatchObject({ kind: 'import', target: { collectionId: 'notices' } });
  });

  it('reads a file or folder dropped on Import, one at a time, and says why one can’t be imported', async () => {
    await mount(site(), 'notices');
    await (await options('notices')).getByRole('menuitem', { name: /^Import…/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Import', exact: true });
    await dialog.waitFor();
    await so('answer', {
      reviewContentImport: {
        ok: false,
        message: '“menu.pdf” looks like a PDF document. A PDF for visitors to download is added in Assets.'
      }
    });
    await so('drop', ['menu.pdf']);
    await expect
      .poll(() => so('asked'))
      .toEqual([['reviewContentImport', 'w', { collectionId: 'notices' }, { path: '/drops/menu.pdf' }, READ]]);
    // Said in the dialog, which stays for another try.
    await expect
      .poll(() => dialog.getByTestId('import-message').textContent())
      .toBe('“menu.pdf” looks like a PDF document. A PDF for visitors to download is added in Assets.');
    expect(await dialog.getByRole('alert').count()).toBe(1);
    await so('drop', ['a.xml', 'b.xml']);
    await expect.poll(() => dialog.getByTestId('import-message').textContent()).toBe('Drop one file or folder at a time.');
    await so('drop', ['nowhere']);
    await expect
      .poll(() => dialog.getByTestId('import-message').textContent())
      .toBe('That can’t be imported from here. Drop a file or folder from this computer, or choose one.');
    expect((await so<unknown[]>('asked')).length).toBe(1);
    // A Duplicator backup it can't take says why, and what to do instead (#3704).
    const network =
      '“site_archive.zip” is a Duplicator backup of a WordPress multisite network. Import can’t choose one site from a network yet. In WordPress, choose Tools → Export on the site to import, then import the file it saves.';
    await so('answer', { reviewContentImport: { ok: false, message: network } });
    await so('drop', ['site_archive.zip']);
    await expect.poll(() => dialog.getByTestId('import-message').textContent()).toBe(network);
    expect((await so<unknown[][]>('asked')).at(-1)).toEqual([
      'reviewContentImport',
      'w',
      { collectionId: 'notices' },
      { path: '/drops/site_archive.zip' },
      READ
    ]);
    // A WordPress export, or a backup it takes: its review takes the dialog's place, knowing where Import was opened.
    await so('answer', { reviewContentImport: { ok: true, kind: 'posts', preview: { id: 'review-1' } } });
    await so('drop', ['export.xml']);
    await expect.poll(() => so('modal')).toEqual({ kind: 'post-import', target: { collectionId: 'notices' }, preview: 'review-1' });
    expect(await so('cancelled')).toEqual([]);
  });

  it('offers a collection of records a spreadsheet’s import and export, and never WordPress', async () => {
    await mount(site(), 'courses');
    const names = await items('courses');
    expect(names.some((t) => /WordPress|Markdown/.test(t))).toBe(false);
    expect(names.filter((t) => /^Import/.test(t))).toEqual(['Import…A spreadsheet (.csv) or JSON file, a row for each entry']);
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
    expect(await page.getByTestId('posts-import-empty').count()).toBe(0);
  });

  it('a collection connected to a source, before its first sync, offers no manual Add or import in its empty state (#3187)', async () => {
    const s = site();
    delete s.collections.courses.entries.en_summer01;
    s.sources = { feed: { id: 'feed', name: 'Course feed', collectionId: 'courses' } } as unknown as ProjectState['sources'];
    await mount(s, 'courses');
    await expect.poll(() => page.getByText('No courses yet.').count()).toBe(1);
    expect(await page.getByRole('button', { name: /Add the first/ }).count()).toBe(0);
    expect(await page.getByTestId('posts-import-empty').count()).toBe(0);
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

  it('offers an empty collection of records its import, which takes a spreadsheet or JSON file', async () => {
    const s = site();
    delete s.collections.courses.entries.en_summer01;
    await mount(s, 'courses');
    await page.getByRole('button', { name: 'Import into Courses…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Import', exact: true });
    await dialog.waitFor();
    expect(await dialog.locator('.import-dialog-formats b').allTextContents()).toEqual(['A spreadsheet (.csv) or JSON file']);
    await so('answer', {
      reviewContentImport: {
        ok: false,
        message: '“export.xml” is a WordPress export. The Courses collection holds records rather than articles.'
      }
    });
    await dialog.getByRole('button', { name: 'Choose a file…' }).click();
    await expect.poll(() => so('asked')).toEqual([['reviewContentImport', 'w', { collectionId: 'courses' }, { choose: 'file' }, READ]]);
    // The file can't go there (the bridge said so): no review opens, and the dialog says why.
    await expect.poll(() => dialog.getByTestId('import-message').textContent()).toContain('holds records rather than articles');
    expect(await so('modal')).toMatchObject({ kind: 'import' });
  });

  it('says why a collection of articles without pages of its own can’t take posts', async () => {
    const s = site();
    s.collections.notices.settings.pages = { detail: false, archive: false };
    await mount(s, 'notices');
    const menu = await options('notices');
    const item = menu.getByRole('menuitem', { name: /^Import…/ });
    expect(await item.getAttribute('aria-disabled')).toBe('true');
    expect(await item.textContent()).toContain(
      'The Notices collection has no entry pages, so the posts would have no addresses. Turn its entry pages on, then import again.'
    );
    // Chosen anyway, it opens nothing and reads nothing.
    await item.click({ force: true });
    expect(await so('modal')).toBeNull();
    expect(await so('asked')).toEqual([]);
  });

  it('offers no Import in the empty state of a collection that can take nothing (#3695)', async () => {
    const s = site();
    s.collections.notices.entries = {};
    s.collections.notices.settings.pages = { detail: false, archive: false };
    await mount(s, 'notices');
    expect(await page.getByRole('button', { name: 'Import into Notices…' }).count()).toBe(0);
  });

  it('reviews a spreadsheet column by column, and imports it as one change of drafts and updates', async () => {
    await mount(site(), 'courses');
    await so('answer', {
      reviewContentImport: {
        ok: true,
        kind: 'records',
        collectionId: 'courses',
        table: table([
          ['Name', 'slug', 'Course code', 'Fee'],
          ['Soil science', '', 'SOIL-101', '1200'],
          ['Summer school', 'summer', 'SUM-1', '1.234,5']
        ])
      }
    });
    await chooseFile('courses');
    await expect.poll(() => so('asked')).toEqual([['reviewContentImport', 'w', { collectionId: 'courses' }, { choose: 'file' }, READ]]);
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
    await so('changeFirst', [
      { type: 'entry.create', collectionId: 'courses', entryId: 'en_soils99', title: 'Soils', slug: 'soil-science' }
    ]);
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
    expect(after.collections.courses.entries.en_summer01).toMatchObject({
      title: 'Summer school',
      draft: false,
      values: { tuition: 900, code: 'SUM-1' }
    });
    await expect.poll(() => so('toasts')).toContain('Imported 1 course as a draft and updated 1 course in Courses.');
  });

  it('imports new records published when chosen, keeping a draft its status names, and files them under new terms (#2129)', async () => {
    // Courses filed under categories, with none yet but Earth.
    await mount(
      run(site(), { type: 'collection.createTerm', collectionId: 'courses', taxonomyId: 'categories', label: 'Earth' }),
      'courses'
    );
    await so('answer', {
      reviewContentImport: {
        ok: true,
        kind: 'records',
        collectionId: 'courses',
        table: table([
          ['title', 'Status', 'Category', 'Author'],
          ['Soil science', '', 'Earth, Lab work', 'Ana'],
          ['Botany', 'draft', 'Earth', '']
        ])
      }
    });
    await chooseFile('courses');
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
    expect(entry('soil-science')).toMatchObject({
      draft: false,
      authors: [{ credit: 'Ana' }],
      terms: { categories: ['earth', 'lab-work'] }
    });
    expect(entry('botany')).toMatchObject({ draft: true, terms: { categories: ['earth'] } });
    await expect.poll(() => so('toasts')).toContain('Imported 2 courses as 1 draft and 1 published in Courses.');
  });
});

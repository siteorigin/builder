/**
 * New ‹entry› from Content's main list (#4078): the list shown in the writer's place while no entry is open names the
 * new entry where its New button is, in the main area, and the sidebar's own New still opens the sidebar's form. One
 * title is typed for one new entry, wherever its form shows: it is never lost, and never made twice. The list also
 * offers the collection's Categories and tags… (its groupings' own names, for records) where it has any. The real
 * Content panel, writer and store run in a real browser, over a stand-in for the preload bridge; making an entry waits
 * for the test.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://entry-list-new.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostsPanel } from ${src('renderer/src/panels/PostsPanel')};`,
  `import { PostWriter } from ${src('renderer/src/panels/PostWriter')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { Modal } from ${src('renderer/src/components/ui')};`,
  `import { remoteOpening } from ${src('shared/remote-snapshot')};`,
  `import { applyOperations } from ${src('pipeline/apply')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks(window.__packs);',
  // The editor's Import dialog, stood in for by a dialog of the same kind: what it reads is not this test's.
  'function Import() { const m = useStore((s) => s.modal); return m?.kind === "import" ? h(Modal, { title: "Import", opener: m.opener, onClose: () => useStore.setState({ modal: null }) }, h("button", null, "Choose a file…")) : null; }',
  'function Editor() {',
  '  return h("div", { style: { display: "flex" } }, h("div", { id: "panel", style: { width: "280px" } }, h(PostsPanel)), h("div", { id: "writer", style: { flex: 1 } }, h(PostWriter, { hidden: !!window.writerHidden })), h(Import));',
  '}',
  'window.mount = (state, collection, readOnly) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: readOnly ?? null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', workspace: 'posts', post: null, postView: 'write', contentCollection: collection, contentIndex: false",
  '  }));',
  "  window.reactRoot ??= createRoot(document.getElementById('root'));",
  '  flushSync(() => window.reactRoot.render(null));',
  '  flushSync(() => window.reactRoot.render(h(Editor)));',
  '};',
  // Main's side of an edit: applied, the project sent on, then answered. Making an entry waits until the test lets it go.
  'window.edit = async (batch) => {',
  '  const making = batch.operations.some((o) => o.type === "entry.create");',
  '  if (making) await new Promise((r) => (window.release = r));',
  '  else await new Promise((r) => setTimeout(r, 30));',
  '  if (making) window.release = null;',
  '  const s = useStore.getState().snapshot;',
  "  if (batch.expectedRevision !== undefined && batch.expectedRevision !== s.revision) return { ok: false, revision: s.revision, error: { code: 'STALE_REVISION', message: 'Stale' } };",
  '  const r = applyOperations(s.state, batch.operations);',
  '  const revision = s.revision + 1;',
  '  useStore.setState({ snapshot: { ...s, state: r.state, revision } });',
  "  return { ok: true, revision, results: r.results, entryId: 'h' + revision };",
  '};',
  'window.so = {',
  '  titles: (c) => Object.values(useStore.getState().snapshot.state.collections[c].entries).map((e) => e.title).sort(),',
  '  open: () => { const p = useStore.getState().post; return p && useStore.getState().snapshot.state.collections[p.collectionId].entries[p.entryId]?.title; },',
  '  toasts: () => useStore.getState().toasts.map((t) => t.text),',
  '  drafting: () => useStore.getState().drafting,',
  // The control with focus: its name, and which side of the window it is in.
  '  focused: () => { const a = document.activeElement; if (!a || a === document.body) return "body"; const where = a.closest("#panel") ? "sidebar" : a.closest("#writer") ? "main" : "elsewhere"; return `${where}: ${a.getAttribute("aria-label") ?? a.textContent?.trim() ?? a.className}`; },',
  '  waiting: () => typeof window.release === "function",',
  '  set: (patch) => flushSync(() => useStore.setState(patch)),',
  // The writer, and with it the main list, hidden (another workspace in the centre) or shown again.
  '  writer: (shown) => { window.writerHidden = !shown; flushSync(() => window.reactRoot.render(h(Editor))); },',
  // The same project as a live session's collaborator sees it.
  "  guest: () => flushSync(() => useStore.setState({ remote: { phase: 'admitted', joinId: 'j', role: 'collaborator', projectName: 'Studio', participants: [] }, snapshot: { ...useStore.getState().snapshot, workspaceKey: remoteOpening('j') } })),",
  '  modal: () => { const m = useStore.getState().modal; return m ? { kind: m.kind, target: m.target } : null; },',
  // The project as another window or a source changes it: open read-only (or open again), or the blog synced from a source.
  '  readOnly: (r) => flushSync(() => useStore.setState({ snapshot: { ...useStore.getState().snapshot, readOnly: r } })),',
  '  syncPosts: () => { const s = useStore.getState().snapshot; const state = structuredClone(s.state); state.collections.posts.settings.sourceId = "src_feed"; flushSync(() => useStore.setState({ snapshot: { ...s, state, revision: s.revision + 1 } })); },',
  '  add: (c) => { const s = useStore.getState().snapshot; const state = applyOperations(s.state, [{ type: "entry.create", collectionId: c, entryId: "en_came01", title: "Came in" }]).state; flushSync(() => useStore.setState({ snapshot: { ...s, state, revision: s.revision + 1 } })); },',
  '  release: () => window.release()',
  '};'
].join('\n');

/** The preload bridge: edits go through `edit` above; everything else answers nothing. */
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
        name: 'entry-list-new',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The panels did not bundle');
  return chunk.code;
}

/** A blog (with categories and tags) of two posts, a Team of records with no groupings, Projects grouped by specialty, and no Events yet. */
function site(): ProjectState {
  return run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_zero', title: 'Post 0', publishedAt: '2027-01-02' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_one', title: 'Post 1', publishedAt: '2027-03-02' },
    {
      type: 'collection.create',
      collectionId: 'team',
      name: 'Team',
      kind: 'structured',
      singularName: 'Team member',
      route: '/team/',
      fields: {}
    },
    { type: 'entry.create', collectionId: 'team', entryId: 'en_ana', title: 'Ana Ruiz', draft: false },
    {
      type: 'collection.create',
      collectionId: 'projects',
      name: 'Projects',
      kind: 'structured',
      singularName: 'Project',
      route: '/projects/',
      fields: {},
      taxonomies: { specialties: { label: 'Specialties', terms: {} } }
    },
    { type: 'entry.create', collectionId: 'projects', entryId: 'en_mill', title: 'Mill House', draft: false },
    {
      type: 'collection.create',
      collectionId: 'events',
      name: 'Events',
      kind: 'structured',
      singularName: 'Event',
      route: '/events/',
      fields: {}
    }
  );
}

describe.skipIf(!browserInstalled)('New ‹entry› in Content’s main list (#4078)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const start = site();

  const so = <R = unknown>(name: string, arg?: unknown): Promise<R> =>
    page.evaluate(([name, arg]) => (globalThis as unknown as { so: Record<string, (a: unknown) => unknown> }).so[name](arg), [
      name,
      arg
    ] as const) as Promise<R>;
  const focused = () => so<string>('focused');
  const titles = (c = 'posts') => so<string[]>('titles', c);
  const main = () => page.locator('#writer');
  const sidebar = () => page.locator('#panel');
  async function release() {
    await expect.poll(() => so<boolean>('waiting')).toBe(true);
    await so('release');
  }
  async function mount(collection: string, readOnly: unknown = null, state: ProjectState = start) {
    await page.evaluate(
      ([state, collection, readOnly]) =>
        (globalThis as unknown as { mount(s: unknown, c: unknown, r: unknown): void }).mount(state, collection, readOnly),
      [state as unknown, collection, readOnly] as const
    );
    await main().locator('.entry-list').waitFor();
  }

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__packs = ${JSON.stringify(listThemes()).replace(/</g, '\\u003c')};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('names the new entry in the main list where its New button is, and makes it from there', async () => {
    await mount('posts');
    await main().getByRole('button', { name: 'New post', exact: true }).click();
    await expect.poll(focused).toBe('main: New post title');
    // Nothing opens in the sidebar: one form, where it was asked for.
    expect(await sidebar().getByLabel('New post title').count()).toBe(0);
    await page.keyboard.type('Post 2');
    await page.keyboard.press('Enter');
    await release();
    await expect.poll(() => so('open')).toBe('Post 2');
    expect(await titles()).toEqual(['Post 0', 'Post 1', 'Post 2']);
  });

  it('keeps one title for one new entry, wherever its form shows: moved between the two, never doubled', async () => {
    await mount('posts');
    // Typed in the sidebar's form, then New in the main list: the same title, brought here.
    await sidebar().getByRole('button', { name: 'New post', exact: true }).click();
    await expect.poll(focused).toBe('sidebar: New post title');
    await page.keyboard.type('Spring hours');
    await main().getByRole('button', { name: 'New post', exact: true }).click();
    await expect.poll(focused).toBe('main: New post title');
    expect(await main().getByLabel('New post title').inputValue()).toBe('Spring hours');
    expect(await sidebar().getByLabel('New post title').count()).toBe(0);
    // And back with the sidebar's New, with what was typed here since.
    await page.keyboard.type(' and more');
    await sidebar().getByRole('button', { name: 'New post', exact: true }).click();
    await expect.poll(focused).toBe('sidebar: New post title');
    expect(await sidebar().getByLabel('New post title').inputValue()).toBe('Spring hours and more');
    expect(await main().getByLabel('New post title').count()).toBe(0);
    // Sent twice before it is made: one entry. Neither New takes it elsewhere, nor takes focus from what is typed ahead.
    await main().getByRole('button', { name: 'New post', exact: true }).click();
    await expect.poll(focused).toBe('main: New post title');
    await page.keyboard.press('Enter');
    await expect.poll(focused).toBe('main: Text for “Spring hours and more”');
    await main().locator('form.entry-list-add').evaluate('(form) => form.requestSubmit()');
    // The sidebar's New is held meanwhile: pressed, nothing begins, nothing moves, and what is typed ahead keeps focus.
    const held = sidebar().getByRole('button', { name: 'New post', exact: true });
    expect(await held.getAttribute('aria-disabled')).toBe('true');
    await held.click({ force: true });
    expect(await focused()).toBe('main: Text for “Spring hours and more”');
    expect(await sidebar().getByLabel('New post title').count()).toBe(0);
    expect(await main().getByLabel('New post title').inputValue()).toBe('Spring hours and more');
    await release();
    await expect.poll(() => so('open')).toBe('Spring hours and more');
    expect(await titles()).toEqual(['Post 0', 'Post 1', 'Spring hours and more']);
    await expect.poll(() => so('drafting')).toBe(0);
    expect(await page.getByLabel('New post title').count()).toBe(0);
  });

  it('keeps a title typed in the main list when the list goes, in the sidebar’s form, until it is sent', async () => {
    await mount('posts');
    await main().getByRole('button', { name: 'New post', exact: true }).click();
    await expect.poll(focused).toBe('main: New post title');
    await page.keyboard.type('Kiln notes');
    // A change not made yet: Save and leaving the project say so.
    await expect.poll(() => so('drafting')).toBe(1);
    // An entry opened from the sidebar takes the list's place: the title is in the sidebar's form now, which leaves
    // focus where it is.
    await sidebar().locator('[data-post="en_zero"]').click();
    await expect.poll(() => so('open')).toBe('Post 0');
    expect(await sidebar().getByLabel('New post title').inputValue()).toBe('Kiln notes');
    expect(await focused()).not.toBe('sidebar: New post title');
    expect(await so('drafting')).toBe(1);
    // Back to the list without touching it: it is the list's again.
    await so('set', { post: null });
    await expect.poll(() => main().getByLabel('New post title').count()).toBe(1);
    expect(await sidebar().getByLabel('New post title').count()).toBe(0);
    // Worked on in the sidebar, it stays there when the list comes back.
    await sidebar().locator('[data-post="en_zero"]').click();
    await expect.poll(() => so('open')).toBe('Post 0');
    await sidebar().getByLabel('New post title').click();
    await so('set', { post: null });
    await main().locator('.entry-list').waitFor();
    expect(await sidebar().getByLabel('New post title').inputValue()).toBe('Kiln notes');
    expect(await main().getByLabel('New post title').count()).toBe(0);
    await sidebar().getByRole('button', { name: 'Create draft' }).click();
    await release();
    await expect.poll(() => so('open')).toBe('Kiln notes');
    expect(await titles()).toEqual(['Kiln notes', 'Post 0', 'Post 1']);
    expect(await so('drafting')).toBe(0);
  });

  it('puts the main list’s form away with Cancel or Escape, back on its New, and a form left empty goes with the list', async () => {
    await mount('posts');
    const add = main().getByRole('button', { name: 'New post', exact: true });
    await add.click();
    await expect.poll(focused).toBe('main: New post title');
    expect(await add.getAttribute('aria-expanded')).toBe('true');
    await page.keyboard.type('Gone');
    await main().getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(focused).toBe('main: New post');
    expect(await add.getAttribute('aria-expanded')).toBe('false');
    expect(await so('drafting')).toBe(0);
    // Escape, and New again with nothing typed, put it away too.
    await add.click();
    await expect.poll(focused).toBe('main: New post title');
    await page.keyboard.press('Escape');
    await expect.poll(focused).toBe('main: New post');
    await add.click();
    await expect.poll(() => main().getByLabel('New post title').count()).toBe(1);
    await add.click();
    await expect.poll(() => main().getByLabel('New post title').count()).toBe(0);
    // Left empty while another collection is chosen: nothing comes back in the sidebar.
    await add.click();
    await expect.poll(focused).toBe('main: New post title');
    await so('set', { contentCollection: 'team' });
    await main().getByRole('button', { name: 'New team member', exact: true }).waitFor();
    expect(await page.getByLabel(/^New (post|team member) title$/).count()).toBe(0);
    expect(await titles()).toEqual(['Post 0', 'Post 1']);
    // An empty collection's form takes its first action's place, and gives it back.
    await mount('events');
    const first = main().getByRole('button', { name: 'Add the first event' });
    await first.click();
    await expect.poll(focused).toBe('main: New event title');
    expect(await first.count()).toBe(0);
    await page.keyboard.press('Escape');
    await expect.poll(focused).toBe('main: Add the first event');
    await first.click();
    await expect.poll(focused).toBe('main: New event title');
    await main().getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(focused).toBe('main: Add the first event');
  });

  // #5230: one empty state on screen, the main list's, with one primary action; Add fields leads where the collection
  // has no fields yet, as its note asks.
  it('keeps an empty collection’s explanation and actions to the main list, leading with Add fields where it has none', async () => {
    const primaries = () => page.locator('.btn-primary').allInnerTexts();
    const actions = (side: ReturnType<typeof main>, cls: string) => side.locator(`${cls} .btn`).allInnerTexts();
    await mount('events');
    expect((await sidebar().locator('.panel-body').innerText()).trim()).toBe('No events yet.');
    expect(await sidebar().locator('.posts-empty').count()).toBe(0);
    expect(await main().locator('.entry-list-empty').innerText()).toContain('Add the fields first');
    // A one-time copy and a connected source side by side, after the first entry (#5458).
    expect((await actions(main(), '.entry-list-empty')).map((t) => t.trim())).toEqual([
      'Add fields',
      'Add the first event',
      'Import…',
      'Connect external source…'
    ]);
    expect((await primaries()).map((t) => t.trim())).toEqual(['Add fields']);
    // It opens the collection's settings, at its fields.
    await main().getByTestId('entry-list-add-fields').click();
    await page.getByRole('dialog').waitFor();
    await page.keyboard.press('Escape');
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0);
    // The first entry is still there to begin, with a title alone, and Escape gives focus back to it.
    await main().getByRole('button', { name: 'Add the first event', exact: true }).click();
    await expect.poll(focused).toBe('main: New event title');
    await page.keyboard.press('Escape');
    await expect.poll(focused).toBe('main: Add the first event');
    // With no main list on screen, the sidebar's own empty state says it all, in the same order.
    await so('writer', false);
    expect((await actions(sidebar(), '.posts-empty')).map((t) => t.trim())).toEqual([
      'Add fields',
      'Add the first event',
      'Import…',
      'Connect external source…'
    ]);
    expect((await primaries()).map((t) => t.trim())).toEqual(['Add fields']);
    await so('writer', true);
    // A collection with fields, or of articles, leads with its first entry, and offers no Add fields.
    const empty = run(start, {
      type: 'collection.create',
      collectionId: 'notices',
      name: 'Notices',
      kind: 'editorial',
      singularName: 'Notice',
      route: '/notices/'
    });
    await mount('notices', null, empty);
    expect((await sidebar().locator('.panel-body').innerText()).trim()).toBe('No notices yet.');
    expect((await primaries()).map((t) => t.trim())).toEqual(['Add the first notice']);
    expect(await page.getByRole('button', { name: 'Add fields' }).count()).toBe(0);
  });

  // #5230: entered from the sidebar, an empty collection's first action is the main list's own, never the form of a new
  // entry still being named there for another collection.
  it('focuses an empty collection’s own first action in the main list when it is chosen in the sidebar', async () => {
    await mount('team');
    await main().getByRole('button', { name: 'New team member', exact: true }).click();
    await expect.poll(focused).toBe('main: New team member title');
    await page.keyboard.type('Ada Lovelace');
    await sidebar().getByRole('button', { name: 'Browse collections' }).click();
    await sidebar().locator('[data-collection="events"]').click();
    await main().locator('.entry-list-empty').waitFor();
    expect(await main().getByLabel('New team member title').inputValue()).toBe('Ada Lovelace');
    await expect.poll(focused).toBe('main: Add fields');
  });

  it('says a new entry begun for another collection is still open, rather than making it one of this', async () => {
    await mount('posts');
    await main().getByRole('button', { name: 'New post', exact: true }).click();
    await expect.poll(focused).toBe('main: New post title');
    await page.keyboard.type('Open studio');
    await so('set', { contentCollection: 'team' });
    // Team's list shows: the post's title stays in the main list, still for Posts, as the sidebar's would.
    await main().getByRole('button', { name: 'New team member', exact: true }).waitFor();
    expect(await main().locator('.entry-list-add-heading').innerText()).toBe('New post in Posts');
    expect(await sidebar().getByLabel('New post title').count()).toBe(0);
    await page.evaluate('document.activeElement?.blur()');
    await main().getByRole('button', { name: 'New team member', exact: true }).click();
    await expect
      .poll(() => so<string[]>('toasts'))
      .toContain('The new post begun in Posts is still open. Create or cancel it, then add a team member.');
    await expect.poll(focused).toBe('main: New post title');
    expect(await main().getByLabel('New post title').inputValue()).toBe('Open studio');
    expect(await page.getByLabel('New team member title').count()).toBe(0);
  });

  it('keeps a title in view, to cancel, once its collection is synced from a source meanwhile', async () => {
    await mount('posts');
    await main().getByRole('button', { name: 'New post', exact: true }).click();
    await expect.poll(focused).toBe('main: New post title');
    await page.keyboard.type('Gallery night');
    await so('syncPosts');
    await expect.poll(() => main().getByRole('button', { name: 'Create draft' }).isDisabled()).toBe(true);
    expect(await main().getByLabel('New post title').inputValue()).toBe('Gallery night');
    await main().getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => page.getByLabel('New post title').count()).toBe(0);
    expect(await so('drafting')).toBe(0);
  });

  it('offers the collection’s Categories and tags… in the main list, and its groupings’ names for records', async () => {
    await mount('posts');
    await main().getByRole('button', { name: 'Categories and tags…' }).click();
    await expect(page.getByRole('dialog', { name: 'Categories and tags' }).count()).resolves.toBe(1);
    await page.getByRole('button', { name: 'Done' }).click();
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0);
    await mount('projects');
    await main().getByRole('button', { name: 'Specialties…' }).click();
    await expect(page.getByRole('dialog', { name: 'Specialties' }).count()).resolves.toBe(1);
    // Let go of once the project is open read-only, and not shown again when it can be changed again.
    await so('readOnly', { reason: 'Opened read-only.' });
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0);
    await so('readOnly', null);
    await main().getByRole('button', { name: 'Specialties…' }).waitFor();
    expect(await page.getByRole('dialog').count()).toBe(0);
  });

  it('offers no Categories and tags… while the project is read-only, nor for a collection with no groupings', async () => {
    await mount('posts', { reason: 'Opened read-only.' });
    await expect(main().getByRole('button', { name: 'Collection settings' }).count()).resolves.toBe(0);
    expect(
      await main()
        .getByRole('button', { name: /Categories and tags/ })
        .count()
    ).toBe(0);
    await mount('team');
    await main().getByRole('button', { name: 'Collection settings' }).waitFor();
    expect(
      await main()
        .getByRole('button', { name: /Groupings|Categories/ })
        .count()
    ).toBe(0);
  });

  // #4205: the main list's empty state offers Import… wherever the sidebar's does, and nowhere else. While the main list
  // shows, the sidebar's empty state is a quiet status (#5230): Import… is the list's alone.
  const imports = () => Promise.all([sidebar(), main()].map((side) => side.getByRole('button', { name: /^Import into .+…$/ }).count()));

  it('offers Import into an empty collection from the main list, opening Import for that collection', async () => {
    const empty = run(start, {
      type: 'collection.create',
      collectionId: 'notices',
      name: 'Notices',
      kind: 'editorial',
      route: '/notices/'
    });
    for (const [collection, name] of [
      ['notices', 'Notices'],
      ['events', 'Events']
    ]) {
      await mount(collection, null, empty);
      expect(await imports()).toEqual([0, 1]);
      await main()
        .getByRole('button', { name: `Import into ${name}…`, exact: true })
        .click();
      await expect.poll(() => so('modal')).toEqual({ kind: 'import', target: { collectionId: collection } });
      await so('set', { modal: null });
    }
    // As the sidebar's: kept while the form is the main list's, gone while the sidebar's form is in its empty state's place.
    await main().getByRole('button', { name: 'Add the first event', exact: true }).click();
    await expect.poll(focused).toBe('main: New event title');
    expect(await imports()).toEqual([0, 1]);
    await page.keyboard.press('Escape');
    // The sidebar's own empty state, while no main list shows: its form, begun there, stays the sidebar's once the
    // list shows again, and takes its empty state's place, Import… with it, in both.
    await so('writer', false);
    expect(await imports()).toEqual([1, 0]);
    await sidebar().getByRole('button', { name: 'Add the first event', exact: true }).click();
    await expect.poll(focused).toBe('sidebar: New event title');
    await so('writer', true);
    await main().locator('.entry-list-empty').waitFor();
    expect(await imports()).toEqual([0, 0]);
    // With the sidebar hidden, its form takes nothing's place: the main list, all there is, still offers it.
    await so('set', { leftTab: null });
    expect(await main().getByTestId('entry-list-import').count()).toBe(1);
    await so('set', { leftTab: 'posts' });
    // Put away, the sidebar is quiet again, and focus goes on to the main list's first action.
    await sidebar().getByLabel('New event title').focus();
    await page.keyboard.press('Escape');
    await expect.poll(focused).toBe('main: Add fields');
    expect(await imports()).toEqual([0, 1]);
  });

  it('gives focus back to Import when its dialog is closed, and on to the find once entries have come in', async () => {
    await mount('events');
    const button = main().getByTestId('entry-list-import');
    await button.click();
    await page.getByRole('dialog', { name: 'Import' }).waitFor();
    await page.keyboard.press('Escape');
    await expect.poll(focused).toBe('main: Import into Events…');
    await button.click();
    await page.getByRole('dialog', { name: 'Import' }).waitFor();
    await so('add', 'events');
    await page.keyboard.press('Escape');
    await expect.poll(focused).toBe('main: Find events by title, address or fields');
  });

  it('keeps focus in the main list when Import goes while its dialog is open', async () => {
    await mount('events');
    await main().getByTestId('entry-list-import').click();
    await page.getByRole('dialog', { name: 'Import' }).waitFor();
    // Open read-only in this window meanwhile: no Import, nor New, so the heading is what is left.
    await so('readOnly', { reason: 'locked' });
    await page.keyboard.press('Escape');
    await expect.poll(focused).toBe('main: Events');
  });

  it('offers no Import where the collection takes nothing, or a source it has lost locked it', async () => {
    // Articles with no pages of their own take no posts.
    const unpaged = run(start, {
      type: 'collection.create',
      collectionId: 'notices',
      name: 'Notices',
      kind: 'editorial',
      pages: { detail: false, archive: false },
      route: '/notices/'
    });
    await mount('notices', null, unpaged);
    expect(await imports()).toEqual([0, 0]);
    // Posts would still take an export's pages, but its entries are a source's, though the source is gone.
    const orphaned = run(createStarterState('business', 'Riverside Studio', false), { type: 'collection.create', collectionId: 'posts' });
    await mount('posts', null, orphaned);
    expect(await imports()).toEqual([0, 1]);
    orphaned.collections.posts.settings.sourceId = 'src_gone';
    await mount('posts', null, orphaned);
    expect(await imports()).toEqual([0, 0]);
  });

  it('offers no Import in either empty state where nothing can come in here', async () => {
    // Open read-only in this window.
    await mount('events', { reason: 'locked' });
    expect(await imports()).toEqual([0, 0]);
    // A guest, in the same project.
    await mount('events');
    expect(await imports()).toEqual([0, 1]);
    await so('guest');
    await expect.poll(imports).toEqual([0, 0]);
    await page.goto(`${SITE}/`);
    // Filled by a source, before its first sync and after.
    const connected = structuredClone(start);
    connected.sources = {
      ...connected.sources,
      src_feed: { id: 'src_feed', name: 'Feed', adapter: 'rest', collectionId: 'events' } as never
    };
    await mount('events', null, connected);
    expect(await imports()).toEqual([0, 0]);
    connected.collections.events.settings.sourceId = 'src_feed';
    await mount('events', null, connected);
    expect(await imports()).toEqual([0, 0]);
  });
});

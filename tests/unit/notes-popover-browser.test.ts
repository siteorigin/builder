/**
 * The toolbar's Notes & tasks (#770, #2890) in a real browser, with the app's own styles: the count of what is open,
 * the Notes view of its window, a note pinned where the editor is, resolving one, a note's More menu, and a note taking
 * the editor to its page and element.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { EditOperation } from '@shared/ops';
import { entryRoute } from '@shared/collections';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://notes-popover.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { NotesControl } from ${renderer('panels/NotesPopover')};`,
  `import { openMenus } from ${renderer('components/ui')};`,
  `import { showProjectTasks } from ${renderer('lib/project-tasks')};`,
  `import { openChangeView } from ${renderer('lib/open-destination')};`,
  `import { useStore, pendingConfirms } from ${renderer('store')};`,
  'window.__confirms = pendingConfirms;',
  `import { applyOperations } from ${JSON.stringify(resolve('src/pipeline/apply'))};`,
  'window.__store = useStore;',
  // Main's side of an edit: the batch applied to the project, sent back as its new snapshot. A task made from a note that
  // the batch ticks off resolves the note there (#4040), while the note still says what it did then (#5749), which the
  // editor is then sent.
  'window.__apply = async (batch, opts) => {',
  '  window.__calls.push(["project.apply", batch.operations, opts?.label]);',
  '  const snap = useStore.getState().snapshot;',
  '  const next = applyOperations(snap.state, batch.operations).state;',
  '  const was = new Map((snap.state.tasks?.items ?? []).map((t) => [t.id, t.done]));',
  '  const ticked = (next.tasks?.items ?? []).filter((t) => t.sourceNoteId && t.done && was.get(t.id) === false);',
  '  const resolves = (n) => !n.resolved && ticked.some((t) => t.sourceNoteId === n.id && t.sourceNoteText === n.text);',
  '  useStore.setState({ snapshot: { ...snap, state: next, revision: snap.revision + 1 } });',
  '  if (window.__notes.notes.some(resolves)) {',
  '    window.__notes = { ...window.__notes, notes: window.__notes.notes.map((n) => (resolves(n) ? { ...n, resolved: true } : n)) };',
  "    useStore.setState({ notes: { ...window.__notes, opening: 'w1' } });",
  '  }',
  '  return { ok: true, revision: snap.revision + 1, results: [] };',
  '};',
  'window.__openMenus = openMenus;',
  'window.__showProjectTasks = showProjectTasks;',
  'window.__openChangeView = openChangeView;',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', rightTab: 'inspect', dockOpen: true, pageId: state.site.homePageId, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] }, notes: window.__notes ? { ...window.__notes, opening: 'w1' } : null }));",
  // Its button in the toolbar, mid-bar, so the window it hangs from it is lined up with it and not with the window's edge.
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h('header', { className: 'toolbar', style: { display: 'flex', alignItems: 'center', justifyContent: 'center', height: 52 } }, h(NotesControl)))));"
].join('\n');

/** The preload bridge: the notes calls are recorded and answered by the page's `__answer`; everything else answers nothing. */
const BRIDGE = `
  window.__calls = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'project.apply') return window.__apply(...args);
      if (path.startsWith('notes.')) {
        window.__calls.push([path, ...args]);
        return Promise.resolve(window.__answer(path, args));
      }
      if (path.startsWith('ai.')) window.__calls.push([path]);
      return any('');
    }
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
        name: 'notes-popover',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the Notes popover did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

describe.skipIf(!browserInstalled)('the toolbar’s Notes (#770)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Test Studio', false);
  const home = state.site.homePageId;
  const other = Object.keys(state.pages).find((id) => id !== home)!;
  const node = Object.keys(state.pages[other].nodes)[0];
  const target = { owner: { kind: 'page', id: other }, instancePath: [], nodeId: node };
  // The page the note is on no longer shows the shared header its element is in.
  state.pages[other].showHeader = false;
  const header = { owner: { kind: 'shell', id: 'header' }, instancePath: [], nodeId: Object.keys(state.site.shell.header.nodes)[0] };
  // A blog, for notes a guest left on one of its posts and on its index (#2186).
  state.collections = applyOperations(state, [
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_kiln',
      title: 'New kiln',
      publishedAt: '2026-04-01',
      draft: false,
      body: ['New kiln.']
    },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_glaze',
      title: 'Glaze night',
      publishedAt: '2026-03-01',
      draft: false,
      body: ['Glaze night.']
    }
  ] as EditOperation[]).state.collections;
  const notes = {
    notes: [
      {
        id: 'n1',
        text: 'Swap this hero photo',
        authorName: 'Ann',
        authorRole: 'viewer',
        createdAt: Date.now() - 5 * 60_000,
        pageId: other,
        target,
        viewportWidth: 390,
        resolved: false
      },
      {
        id: 'n5',
        text: 'Fix the menu',
        authorName: 'Ann',
        authorRole: 'viewer',
        createdAt: Date.now() - 60_000,
        pageId: other,
        target: header,
        resolved: true
      },
      {
        id: 'n2',
        text: 'Fixed the price',
        authorName: 'Bo',
        authorRole: 'collaborator',
        createdAt: Date.now() - 60_000,
        pageId: home,
        target: null,
        viewportWidth: 4000,
        resolved: true
      }
    ],
    guestNotes: true
  };

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const open = async () => {
    page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    const project = JSON.stringify(state).replace(/</g, '\\u003c');
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project}; window.__notes = ${JSON.stringify(notes)};
          window.__answer = (path, args) => {
            if (path === 'notes.add') {
              const { pageId, collectionId, entryId, target } = args[1];
              const place = pageId !== undefined ? { pageId } : { collectionId, entryId };
              return { ok: true, notes: { notes: [{ id: 'n3', text: args[1].text, authorName: 'Host', authorRole: 'host', createdAt: Date.now(), ...place, target: target ?? null, resolved: false }, ...window.__notes.notes], guestNotes: true } };
            }
            if (path === 'notes.edit') {
              if (window.__editRefusal) return { ok: false, message: window.__editRefusal };
              return { ok: true, notes: { notes: window.__notes.notes.map((n) => (n.id === args[1] ? { ...n, text: args[2].trim() } : n)), guestNotes: true } };
            }
            if (path === 'notes.delete') { window.__notes = { ...window.__notes, notes: window.__notes.notes.filter((n) => n.id !== args[1]) }; return { ok: true, notes: window.__notes }; }
            if (path === 'notes.resolve') return { ok: true, notes: { notes: window.__notes.notes.map((n) => (n.id === args[1] ? { ...n, resolved: args[2] } : n)), guestNotes: true } };
            return { ok: true };
          };</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('.notes-btn').waitFor();
  };
  /** Opens the window at its Notes view: the author's own opens at Tasks, and keeps the view last chosen. */
  const openNotes = async () => {
    await page.click('.notes-btn');
    await page.locator('.notes-popover').waitFor();
    await page.getByRole('tab', { name: /^Notes/ }).click();
    await page.locator('.notes-popover .notes-view').waitFor();
  };
  /** The items a note's More menu offers, read and put away again. */
  const noteMenu = async (text: string) => {
    await page.locator(`.notes-row:has-text(${JSON.stringify(text)}) .note-more`).click();
    const menu = page.getByRole('menu', { name: 'Note actions' });
    await menu.waitFor();
    const items = await menu.getByRole('menuitem').allInnerTexts();
    await page.keyboard.press('Escape');
    await expect.poll(() => menu.count()).toBe(0);
    return items.map((t) => t.trim());
  };

  it('shows how many notes are open, lists them, and pins a new one where the editor is', async () => {
    await open();
    // What is open, in words; the button shows the total beside its word or glyph.
    expect(await page.getAttribute('.notes-btn', 'aria-label')).toBe('Notes & tasks, 1 note open');
    expect(await page.textContent('.notes-btn .notes-count-total')).toBe('1');
    await page.click('.notes-btn');
    await page.locator('.notes-popover').waitFor();
    // The window's identity, and its two views: the author's own opens at Tasks.
    expect(await page.getByRole('heading', { name: 'Notes & tasks', level: 2 }).count()).toBe(1);
    expect(await page.getByRole('tab', { name: 'Tasks', exact: true }).getAttribute('aria-selected')).toBe('true');
    await page.getByRole('tab', { name: 'Notes, 1 open', exact: true }).click();
    expect(await page.getByRole('tab', { name: 'Notes, 1 open', exact: true }).getAttribute('aria-selected')).toBe('true');
    // The Notes tab counts what is open, so the open notes have no head of their own repeating it (#5781).
    expect(await page.getByRole('heading', { name: 'Open', level: 3 }).count()).toBe(0);
    expect(await page.locator('.notes-list[aria-label="Open notes"] .notes-row').count()).toBe(1);
    expect(await page.textContent('.notes-list[aria-label="Open notes"] .notes-body')).toBe('Swap this hero photo');
    // Where it is heads its run of notes, said once; the row says when and by whom, and tells a screen reader where.
    expect(await page.textContent('.notes-list[aria-label="Open notes"] .notes-group-head')).toMatch(/^.+ on .+, Phone, 390 px$/);
    expect(await page.textContent('.notes-list[aria-label="Open notes"] .notes-meta')).toBe('5 min ago by Ann');
    expect(await page.textContent('.notes-list[aria-label="Open notes"] .notes-jump')).toMatch(
      /^Swap this hero photo, on .+ on .+, Phone, 390 px$/
    );
    expect(await page.textContent('.notes-view .notes-fold > summary')).toBe('Resolved 2');
    // Pinned to the page shown, since nothing on it is selected.
    expect(await page.textContent('.notes-where')).toBe(`Pins to ${state.pages[home].title}`);
    await page.fill('.notes-form textarea', 'Confirm the pricing copy');
    // Counted only from 80% of the limit; the limit itself is in the field's description.
    expect(await page.locator('.notes-composer-count').count()).toBe(0);
    await page.fill('.notes-form textarea', 'x'.repeat(230));
    expect(await page.textContent('.notes-composer-count')).toBe('50 left');
    await page.fill('.notes-form textarea', 'x'.repeat(290));
    expect(await page.textContent('.notes-composer-count.over')).toBe('10 too many');
    expect(await page.getAttribute('.notes-form textarea', 'aria-invalid')).toBe('true');
    await page.fill('.notes-form textarea', 'Confirm the pricing copy');
    await page.keyboard.press('Enter');
    await page.locator('.notes-list[aria-label="Open notes"] .notes-row').nth(1).waitFor();
    // Written at the canvas's width (#2188).
    expect(await page.evaluate<unknown[]>('window.__calls')).toEqual([
      ['notes.add', 'w1', { text: 'Confirm the pricing copy', pageId: home, target: null, viewportWidth: 1280 }]
    ]);
    expect(await page.inputValue('.notes-form textarea')).toBe('');
    expect(await page.textContent('.notes-btn .notes-count-total')).toBe('2');
  });

  it('edits a host’s own note in its row, never a guest’s, and keeps the note as it was when the text is refused (#4036)', async () => {
    await open();
    // The host's own note beside the guests' two.
    const mine = {
      id: 'h1',
      text: 'Typo hree',
      authorName: 'Host',
      authorRole: 'host',
      createdAt: Date.now(),
      pageId: other,
      target,
      viewportWidth: 390,
      resolved: false
    };
    await page.evaluate(
      `window.__notes = { ...window.__notes, notes: [${JSON.stringify(mine)}, ...window.__notes.notes] }; window.__store.setState({ notes: { ...window.__notes, opening: 'w1' } })`
    );
    await openNotes();
    // Only the host's note offers it; a guest's is only deleted.
    expect(await noteMenu('Typo hree')).toContain('Edit note');
    expect(await noteMenu('Swap this hero photo')).not.toContain('Edit note');
    const row = page.locator('.notes-row[data-note="h1"]');
    await row.locator('.note-more').click();
    await page.getByRole('menuitem', { name: 'Edit note' }).click();
    const field = row.getByRole('textbox', { name: 'Edit note' });
    await expect.poll(() => field.inputValue()).toBe('Typo hree');
    await expect.poll(() => page.evaluate("document.activeElement?.getAttribute('aria-label')")).toBe('Edit note');
    // Empty and over the limit are said, and send nothing.
    await field.fill('   ');
    await page.keyboard.press('Enter');
    await field.fill('x'.repeat(290));
    expect(await row.locator('.notes-composer-count.over').textContent()).toBe('10 too many');
    await page.keyboard.press('Enter');
    expect(await page.evaluate<unknown[]>('window.__calls')).toEqual([]);
    // The host refusing the change leaves the field for another try, and the note as it was.
    await field.fill('Typo here');
    await page.evaluate("window.__editRefusal = 'That note has already been deleted.'");
    await page.keyboard.press('Enter');
    await page.waitForFunction('window.__calls.length === 1');
    expect(await field.inputValue()).toBe('Typo here');
    expect(await page.evaluate<string[]>('window.__store.getState().toasts.map((t) => t.text)')).toContain(
      'That note has already been deleted.'
    );
    // Kept: the row shows the new text, with the note's place and width as they were.
    await page.evaluate('window.__editRefusal = null');
    await row.getByRole('button', { name: 'Save' }).click();
    await page.locator('.notes-row:has-text("Typo here") .notes-jump').waitFor();
    expect((await page.evaluate<unknown[][]>('window.__calls')).map((c) => c.slice(0, 3))).toEqual([
      ['notes.edit', 'w1', 'h1'],
      ['notes.edit', 'w1', 'h1']
    ]);
    expect(await page.locator('.notes-row:has-text("Typo here") .notes-jump').textContent()).toContain('390');
    // Escape from a button too puts it away, and the popover stays; Enter without a change sends nothing.
    await page.locator('.notes-row[data-note="h1"] .note-more').click();
    await page.getByRole('menuitem', { name: 'Edit note' }).click();
    await page.locator('.notes-row[data-note="h1"] .notes-edit').getByRole('button', { name: 'Cancel' }).focus();
    await page.keyboard.press('Escape');
    await page.locator('.notes-row[data-note="h1"] .notes-edit').waitFor({ state: 'detached' });
    expect(await page.locator('.notes-popover').count()).toBe(1);
    expect(await page.evaluate<number>('window.__calls.length')).toBe(2);
    // Enter on words left as they were sends nothing.
    await page.locator('.notes-row[data-note="h1"] .note-more').click();
    await page.getByRole('menuitem', { name: 'Edit note' }).click();
    await page.getByRole('textbox', { name: 'Edit note' }).press('Enter');
    await page.locator('.notes-row[data-note="h1"] .notes-edit').waitFor({ state: 'detached' });
    expect(await page.evaluate<number>('window.__calls.length')).toBe(2);
    // Escape puts the edit away without sending anything.
    await noteMenu('Typo here');
    await page.locator('.notes-row:has-text("Typo here") .note-more').click();
    await page.getByRole('menuitem', { name: 'Edit note' }).click();
    await page.getByRole('textbox', { name: 'Edit note' }).fill('Changed my mind');
    await page.keyboard.press('Escape');
    await page.locator('.notes-row:has-text("Typo here") .notes-jump').waitFor();
    expect(await page.evaluate<number>('window.__calls.length')).toBe(2);
  });

  it('resolves a note, and takes the editor to a note’s page with its element selected', async () => {
    await open();
    await openNotes();
    // The row follows the host's answer: the note moves to Resolved once it is kept.
    await page.click('.notes-list[aria-label="Open notes"] .note-resolve');
    await page.locator('.notes-view .notes-empty.all-done').waitFor();
    expect(await page.locator('.notes-list[aria-label="Open notes"]').count()).toBe(0);
    expect(await page.evaluate<unknown[]>('window.__calls')).toEqual([['notes.resolve', 'w1', 'n1', true]]);
    // A resolved note still goes where it is about.
    await page.click('.notes-fold summary');
    await page.click('.notes-fold .notes-jump >> text=Swap this hero photo');
    expect(await page.locator('.notes-popover').count()).toBe(0);
    // At the width it was written at (#2188).
    const at = await page.evaluate<{ pageId: string; selection: unknown; viewport: number }>(
      '(() => { const s = window.__store.getState(); return { pageId: s.pageId, selection: s.selection, viewport: s.viewport }; })()'
    );
    expect(at).toEqual({ pageId: other, selection: target, viewport: 390 });
    // A width the canvas cannot show is said, and the canvas stays as it is. The window comes back at Notes.
    await page.click('.notes-btn');
    await page.click('.notes-fold summary');
    expect(await page.textContent('.notes-fold .notes-row:has-text("Fixed the price") .notes-jump')).toContain(', 4000 px');
    await page.click('.notes-fold .notes-jump >> text=Fixed the price');
    expect(await page.evaluate('window.__store.getState().viewport')).toBe(390);
  });

  it('opens the post a guest left a note on in the preview, and the collection’s index for a note on it (#2186)', async () => {
    await open();
    const name = state.collections.posts.settings.name;
    const guestNote = (id: string, text: string, place: Record<string, string | number>) => ({
      id,
      text,
      authorName: 'Ann',
      authorRole: 'viewer',
      createdAt: Date.now(),
      target: null,
      resolved: false,
      ...place
    });
    const both = [
      guestNote('n7', 'Brighter photo', { collectionId: 'posts', entryId: 'en_kiln', viewportWidth: 834 }),
      guestNote('n8', 'Fewer posts per page', { collectionId: 'posts', viewportWidth: 390 })
    ];
    await page.evaluate(`window.__store.setState({ notes: { notes: ${JSON.stringify(both)}, guestNotes: true, opening: 'w1' } })`);
    await openNotes();
    expect(await page.textContent('.notes-row:has-text("Brighter photo") .notes-jump')).toContain(`New kiln in ${name}`);
    expect(await page.textContent('.notes-row:has-text("Fewer posts per page") .notes-jump')).toContain(`${name} index`);
    // One whose entry has gone says so.
    await page.evaluate(
      `window.__store.setState({ notes: { notes: ${JSON.stringify([...both, guestNote('n9', 'Old post', { collectionId: 'posts', entryId: 'en_gone' })])}, guestNotes: true, opening: 'w1' } })`
    );
    expect(await page.textContent('.notes-row:has-text("Old post") .notes-jump')).toContain(`An entry since deleted from ${name}`);
    expect(await noteMenu('Old post')).not.toContain('Fix with AI');
    // Fix with AI asks about the post; no request is about an index.
    expect(await noteMenu('Brighter photo')).toContain('Fix with AI');
    expect(await noteMenu('Fewer posts per page')).not.toContain('Fix with AI');
    await page.click('.notes-jump >> text=Brighter photo');
    const read =
      '(() => { const s = window.__store.getState(); return { mode: s.mode, leftTab: s.leftTab, post: s.post, postView: s.postView, toasts: s.toasts.map((t) => t.text) }; })()';
    await page.waitForFunction(`${read}.postView === 'preview'`);
    expect(await page.evaluate(read)).toMatchObject({
      mode: 'preview',
      // Preview puts the sidebar away for the canvas (#4051).
      leftTab: null,
      post: { collectionId: 'posts', entryId: 'en_kiln' },
      postView: 'preview'
    });
    // At the width it was written at (#2188).
    expect(await page.evaluate('window.__store.getState().viewport')).toBe(834);
    // The test has no canvas: the post's address is asked of a preview still starting.
    await page.waitForFunction(`${read}.toasts.some((t) => t.includes('post opens in it once it is ready'))`);

    await page.evaluate(`window.__store.setState({ mode: 'edit', post: null, postView: 'write', leftTab: 'pages', toasts: [] })`);
    await page.click('.notes-btn');
    await page.click('.notes-jump >> text=Fewer posts per page');
    // The test has no canvas, so the index is asked of a preview still starting.
    await page.waitForFunction(`${read}.toasts.some((t) => t.includes('index opens in it once it is ready'))`);
    expect(await page.evaluate(read)).toMatchObject({ mode: 'preview', post: null });
    expect(await page.evaluate('window.__store.getState().viewport')).toBe(390);
  });

  it('pins the host’s note to the post its writer or preview shows, and to nothing off any page or post (#4035)', async () => {
    await open();
    const name = state.collections.posts.settings.name;
    const kiln = { collectionId: 'posts', entryId: 'en_kiln' };
    const glazeRoute = entryRoute(state.collections.posts, state.collections.posts.entries.en_glaze)!;
    const where = () => page.textContent('.notes-where');
    const set = (patch: Record<string, unknown>) => page.evaluate(`window.__store.setState(${JSON.stringify(patch)})`);
    const pinsTo = (text: string, why?: string) => expect.poll(where, why ? { message: why } : undefined).toBe(text);
    // The post open in the writer.
    await set({ workspace: 'posts', leftTab: 'posts', postView: 'write', post: kiln });
    await openNotes();
    await pinsTo(`Pins to New kiln in ${name}`);
    expect(await page.getAttribute('.notes-form textarea', 'disabled')).toBeNull();
    await page.fill('.notes-form textarea', 'Tighten the intro');
    await page.keyboard.press('Enter');
    const row = page.locator('.notes-list[aria-label="Open notes"] .notes-row:has-text("Tighten the intro")');
    await row.waitFor();
    expect(await page.evaluate<unknown[]>('window.__calls')).toEqual([
      ['notes.add', 'w1', { text: 'Tighten the intro', ...kiln, target: null, viewportWidth: 1280 }]
    ]);
    expect(await row.locator('.notes-jump').textContent()).toContain(`New kiln in ${name}`);
    // It asks the AI about the post, and makes a task linked to it.
    await page.evaluate(`window.__store.setState({ conversation: { id: 'c1', title: '', messages: [] } })`);
    expect(await noteMenu('Tighten the intro')).toEqual(['Fix with AI', 'Make a task', 'Make a task for AI', 'Edit note', 'Delete note']);
    // A component's design kept under the writer is covered by it: the post is what shows.
    await set({ definitionMode: { definitionId: 'd1', returnPageId: home, studio: { variants: {}, sample: 'defaults' } } });
    await pinsTo(`Pins to New kiln in ${name}`, 'the writer over Component Studio');
    await set({ definitionMode: null });
    // The post's preview pins to it; one that went on to another post pins to that one, to a page to that page, and to an
    // address that is neither (an index, the not-found page) nowhere.
    await set({ mode: 'preview', postView: 'preview', postPreviewAt: null });
    await pinsTo(`Pins to New kiln in ${name}`, 'the post’s preview');
    await set({ postPreviewAt: glazeRoute });
    await pinsTo(`Pins to Glaze night in ${name}`, 'another post the preview went on to');
    await set({ postPreviewAt: state.pages[other].route });
    await pinsTo(`Pins to ${state.pages[other].title}`, 'a page the preview went on to');
    await set({ postPreviewAt: '/no-such-page' });
    await pinsTo('No page or entry shown', 'an address that is no page or entry');
    // The writer with no post chosen (the Content list), Site settings and the SEO view over the canvas: nowhere to pin.
    await set({ mode: 'edit', postView: 'write', post: null, postPreviewAt: null });
    await pinsTo('No page or entry shown', 'the Content list');
    expect(await page.getAttribute('.notes-form textarea', 'placeholder')).toBe('Open a page or entry to leave a note on it');
    expect(await page.getAttribute('.notes-form textarea', 'disabled')).not.toBeNull();
    for (const workspace of ['site', 'seo']) {
      await set({ workspace, leftTab: workspace, post: kiln });
      await pinsTo('No page or entry shown', workspace);
    }
    // Back on the page, the page again; but not Component Studio, nor the site's preview at an address no page has.
    await set({ workspace: null, leftTab: 'pages', post: null });
    await pinsTo(`Pins to ${state.pages[home].title}`, 'the page');
    await set({ definitionMode: { definitionId: 'd1', returnPageId: home, studio: { variants: {}, sample: 'defaults' } } });
    await pinsTo('No page or entry shown', 'Component Studio');
    await set({ definitionMode: null, mode: 'preview', sitePreviewAt: '/blog/' });
    await pinsTo('No page or entry shown', 'the site’s preview at an index');
    await set({ mode: 'edit', sitePreviewAt: null });
    await pinsTo(`Pins to ${state.pages[home].title}`, 'the page again');
    // The note opens its post in the preview, where it was left.
    await page.click('.notes-jump >> text=Tighten the intro');
    await page.waitForFunction(`window.__store.getState().postView === 'preview'`);
    expect(await page.evaluate('(() => { const s = window.__store.getState(); return { mode: s.mode, post: s.post }; })()')).toEqual({
      mode: 'preview',
      post: kiln
    });
  });

  it('says where an empty list pins, and pins to no post that has gone or that a guest shows (#4035)', async () => {
    await open();
    const name = state.collections.posts.settings.name;
    const kiln = { collectionId: 'posts', entryId: 'en_kiln' };
    const where = () => page.textContent('.notes-where');
    await page.evaluate(
      `window.__store.setState({ notes: { notes: [], guestNotes: true, opening: 'w1' }, workspace: 'posts', leftTab: 'posts', postView: 'write', post: ${JSON.stringify(kiln)} })`
    );
    await openNotes();
    await expect.poll(() => page.textContent('.notes-empty-title')).toBe('Pin a note to this entry');
    expect(await page.textContent('.notes-empty p:not(.notes-empty-title)')).toBe(
      `Type above and press Enter to pin one to New kiln in ${name}.`
    );
    // Taken out of the project while its writer is open: nowhere.
    await page.evaluate(
      `window.__store.setState((s) => { const st = structuredClone(s.snapshot.state); delete st.collections.posts.entries.en_kiln; return { snapshot: { ...s.snapshot, state: st } }; })`
    );
    await expect.poll(where).toBe('No page or entry shown');
    expect(await page.textContent('.notes-empty-title')).toBe('Pin a note to this page');
    // A guest in the remote shell writing the host's post pins to the host's pages alone (its preview pins by address, #4323).
    await page.evaluate(
      `window.__store.setState((s) => ({ remote: { phase: 'admitted', joinId: 'j1', role: 'collaborator' }, snapshot: { ...s.snapshot, state: ${JSON.stringify(state).replace(/</g, '\\u003c')}, workspaceKey: 'remote:j1' }, notes: { notes: [], guestNotes: true, opening: 'remote:j1' } }))`
    );
    await expect.poll(where).toBe('No page shown');
    expect(await page.getAttribute('.notes-form textarea', 'placeholder')).toBe('Open a page to leave a note on it');
    expect(await page.getAttribute('.notes-form textarea', 'disabled')).not.toBeNull();
    expect(await page.evaluate<unknown[]>('window.__calls')).toEqual([]);
  });

  it('opens the page alone, and says so, for an element its page no longer shows', async () => {
    await open();
    await openNotes();
    await page.click('.notes-fold summary');
    expect(await page.textContent('.notes-fold .notes-row >> nth=0 >> .notes-jump')).toContain('(element since removed)');
    await page.click('.notes-fold .notes-jump >> text=Fix the menu');
    const at = await page.evaluate<{ pageId: string; selection: unknown; toasts: string[] }>(
      '(() => { const s = window.__store.getState(); return { pageId: s.pageId, selection: s.selection, toasts: s.toasts.map((t) => t.text) }; })()'
    );
    expect(at).toMatchObject({ pageId: other, selection: null });
    expect(at.toasts).toContain('What that note was pinned to is no longer on the page.');
  });

  it('offers Fix with AI on an open note, which puts a request about it in the AI message box without sending it (#2000)', async () => {
    await open();
    await page.evaluate(`window.__store.setState({ conversation: { id: 'c1', title: '', messages: [] } })`);
    await openNotes();
    // Only the open note offers it, first in its More menu, with making it a task; a resolved note can only be deleted.
    expect(await noteMenu('Swap this hero photo')).toEqual(['Fix with AI', 'Make a task', 'Make a task for AI', 'Delete note']);
    await page.click('.notes-fold summary');
    expect(await noteMenu('Fixed the price')).toEqual(['Delete note']);
    await page.click('.notes-list[aria-label="Open notes"] .note-more');
    await page.getByRole('menuitem', { name: 'Fix with AI' }).click();
    expect(await page.locator('.notes-popover').count()).toBe(0);
    const after = await page.evaluate<{ drafts: string; ai: boolean; pageId: string; selection: unknown }>(
      '(() => { const s = window.__store.getState(); return { drafts: JSON.stringify(s.chatDrafts), ai: s.aiOpen, pageId: s.pageId, selection: s.selection }; })()'
    );
    expect(after).toMatchObject({ ai: true, pageId: other, selection: target });
    expect(after.drafts).toContain('Address pinned feedback note ID n1.');
    expect(after.drafts).toContain('Feedback note from Ann (viewer), pinned on [the ');
    expect(after.drafts).toContain(': “Swap this hero photo”');
    expect(await page.evaluate<unknown[]>('window.__calls')).toEqual([]);
  });

  it('keeps a guest’s unsent note while the host pauses notes, and sends it once they are back (#1508)', async () => {
    await open();
    await page.evaluate(
      `window.__store.setState({ remote: { phase: 'admitted', joinId: 'j1', role: 'viewer' }, snapshot: { ...window.__store.getState().snapshot, workspaceKey: 'remote:j1' }, notes: { ...window.__notes, guestNotes: true, opening: 'remote:j1' } })`
    );
    await page.click('.notes-btn');
    await page.fill('.notes-form textarea', 'Swap the banner');
    const pause = (on: boolean) =>
      page.evaluate(`window.__store.setState({ notes: { ...window.__store.getState().notes, guestNotes: ${on} } })`);
    await pause(false);
    await page.getByText('The host has turned off notes from guests.').waitFor();
    expect(await page.inputValue('.notes-form textarea')).toBe('Swap the banner');
    expect(await page.getAttribute('.notes-form button[type="submit"]', 'aria-disabled')).toBe('true');
    expect(await page.getAttribute('.notes-form textarea', 'readonly')).not.toBeNull();
    await page.locator('.notes-form textarea').press('Enter');
    expect(await page.evaluate<unknown[]>('window.__calls')).toEqual([]);
    await pause(true);
    expect(await page.inputValue('.notes-form textarea')).toBe('Swap the banner');
    expect(await page.getAttribute('.notes-form button[type="submit"]', 'aria-disabled')).toBeNull();
    await page.click('.notes-form button[type="submit"]');
    await page.waitForFunction('window.__calls.length === 1');
    expect(((await page.evaluate<unknown[][]>('window.__calls'))[0][2] as { text: string }).text).toBe('Swap the banner');
  });

  it('combines open notes and open tasks in the host count, stays available before notes load, and opens via AI change view (#2890)', async () => {
    await open();
    const withTasks = applyOperations(state, [
      { type: 'task.add', taskId: 'task_open1111', title: 'Write legal copy' },
      { type: 'task.add', taskId: 'task_open2222', title: 'Check footer links' },
      { type: 'task.add', taskId: 'task_done3333', title: 'Set logo' },
      { type: 'task.setDone', taskId: 'task_done3333', done: true }
    ]).state;
    // 1 open note (2 resolved ignored) + 2 open tasks (1 completed ignored) = 3 open.
    await page.evaluate(
      `window.__store.setState((s) => ({ snapshot: { ...s.snapshot, state: ${JSON.stringify(withTasks).replace(/</g, '\\u003c')} } }))`
    );
    expect(await page.getAttribute('.notes-btn', 'aria-label')).toBe('Notes & tasks, 2 tasks to do, 1 note open');
    // Its key comes from Settings' Keyboard shortcuts (#4154); the bridge names no platform, so it is Control's.
    expect(await page.getAttribute('.notes-btn', 'aria-keyshortcuts')).toBe('Control+Shift+T');
    expect(await page.textContent('.notes-btn .notes-count-total')).toBe('3');
    // Host button stays available even when notes have not loaded yet and no tasks exist.
    await page.evaluate(
      `window.__store.setState((s) => ({ notes: null, snapshot: { ...s.snapshot, state: ${JSON.stringify(state).replace(/</g, '\\u003c')} } }))`
    );
    expect(await page.locator('.notes-btn').count()).toBe(1);
    expect(await page.getAttribute('.notes-btn', 'aria-label')).toBe('Notes & tasks, nothing open');
    // Quiet with nothing open: the glyph alone, no zero count.
    expect(await page.locator('.notes-btn .notes-count-total').count()).toBe(0);
    // Opening for a new task focuses the composer even while notes are still loading, without switching the right tab.
    await page.evaluate('window.__showProjectTasks(true)');
    await page.locator('.notes-popover').waitFor();
    await expect.poll(() => page.evaluate('document.activeElement?.getAttribute("aria-label")')).toBe('New task');
    expect(await page.evaluate('window.__store.getState().rightTab')).toBe('inspect');
    // Late notes from a mismatched opening are ignored by both the badge and the list's view.
    await page.evaluate(`window.__store.setState({ notes: { ...window.__notes, opening: 'w-stale' } })`);
    expect(await page.locator('.notes-btn .notes-count-total').count()).toBe(0);
    expect(await page.getByRole('tab', { name: 'Notes', exact: true }).count()).toBe(1);
    // Late notes for the active opening update the count and notes list without stealing focus from the task composer.
    await page.evaluate(`window.__store.setState({ notes: { ...window.__notes, opening: 'w1' } })`);
    expect(await page.textContent('.notes-btn .notes-count-total')).toBe('1');
    expect(await page.getByRole('tab', { name: 'Notes, 1 open', exact: true }).count()).toBe(1);
    expect(await page.evaluate('document.activeElement?.getAttribute("aria-label")')).toBe('New task');
    // Escape closes the popover and restores openMenus.count to 0.
    await page.keyboard.press('Escape');
    await expect.poll(() => page.locator('.notes-popover').count()).toBe(0);
    expect(await page.evaluate('window.__openMenus.count')).toBe(0);
    // AI result card destination opens the popover at its Tasks tab for the matching opening, ignoring another opening.
    await page.evaluate(`window.__openChangeView({ kind: 'tasks' }, 'w-other')`);
    expect(await page.locator('.notes-popover').count()).toBe(0);
    await page.evaluate(`window.__openChangeView({ kind: 'tasks' }, 'w1')`);
    await page.locator('.notes-popover').waitFor();
    await expect
      .poll(() =>
        page.evaluate(
          '[document.activeElement?.getAttribute("role"), document.activeElement?.getAttribute("aria-selected"), document.activeElement?.getAttribute("aria-label")]'
        )
      )
      .toEqual(['tab', 'true', 'Tasks']);
    expect(await page.evaluate('window.__store.getState().rightTab')).toBe('inspect');
    // Outside click dismisses and resets openMenus.count.
    await page.mouse.click(800, 400);
    await expect.poll(() => page.locator('.notes-popover').count()).toBe(0);
    expect(await page.evaluate('window.__openMenus.count')).toBe(0);
  });

  it('makes a note a task once, leaving it open and counted once, and resolves it when its task is ticked off (#4040)', async () => {
    for (const [action, queued] of [
      ['Make a task', false],
      ['Make a task for AI', true]
    ] as const) {
      await open();
      // The AI is offered (a conversation is open), so the note can be made a task for it.
      await page.evaluate(`window.__store.setState({ conversation: { id: 'c1', title: '', messages: [] } })`);
      const badge = () => page.textContent('.notes-btn .notes-count-total');
      const label = () => page.getAttribute('.notes-btn', 'aria-label');
      expect(await badge(), action).toBe('1');
      await openNotes();
      expect(await noteMenu('Swap this hero photo'), action).toEqual(['Fix with AI', 'Make a task', 'Make a task for AI', 'Delete note']);
      await page.locator('.notes-row:has-text("Swap this hero photo") .note-more').click();
      await page.getByRole('menu', { name: 'Note actions' }).getByRole('menuitem', { name: action, exact: true }).click();
      await expect
        .poll(() => page.evaluate('window.__store.getState().snapshot.state.tasks?.items.length ?? 0'), { message: action })
        .toBe(1);
      const [task] = await page.evaluate<Array<Record<string, unknown>>>('window.__store.getState().snapshot.state.tasks.items');
      expect(task, action).toMatchObject({
        title: 'Swap this hero photo',
        done: false,
        sourceNoteId: 'n1',
        sourceNoteText: 'Swap this hero photo'
      });
      expect(task.queued, action).toBe(queued ? true : undefined);
      // The note stays open, so no guest is told it was dealt with yet; nothing resolved it.
      expect(await page.locator('.notes-list[aria-label="Open notes"] .notes-row:has-text("Swap this hero photo")').count(), action).toBe(
        1
      );
      expect(
        (await page.evaluate<unknown[][]>('window.__calls')).filter((c) => c[0] === 'notes.resolve'),
        action
      ).toEqual([]);
      // The note and its task are one piece of work: the toolbar counts them once, as the task; each tab counts its own.
      expect(await badge(), action).toBe('1');
      expect(await label(), action).toBe('Notes & tasks, 1 task to do');
      expect(await page.getByRole('tab', { name: 'Tasks, 1 to do', exact: true }).count(), action).toBe(1);
      expect(await page.getByRole('tab', { name: 'Notes, 1 open', exact: true }).count(), action).toBe(1);
      // It can't be made a task again.
      expect(await noteMenu('Swap this hero photo'), action).toEqual(['Fix with AI', 'Delete note']);
      // Ticking the task off resolves the note: it moves to Resolved, and nothing is left open.
      await page.getByRole('tab', { name: /^Tasks/ }).click();
      const check = page.locator(`[data-task="${String(task.id)}"] .task-check`);
      await check.focus();
      await page.keyboard.press('Space');
      await expect
        .poll(() => page.evaluate<unknown[][]>('window.__calls').then((c) => c.filter((x) => x[0] === 'project.apply').at(-1)?.[1]), {
          message: action
        })
        .toEqual([{ type: 'task.setDone', taskId: task.id, done: true }]);
      await expect.poll(() => page.locator('.notes-btn .notes-count-total').count(), { message: action }).toBe(0);
      expect(await label(), action).toBe('Notes & tasks, nothing open');
      await page.getByRole('tab', { name: /^Notes/ }).click();
      expect(await page.locator('.notes-list[aria-label="Open notes"] .notes-row').count(), action).toBe(0);
      expect(await page.locator('.notes-row.resolved:has-text("Swap this hero photo")').count(), action).toBe(1);
      // Opened again with its task done, the note is open work of its own again, still not to be made a task twice.
      if ((await page.getAttribute('.notes-fold', 'open')) === null) await page.click('.notes-fold > summary');
      await page.getByRole('button', { name: 'Resolved: Swap this hero photo. Open it again' }).click();
      await expect.poll(() => badge(), { message: action }).toBe('1');
      expect(await label(), action).toBe('Notes & tasks, 1 note open');
      expect(await noteMenu('Swap this hero photo'), action).toEqual(['Fix with AI', 'Delete note']);
      await page.context().close();
      expect(errors, action).toEqual([]);
    }
    // afterEach closes the last page's context again, and finds it closed.
    await open();
  });

  it('shows a task the note it was made from rewritten since, counts the note on its own, and leaves it open when the task is ticked off (#5749)', async () => {
    await open();
    await openNotes();
    await page.locator('.notes-row:has-text("Swap this hero photo") .note-more').click();
    await page.getByRole('menu', { name: 'Note actions' }).getByRole('menuitem', { name: 'Make a task', exact: true }).click();
    await expect.poll(() => page.evaluate('window.__store.getState().snapshot.state.tasks?.items.length ?? 0')).toBe(1);
    const taskId = await page.evaluate<string>('window.__store.getState().snapshot.state.tasks.items[0].id');
    const row = page.locator(`[data-task="${taskId}"]`);
    await page.getByRole('tab', { name: /^Tasks/ }).click();
    // Unchanged, the task says nothing of its note, and the two are one piece of work.
    expect(await row.locator('.task-source-changed').count()).toBe(0);
    expect(await page.getAttribute('.notes-btn', 'aria-label')).toBe('Notes & tasks, 1 task to do');
    // The note is rewritten to ask for something else, as the notes the editor is sent then say.
    await page.evaluate(`(() => {
      window.__notes = { ...window.__notes, notes: window.__notes.notes.map((n) => (n.id === 'n1' ? { ...n, text: 'Remove the hero photo entirely' } : n)) };
      window.__store.setState({ notes: { ...window.__notes, opening: 'w1' } });
    })()`);
    await expect.poll(() => row.locator('.task-source-changed').textContent()).toContain('Remove the hero photo entirely');
    // Its checkbox is described by it, so the note's new words are heard as the task is ticked off.
    const describedBy = await row.locator('.task-check').getAttribute('aria-describedby');
    expect(await page.locator(`[id="${describedBy}"]`).textContent()).toContain('Remove the hero photo entirely');
    // The task keeps its own words; the rewritten note is open work of its own.
    expect(await row.locator('.task-title').inputValue()).toBe('Swap this hero photo');
    expect(await page.getAttribute('.notes-btn', 'aria-label')).toBe('Notes & tasks, 1 task to do, 1 note open');
    // Ticking the task off leaves the rewritten note open.
    await row.locator('.task-check').focus();
    await page.keyboard.press('Space');
    await expect
      .poll(() => page.evaluate<unknown[][]>('window.__calls').then((c) => c.filter((x) => x[0] === 'project.apply').at(-1)?.[1]))
      .toEqual([{ type: 'task.setDone', taskId, done: true }]);
    await expect.poll(() => page.getAttribute('.notes-btn', 'aria-label')).toBe('Notes & tasks, 1 note open');
    expect(await page.evaluate("window.__notes.notes.find((n) => n.id === 'n1').resolved")).toBe(false);
    // The done task still says its note asks for something else.
    expect(await row.locator('.task-source-changed').count()).toBe(1);
    await page.getByRole('tab', { name: /^Notes/ }).click();
    expect(await page.locator('.notes-list[aria-label="Open notes"] .notes-row:has-text("Remove the hero photo entirely")').count()).toBe(
      1
    );
    expect(errors).toEqual([]);
  });

  it('copies the notes as a checklist with their places, and clears the resolved ones after a confirmation (#4033)', async () => {
    await open();
    // The page is not a secure context, so the clipboard is a stand-in that keeps what was written.
    await page.evaluate(
      "window.__copied = null; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copied = t; } } })"
    );
    await openNotes();
    const menu = page.getByRole('menu', { name: 'Notes list options' });
    const openMenu = async () => {
      await page.getByRole('button', { name: 'Notes list options' }).click();
      await menu.waitFor();
    };
    await openMenu();
    await menu.getByRole('menuitem', { name: 'Copy notes as text' }).click();
    const text = await page.evaluate('window.__copied');
    const lines = String(text).split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^- \[ \] Swap this hero photo \(.+\)$/);
    expect(lines[1]).toMatch(/^- \[x\] Fix the menu \(.+\)$/);
    expect(lines[2]).toMatch(/^- \[x\] Fixed the price \(.+\)$/);
    // Declined: nothing is deleted.
    await openMenu();
    await menu.getByRole('menuitem', { name: 'Clear resolved' }).click();
    await expect.poll(() => page.evaluate('window.__confirms().length')).toBe(1);
    await page.evaluate('window.__confirms()[0].resolve(false)');
    await page.waitForTimeout(50);
    expect(await page.evaluate('window.__calls.filter((c) => c[0] === "notes.delete").length')).toBe(0);
    // Confirmed: both resolved notes go, the open one stays.
    await openMenu();
    await menu.getByRole('menuitem', { name: 'Clear resolved' }).click();
    await expect.poll(() => page.evaluate('window.__confirms().length')).toBe(1);
    await page.evaluate('window.__confirms()[0].resolve(true)');
    // Each asks to delete only while the note is still resolved, as the host keeps it.
    await expect
      .poll(() => page.evaluate('window.__calls.filter((c) => c[0] === "notes.delete").map((c) => [c[2], c[3]])'))
      .toEqual([
        ['n5', true],
        ['n2', true]
      ]);
    await expect.poll(() => page.locator('.notes-row').count()).toBe(1);
    // With none resolved left, the item is disabled.
    await openMenu();
    expect(await menu.getByRole('menuitem', { name: 'Clear resolved' }).getAttribute('aria-disabled')).toBe('true');
    await page.keyboard.press('Escape');
  });

  it('lets a guest who cannot manage notes copy them but never clear them (#4033)', async () => {
    await open();
    await page.evaluate(`window.__store.setState({
      notesOpen: false,
      remote: { phase: 'admitted', joinId: 'j1', role: 'copy-editor' },
      snapshot: { ...window.__store.getState().snapshot, workspaceKey: 'remote:j1' },
      notes: { ...window.__notes, guestNotes: true, opening: 'remote:j1' }
    })`);
    await page.click('.notes-btn');
    await page.locator('.notes-popover').waitFor();
    await page.getByRole('button', { name: 'Notes list options' }).click();
    const menu = page.getByRole('menu', { name: 'Notes list options' });
    await menu.waitFor();
    expect(await menu.getByRole('menuitem').allInnerTexts()).toEqual(['Copy notes as text']);
    await page.keyboard.press('Escape');
  });

  it('never offers Clear resolved in a project open read-only, though its notes can still be copied (#4033)', async () => {
    await open();
    const readOnly = "{ reason: 'This project is open in another window.', canUnlock: false }";
    await page.evaluate(`window.__store.setState({ snapshot: { ...window.__store.getState().snapshot, readOnly: ${readOnly} } })`);
    await openNotes();
    const menu = page.getByRole('menu', { name: 'Notes list options' });
    await page.getByRole('button', { name: 'Notes list options' }).click();
    await menu.waitFor();
    expect(await menu.getByRole('menuitem').allInnerTexts()).toEqual(['Copy notes as text']);
    await page.keyboard.press('Escape');
    await expect.poll(() => menu.count()).toBe(0);
    // A collaborator's snapshot is read-only too, yet the host lets it clear them: its role decides.
    await page.evaluate(`window.__store.setState({
      notesOpen: false,
      remote: { phase: 'admitted', joinId: 'j1', role: 'collaborator' },
      snapshot: { ...window.__store.getState().snapshot, workspaceKey: 'remote:j1' },
      notes: { ...window.__notes, guestNotes: true, opening: 'remote:j1' }
    })`);
    await page.click('.notes-btn');
    await page.locator('.notes-popover').waitFor();
    await page.getByRole('button', { name: 'Notes list options' }).click();
    await menu.waitFor();
    expect(await menu.getByRole('menuitem').allInnerTexts()).toEqual(['Copy notes as text', 'Clear resolved']);
    await page.keyboard.press('Escape');
  });

  it('deletes nothing when the project turns read-only while Clear resolved asks (#4033)', async () => {
    await open();
    await openNotes();
    const menu = page.getByRole('menu', { name: 'Notes list options' });
    await page.getByRole('button', { name: 'Notes list options' }).click();
    await menu.getByRole('menuitem', { name: 'Clear resolved' }).click();
    await expect.poll(() => page.evaluate('window.__confirms().length')).toBe(1);
    await page.evaluate(
      "window.__store.setState({ snapshot: { ...window.__store.getState().snapshot, readOnly: { reason: 'Opened elsewhere.', canUnlock: false } } })"
    );
    await page.evaluate('window.__confirms()[0].resolve(true)');
    await page.waitForTimeout(50);
    expect(await page.evaluate('window.__calls.filter((c) => c[0] === "notes.delete").length')).toBe(0);
    expect(await page.locator('.notes-row').count()).toBe(3);
  });

  it('deletes nothing when another project is opened while Clear resolved asks (#4033)', async () => {
    await open();
    await openNotes();
    const menu = page.getByRole('menu', { name: 'Notes list options' });
    await page.getByRole('button', { name: 'Notes list options' }).click();
    await menu.getByRole('menuitem', { name: 'Clear resolved' }).click();
    await expect.poll(() => page.evaluate('window.__confirms().length')).toBe(1);
    await page.evaluate("window.__store.setState({ snapshot: { ...window.__store.getState().snapshot, workspaceKey: 'w2' } })");
    await page.evaluate('window.__confirms()[0].resolve(true)');
    await page.waitForTimeout(50);
    expect(await page.evaluate('window.__calls.filter((c) => c[0] === "notes.delete").length')).toBe(0);
  });

  it('closes its open list options when what they offer changes (#4033)', async () => {
    await open();
    await openNotes();
    const menu = page.getByRole('menu', { name: 'Notes list options' });
    await page.getByRole('button', { name: 'Notes list options' }).click();
    await menu.waitFor();
    // Every note reopened elsewhere: Clear resolved would be stale, so the menu goes.
    await page.evaluate(
      "window.__notes = { ...window.__notes, notes: window.__notes.notes.map((n) => ({ ...n, resolved: false })) }; window.__store.setState({ notes: { ...window.__notes, opening: 'w1' } })"
    );
    await expect.poll(() => menu.count()).toBe(0);
  });

  it('clears only the notes the question was about, never one reopened since (#4033)', async () => {
    await open();
    await openNotes();
    const menu = page.getByRole('menu', { name: 'Notes list options' });
    await page.getByRole('button', { name: 'Notes list options' }).click();
    await menu.getByRole('menuitem', { name: 'Clear resolved' }).click();
    await expect.poll(() => page.evaluate('window.__confirms().length')).toBe(1);
    // n5 is reopened while the question is up.
    await page.evaluate(
      "window.__notes = { ...window.__notes, notes: window.__notes.notes.map((n) => (n.id === 'n5' ? { ...n, resolved: false } : n)) }; window.__store.setState({ notes: { ...window.__notes, opening: 'w1' } })"
    );
    await page.evaluate('window.__confirms()[0].resolve(true)');
    await expect.poll(() => page.evaluate('window.__calls.filter((c) => c[0] === "notes.delete").map((c) => c[2])')).toEqual(['n2']);
    await expect.poll(() => page.locator('.notes-row').count()).toBe(2);
  });

  it('shows only Notes for live-session guests and never exposes tasks even if present in state (#2890)', async () => {
    await open();
    const polluted = applyOperations(state, [{ type: 'task.add', taskId: 'task_priv1111', title: 'Private host task' }]).state;
    for (const role of ['viewer', 'collaborator'] as const) {
      await page.evaluate(`window.__store.setState({
        notesOpen: false,
        notesFocusRequest: null,
        remote: { phase: 'admitted', joinId: 'j1', role: ${JSON.stringify(role)} },
        snapshot: { ...window.__store.getState().snapshot, state: ${JSON.stringify(polluted).replace(/</g, '\\u003c')}, workspaceKey: 'remote:j1' },
        notes: { ...window.__notes, guestNotes: true, opening: 'remote:j1' }
      })`);
      expect(await page.getAttribute('.notes-btn', 'aria-label')).toBe('Notes, 1 note open');
      // A guest adds no tasks, so the button names no key for it.
      expect(await page.getAttribute('.notes-btn', 'aria-keyshortcuts')).toBeNull();
      expect(await page.textContent('.notes-btn .notes-count-total')).toBe('1');
      // showProjectTasks is a no-op for guests.
      await page.evaluate('window.__showProjectTasks(true)');
      expect(await page.locator('.notes-popover').count()).toBe(0);
      await page.click('.notes-btn');
      await page.locator('.notes-popover').waitFor();
      expect(await page.locator('.notes-popover h2').textContent()).toBe('Notes');
      expect(await page.locator('.notes-list[aria-label="Open notes"] .notes-body').textContent()).toBe('Swap this hero photo');
      // No views to choose between, and no tasks.
      expect(await page.getByRole('tab').count()).toBe(0);
      expect(await page.locator('[data-tasks]').count()).toBe(0);
      expect(await page.locator('[data-task-composer]').count()).toBe(0);
      expect(await page.locator('.notes-popover').innerText()).not.toContain('Private host task');
      await page.keyboard.press('Escape');
      await expect.poll(() => page.locator('.notes-popover').count()).toBe(0);
    }
  });

  it('hangs its window under the toolbar button, lined up with its right edge, inside the window (#2890)', async () => {
    await open();
    await page.click('.notes-btn');
    await page.locator('.notes-popover').waitFor();
    const r = await page.evaluate<{
      pop: { left: number; top: number; right: number; bottom: number; width: number };
      btn: { bottom: number; right: number };
      height: number;
    }>(`(() => {
      const p = document.querySelector('.notes-popover').getBoundingClientRect();
      const b = document.querySelector('.notes-btn').getBoundingClientRect();
      return { pop: { left: p.left, top: p.top, right: p.right, bottom: p.bottom, width: p.width }, btn: { bottom: b.bottom, right: b.right }, height: innerHeight };
    })()`);
    // A steady 420px window, 6px under its button, as Share's hangs from Share, and never over the toolbar.
    expect(r.pop.width).toBe(420);
    expect(Math.round(r.pop.top - r.btn.bottom)).toBe(6);
    expect(Math.abs(r.pop.right - r.btn.right)).toBeLessThanOrEqual(1);
    expect(r.pop.left).toBeGreaterThanOrEqual(8);
    expect(r.pop.bottom).toBeLessThanOrEqual(r.height);
  });
});

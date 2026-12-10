/**
 * Pinned notes where the editor works (#4041), on the real Canvas, Pages and Notes & tasks in a real browser: an
 * element's More actions offers Pin a note…, which opens Notes at its composer pinning to that element; and a page's
 * row says how many open notes it has, following them as they are pinned and resolved.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Frame, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import type { ElementRef } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://pin-note.test';
const PREVIEW = 'http://preview.pin-note.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Canvas } from ${src('renderer/src/panels/Canvas')};`,
  `import { PagesPanel } from ${src('renderer/src/panels/PagesPanel')};`,
  `import { NotesControl } from ${src('renderer/src/panels/NotesPopover')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { addNote, notePinPage } from ${src('renderer/src/lib/notes')};`,
  `import { readUnsent } from ${src('renderer/src/lib/pending')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'window.mount = (state, packs) => {',
  '  registerPacks(packs);',
  '  flushSync(() => useStore.setState({',
  `    screen: 'editor', mode: 'edit', leftTab: 'pages', zoom: 1, viewport: 900, runtime: { state: 'ready', url: ${JSON.stringify(PREVIEW)} }, pageId: state.site.homePageId,`,
  "    snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], conflicts: [], diagnostics: [], recentExports: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null },",
  "    notes: { notes: [], guestNotes: true, opening: 'w' }",
  '  }));',
  "  const root = createRoot(document.getElementById('root'));",
  "  flushSync(() => root.render(h('div', { className: 'editor', style: { display: 'flex', height: '100%', width: '100%' } },",
  "    h('header', { className: 'toolbar' }, h(NotesControl)),",
  "    h('aside', { style: { width: 280 } }, h(PagesPanel)),",
  "    h('div', { className: 'canvas-holder', style: { flex: 1, display: 'flex' } }, h(Canvas)))));",
  '};',
  'window.so = {',
  '  select: (ref) => flushSync(() => useStore.setState({ selection: ref })),',
  '  selection: () => useStore.getState().selection,',
  '  add: (text, wholePage) => addNote(text, wholePage),',
  '  unsent: () => readUnsent().map((u) => u.label),',
  '  layers: (layerSet) => flushSync(() => useStore.setState({ layerSet })),',
  '  layerSet: () => useStore.getState().layerSet,',
  '  notesOpen: () => useStore.getState().notesOpen,',
  '  page: (pageId) => flushSync(() => useStore.setState({ pageId })),',
  '  opening: (workspaceKey) => flushSync(() => useStore.setState((s) => ({ snapshot: { ...s.snapshot, workspaceKey }, notes: { notes: [], guestNotes: true, opening: workspaceKey }, notesOpen: false }))),',
  '  notes: (notes, opening) => flushSync(() => useStore.setState({ notes: { notes, guestNotes: true, opening } })),',
  '  state: (state) => flushSync(() => useStore.setState((s) => ({ snapshot: { ...s.snapshot, state, revision: s.snapshot.revision + 1 } }))),',
  // Whether Pin a note would be offered with the store changed by `patch`.
  '  pinPage: (ref, patch) => { const s = useStore.getState(); return notePinPage({ ...s, ...patch, snapshot: { ...s.snapshot, ...patch.snapshot } }, ref); },',
  '  readOnly: () => flushSync(() => useStore.setState((s) => ({ snapshot: { ...s.snapshot, readOnly: { reason: "locked" } } })))',
  '};'
].join('\n');

/** The preload bridge: the notes are kept here, as the host keeps them; every other call answers a promise of nothing. */
const BRIDGE = `
  window.added = [];
  let notes = [];
  const answer = (path, args) => {
    if (path === 'notes.add') {
      const { text, pageId, target } = args[1];
      window.added.push(args[1]);
      notes = [{ id: 'n' + window.added.length, text, authorName: 'Host', authorRole: 'host', createdAt: Date.now(), pageId, target, resolved: false }, ...notes];
      if (window.refuse) return { ok: false, message: 'No room for it' };
      // Held back until the test lets it answer.
      if (window.hold) return new Promise((done) => (window.release = () => done({ ok: true, notes: { notes, guestNotes: true } })));
    } else if (path === 'notes.resolve') notes = notes.map((n) => (n.id === args[1] ? { ...n, resolved: args[2] } : n));
    else return undefined;
    return { ok: true, notes: { notes, guestNotes: true } };
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'on' || path.endsWith('.on') ? () => {} : Promise.resolve(answer(path, args)))
  });
  window.builder = any('');
`;

const PAGE = `<!doctype html><meta charset="utf-8"><title>Home</title><body><script>
  window.got = [];
  addEventListener('message', (e) => window.got.push(e.data));
  window.send = (type, payload) => parent.postMessage({ protocolVersion: 1, sessionId: window.name, navigationId: 'nav-1', revision: 1, type, payload }, '*');
</script></body>`;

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
        name: 'pin-note',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The editor did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('pinning a note from the canvas, and a page’s open notes (#4041)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let frame: Frame;
  let errors: string[];
  const state = createStarterState('business', 'Pins', false);
  const home = state.pages[state.site.homePageId];
  const section: ElementRef = { owner: { kind: 'page', id: home.id }, instancePath: [], nodeId: home.rootIds[1] };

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
    await page.route(`${PREVIEW}/**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE }));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root" style="height: 900px; display: flex"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate(([s, packs]) => (globalThis as unknown as { mount(s: unknown, p: unknown): void }).mount(s, packs), [
      state,
      listThemes()
    ] as unknown[]);
    await expect.poll(() => page.frames().some((f) => f.url().startsWith(PREVIEW + '/'))).toBe(true);
    frame = page.frames().find((f) => f.url().startsWith(PREVIEW + '/'))!;
    await frame.waitForFunction("typeof window.send === 'function'");
    await send('ready', { path: home.route, title: 'Home' });
    await page.locator('main.canvas[data-frame="ready"]').waitFor();
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const send = (type: string, payload: Record<string, unknown>) =>
    frame.evaluate(([t, p]) => (globalThis as unknown as { send(t: string, p: unknown): void }).send(t as string, p), [
      type,
      payload
    ] as const);
  const tracks = async () =>
    (await frame.evaluate<{ type: string; payload: Record<string, unknown> }[]>('window.got')).filter((m) => m.type === 'track');
  /** Select `ref` and draw its toolbar where the page says it is. */
  const selectDrawn = async (ref: ElementRef) => {
    const seen = (await tracks()).length;
    await page.evaluate((r) => (globalThis as unknown as { so: { select(r: unknown): void } }).so.select(r), ref);
    await expect.poll(async () => (await tracks()).length).toBeGreaterThan(seen);
    await send('rects', {
      hovered: [],
      selected: [{ x: 20, y: 200, width: 400, height: 120 }],
      revealed: [],
      headers: [],
      hoveredDesc: null,
      selectedDesc: (await tracks()).at(-1)!.payload.selected
    });
    await page.locator('.ov-chip[data-selection]:not([data-stale])').waitFor();
  };
  const openMore = async () => {
    await page.locator('.ov-chip button.more').focus();
    await page.keyboard.press('Enter');
    await page.getByRole('menu').waitFor();
    // Once the menu has put focus on its first item, so a later focus() on another is not taken back.
    await expect.poll(() => page.evaluate("document.activeElement?.getAttribute('role')"), { timeout: 5_000 }).toBe('menuitem');
  };
  const so = <T>(call: string, ...args: unknown[]) =>
    page.evaluate(([c, a]) => (globalThis as unknown as { so: Record<string, (...a: unknown[]) => unknown> }).so[c](...a), [
      call,
      args
    ] as const) as Promise<T>;
  const pin = () => page.getByRole('menuitem', { name: 'Pin a note…' });
  const row = () => page.locator(`.page-row[data-page="${home.id}"]`);

  it('opens Notes at its composer for the selected element, and the page’s row follows its open notes', async () => {
    const others = () => page.locator(`.page-row:not([data-page="${home.id}"])`).allInnerTexts();
    const before = await others();
    expect(await row().locator('.page-notes').count()).toBe(0);
    expect(await row().getAttribute('aria-label')).toBe(`${home.title}, home page, in the header menu`);

    await selectDrawn(section);
    await openMore();
    await pin().focus();
    await page.keyboard.press('Enter');
    const composer = page.getByRole('textbox', { name: 'New note' });
    await composer.waitFor();
    await expect.poll(() => page.getByRole('menu').count()).toBe(0);
    expect(await page.getByRole('tab', { name: /^Notes/ }).getAttribute('aria-selected')).toBe('true');
    await expect.poll(() => page.evaluate("document.activeElement?.getAttribute('aria-label')")).toBe('New note');
    // Still there once the menu has finished closing, so what is typed goes into the note.
    await page.waitForTimeout(200);
    expect(await page.evaluate("document.activeElement?.getAttribute('aria-label')")).toBe('New note');

    await page.keyboard.type('Swap this photo');
    await page.keyboard.press('Enter');
    await expect.poll(() => row().locator('.page-notes').allInnerTexts()).toEqual(['1']);
    expect(await page.evaluate<unknown[]>('window.added')).toMatchObject([{ pageId: home.id, target: section }]);
    expect(await row().getAttribute('aria-label')).toBe(`${home.title}, home page, in the header menu, 1 open note`);

    await page.keyboard.type('And the heading');
    await page.keyboard.press('Enter');
    await expect.poll(() => row().locator('.page-notes').allInnerTexts()).toEqual(['2']);
    expect(await row().getAttribute('aria-label')).toBe(`${home.title}, home page, in the header menu, 2 open notes`);
    expect(await others()).toEqual(before);

    await page.getByRole('button', { name: 'Resolve: Swap this photo' }).click();
    await expect.poll(() => row().locator('.page-notes').allInnerTexts()).toEqual(['1']);
    await page.getByRole('button', { name: 'Resolve: And the heading' }).click();
    await expect.poll(() => row().locator('.page-notes').count()).toBe(0);
    expect(await row().getAttribute('aria-label')).toBe(`${home.title}, home page, in the header menu`);
  });

  it('pins to the element its menu names, letting go of what was selected meanwhile', async () => {
    await selectDrawn(section);
    await openMore();
    const other = { ...section, nodeId: home.rootIds[2] };
    await so('select', other);
    await so('layers', { owner: section.owner, ids: [other.nodeId, home.rootIds[3]] });
    await pin().click();
    await page.getByRole('textbox', { name: 'New note' }).waitFor();
    expect(await so('selection')).toEqual(section);
    expect(await so('layerSet')).toBeNull();
  });

  const composer = () => page.getByRole('textbox', { name: 'New note' });
  const wholePage = () => page.getByRole('button', { name: 'Whole page' });
  const pressed = () => wholePage().getAttribute('aria-pressed');
  const where = () => page.textContent('.notes-where');
  const added = () => page.evaluate<{ text: string; pageId: string; target: unknown }[]>('window.added');
  const openNotes = async () => {
    await page.locator('.notes-btn').click();
    await page.getByRole('tab', { name: /^Notes/ }).click();
    await composer().waitFor();
  };
  const closeNotes = async () => {
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect.poll(() => so('notesOpen')).toBe(false);
    // Focus goes back to its button a frame later, which would take it from whatever the test focuses next.
    await expect.poll(() => page.evaluate("document.activeElement?.classList.contains('notes-btn')")).toBe(true);
  };

  it('pins to the page while the element stays selected, then offers the element again (#4034)', async () => {
    await openNotes();
    expect(await where()).toBe(`Pins to ${home.title}`);
    expect(await wholePage().count()).toBe(0);
    expect(await page.textContent('.notes-empty p:not(.notes-empty-title)')).toContain('select it first');

    await so('select', section);
    const onElement = (await where())!;
    expect(onElement).toMatch(new RegExp(`^Pins to .+ on ${home.title}$`));
    expect(await pressed()).toBe('false');
    expect(await page.textContent('.notes-empty p:not(.notes-empty-title)')).not.toContain('select it first');
    await composer().click();
    await wholePage().click();
    expect(await pressed()).toBe('true');
    expect(await where()).toBe(`Pins to ${home.title}`);
    expect(await page.textContent('.notes-empty p:not(.notes-empty-title)')).toBe(
      `Type above and press Enter to pin one to ${home.title}.`
    );
    // And back, by the same control.
    await wholePage().click();
    expect(await where()).toBe(onElement);
    // The caret stayed in the field through both, and through a third with the note part typed.
    await page.keyboard.type('Rethink this ');
    await wholePage().click();
    await page.keyboard.type('page');
    await page.keyboard.press('Enter');
    await expect.poll(added).toMatchObject([{ text: 'Rethink this page', pageId: home.id, target: null }]);
    expect(await so('selection')).toEqual(section);

    // That was for the note just pinned: the next one is the element's again.
    await expect.poll(pressed).toBe('false');
    expect(await where()).toBe(onElement);
    await page.keyboard.type('Swap this photo');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await added())[1]?.target).toEqual(section);
  });

  it('keeps the whole page for the note being written, and no further (#4034)', async () => {
    await so('select', section);
    await openNotes();
    await wholePage().click();
    await composer().fill('   ');
    // Closed with nothing written, there is no note to keep it for.
    await closeNotes();
    await openNotes();
    expect(await pressed()).toBe('false');

    // A note part written keeps it.
    await wholePage().click();
    await composer().fill('Half written');
    await closeNotes();
    await openNotes();
    expect(await pressed()).toBe('true');
    // Another element is the target again, and so is the first one when selected once more.
    await so('select', { ...section, nodeId: home.rootIds[2] });
    expect(await pressed()).toBe('false');
    await so('select', section);
    expect(await pressed()).toBe('false');

    // The header's element is one ref on every page: chosen on one page, not on the next.
    const header: ElementRef = { owner: { kind: 'shell', id: 'header' }, instancePath: [], nodeId: state.site.shell.header.rootIds[0] };
    const other = Object.values(state.pages).find((p) => p.id !== home.id && p.showHeader !== false)!;
    expect(await so('pinPage', header, {})).toBe(home.id);
    expect(await so('pinPage', header, { pageId: other.id })).toBe(other.id);
    await so('select', header);
    await wholePage().click();
    expect(await pressed()).toBe('true');
    await so('page', other.id);
    expect(await so('selection')).toEqual(header);
    expect(await pressed()).toBe('false');
    await so('page', home.id);
    expect(await pressed()).toBe('false');
    expect(await composer().inputValue()).toBe('Half written');
  });

  it('goes back to the element when its menu asks to pin a note to it (#4034)', async () => {
    await selectDrawn(section);
    await openNotes();
    await wholePage().click();
    await composer().fill('Half written');
    expect(await pressed()).toBe('true');
    await closeNotes();
    await openMore();
    await pin().click();
    await composer().waitFor();
    await expect.poll(pressed).toBe('false');
    expect(await composer().inputValue()).toBe('Half written');
  });

  it('keeps a refused note and its choice, and holds both while a pin is on its way (#4034)', async () => {
    await so('select', section);
    await openNotes();
    await wholePage().click();
    await page.evaluate('window.refuse = true');
    await composer().fill('Try again');
    await page.keyboard.press('Enter');
    await expect.poll(added).toHaveLength(1);
    await expect.poll(() => composer().getAttribute('readonly')).toBeNull();
    expect(await composer().inputValue()).toBe('Try again');
    expect(await pressed()).toBe('true');

    await page.evaluate('window.refuse = false; window.hold = true');
    await composer().press('Enter');
    await expect.poll(added).toHaveLength(2);
    await composer().press('Enter');
    await wholePage().click({ force: true });
    expect(await pressed()).toBe('true');
    expect(await added()).toHaveLength(2);
    // The copy offered back names where the note went, not what is selected by now.
    await so('select', { ...section, nodeId: home.rootIds[2] });
    expect(await so('unsent')).toEqual([`Note on ${home.title}`]);
    await page.evaluate('window.release()');
    await expect.poll(() => composer().inputValue()).toBe('');
    expect((await added())[1].target).toBeNull();
  });

  it('pins to what is selected when the choice was made for something else (#4034)', async () => {
    await so('select', section);
    await so('add', 'Stale choice', 'another element');
    expect(await added()).toMatchObject([{ target: section }]);
  });

  it('leaves another project’s note alone when a pin is answered late', async () => {
    await openNotes();
    await page.evaluate('window.hold = true');
    await composer().fill('For the first project');
    await page.keyboard.press('Enter');
    await expect.poll(added).toHaveLength(1);
    await so('opening', 'w2');
    await openNotes();
    await composer().fill('For the second project');
    await page.evaluate('window.release()');
    // Past the answer: what follows it in the sender has run by the next two frames.
    await page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
    expect(await composer().inputValue()).toBe('For the second project');
    await composer().fill('For the second project, still');
    expect(await composer().inputValue()).toBe('For the second project, still');
  });

  it('opens nothing when the element has gone while its menu was open', async () => {
    await selectDrawn(section);
    await openMore();
    const gone = structuredClone(state);
    const gonePage = gone.pages[home.id];
    gonePage.rootIds = gonePage.rootIds.filter((id) => id !== section.nodeId);
    delete gonePage.nodes[section.nodeId];
    // Chosen in the same turn as the element goes, before the menu could be put away.
    await page.evaluate(
      ([next]) => {
        const g = globalThis as unknown as {
          so: { state(s: unknown): void };
          document: { querySelectorAll(q: string): Iterable<{ textContent: string; click(): void }> };
        };
        const item = [...g.document.querySelectorAll('[role="menuitem"]')].find((n) => n.textContent.includes('Pin a note'))!;
        g.so.state(next);
        item.click();
      },
      [gone] as const
    );
    await page.waitForTimeout(200);
    expect(await so('notesOpen')).toBe(false);
  });

  it('offers it only where a note would be pinned to the element', async () => {
    const header: ElementRef = { owner: { kind: 'shell', id: 'header' }, instancePath: [], nodeId: state.site.shell.header.rootIds[0] };
    const hidden = structuredClone(state);
    hidden.pages[home.id].showHeader = false;
    const guest = (role: string, guestNotes: boolean) => ({
      remote: { phase: 'admitted', role, joinId: 'j' },
      notes: { notes: [], guestNotes, opening: 'remote:j' },
      snapshot: { workspaceKey: 'remote:j', readOnly: { reason: 'guest' } }
    });
    expect(await so('pinPage', section, {})).toBe(home.id);
    expect(await so('pinPage', header, {})).toBe(home.id);
    expect(await so('pinPage', header, { snapshot: { state: hidden } })).toBeNull();
    expect(await so('pinPage', section, { mode: 'preview' })).toBeNull();
    expect(await so('pinPage', section, { templateMode: { collectionId: 'posts' } })).toBeNull();
    expect(await so('pinPage', section, { definitionMode: { definitionId: 'd' } })).toBeNull();
    expect(await so('pinPage', { ...section, nodeId: 'gone' }, {})).toBeNull();
    // A guest whose snapshot is read-only still leaves notes while the host allows them.
    expect(await so('pinPage', section, guest('viewer', true))).toBe(home.id);
    expect(await so('pinPage', section, guest('viewer', false))).toBeNull();
  });

  it('counts each page’s own open notes, from this opening of the project only', async () => {
    const about = Object.values(state.pages).find((p) => p.id !== home.id)!;
    const note = (id: string, place: object, resolved = false) => ({
      id,
      text: id,
      authorName: 'Ann',
      authorRole: 'viewer',
      createdAt: 1,
      target: null,
      resolved,
      ...place
    });
    const list = [
      note('a', { pageId: home.id }),
      note('b', { pageId: about.id }),
      note('c', { pageId: about.id }),
      note('d', { pageId: about.id }, true),
      note('e', { collectionId: 'posts' })
    ];
    await so('notes', list, 'earlier');
    expect(await page.locator('.page-notes').count()).toBe(0);
    await so('notes', list, 'w');
    expect(await row().locator('.page-notes').innerText()).toBe('1');
    expect(await page.locator(`.page-row[data-page="${about.id}"] .page-notes`).innerText()).toBe('2');
    expect(await page.locator('.page-notes').count()).toBe(2);
  });

  it('offers no Pin a note… in a read-only project', async () => {
    await page.evaluate('window.so.readOnly()');
    await selectDrawn(section);
    await openMore();
    expect(await page.getByRole('menuitem', { name: 'Inspect' }).count()).toBe(1);
    expect(await page.getByRole('menuitem', { name: 'Pin a note…' }).count()).toBe(0);
  });
});

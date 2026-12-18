/**
 * The way from a section that shows a collection to that collection in Content, and back (#3018), in the Inspector: a
 * connected list and a collection loop offer Open ‹Collection› and Add ‹entry›, each title the list finds opens its
 * entry (outside the status that says how many it finds), a list finding nothing offers its first entry and the
 * drafts it leaves out, and a selected card says which entry it shows with Edit ‹entry›. A synced collection is viewed,
 * never added to; a live session's viewer, who has no Content, is offered none of it. Content's Back returns to the
 * page with the same card selected. The real controls and store run in a real browser, over a project the engine made,
 * against a bridge that records each save.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ElementRef, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { listThemes } from '@catalogue/index';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://collection-jumps.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { EntrySourceNote, ListSourceSwitch, LoopSourceControls, SectionSources } from ${renderer('panels/CollectionListControls')};`,
  `import { PostsPanel } from ${renderer('panels/PostsPanel')};`,
  `import { PostWriter } from ${renderer('panels/PostWriter')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  `import { applyOps, useStore } from ${renderer('store')};`,
  `import { backFromContent, backLabel } from ${renderer('lib/collection-jumps')};`,
  `import { remoteOpening } from ${JSON.stringify(resolve('src/shared/remote-snapshot'))};`,
  'registerPacks(window.__packs);',
  "const root = createRoot(document.getElementById('root'));",
  'window.store = () => { const s = useStore.getState(); return { leftTab: s.leftTab, workspace: s.workspace, post: s.post, contentCollection: s.contentCollection, contentReturn: s.contentReturn, contentRequest: s.contentRequest, newEntry: s.newEntry, selection: s.selection, pageId: s.pageId, back: backLabel(s) }; };',
  'window.back = () => backFromContent();',
  'window.save = (op) => applyOps([op], "Save team member");',
  'window.publish = (state) => useStore.setState((s) => ({ snapshot: { ...s.snapshot, state, revision: 2 } }));',
  "window.pick = (selection) => useStore.setState({ leftTab: 'layers', selection });",
  'window.show = (state, owner, gridId, loopId, selection, role, templateMode, readOnly) => {',
  "  const remote = role ? { ...useStore.getState().remote, phase: 'admitted', joinId: 'j1', role } : { ...useStore.getState().remote, phase: 'idle' };",
  "  flushSync(() => useStore.setState({ remote, snapshot: { workspaceKey: role ? remoteOpening('j1') : 'w', state, revision: 1, readOnly: readOnly ?? null }, pageId: state.site.homePageId, templateMode: templateMode ?? null, selection: null, mode: 'edit', leftTab: 'pages', workspace: null, post: null, contentReturn: null, contentRequest: null, newEntry: null }));",
  '  const nodes = owner.kind === "template" ? state.collections[owner.id].settings.template.nodes : state.pages[owner.id].nodes;',
  '  const grid = nodes[gridId];',
  '  const schema = state.components[grid.definitionId].properties.people;',
  "  flushSync(() => root.render(h('div', null, h('section', { 'aria-label': 'Grid' }, h(ListSourceSwitch, { state, owner, node: grid, prop: 'people', schema, manual: null })), loopId ? h('section', { 'aria-label': 'Loop' }, h(LoopSourceControls, { state, owner, node: nodes[loopId] })) : null, selection ? h('section', { 'aria-label': 'Card' }, h(EntrySourceNote, { state, selection })) : null)));",
  '};',
  // A copy editor's Inspector: what a selected section shows of Content.
  'window.sources = (state, owner, nodeId, role, readOnly) => {',
  "  flushSync(() => useStore.setState({ remote: { ...useStore.getState().remote, phase: 'admitted', joinId: 'j1', role }, snapshot: { workspaceKey: remoteOpening('j1'), state, revision: 1, readOnly }, pageId: state.site.homePageId, templateMode: null, leftTab: 'pages', workspace: null, post: null, contentReturn: null, contentRequest: null }));",
  "  flushSync(() => root.render(h('section', { 'aria-label': 'Sources' }, h(SectionSources, { state, owner, node: state.pages[owner.id].nodes[nodeId] }))));",
  '};',
  // Content, its sidebar and its main list, showing `collection` whole (no working set left from before), with what a
  // jump asked of it.
  'window.posts = (state, collection, request, key, keep) => {',
  '  flushSync(() => root.render(null));',
  "  flushSync(() => useStore.setState({ remote: { ...useStore.getState().remote, phase: 'idle' }, screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId, leftTab: 'posts', post: null, postView: 'write', contentCollection: collection, contentIndex: false, contentRequest: request, contentScope: null, contentPicked: null, ...(keep ? {} : { newEntry: null }) }));",
  "  flushSync(() => root.render(h('div', { key }, h('div', { id: 'side' }, h(PostsPanel)), h('div', { id: 'main' }, h(PostWriter, { hidden: false })))));",
  '};',
  "window.focusedName = () => document.activeElement?.getAttribute('aria-label') ?? null;",
  "window.focusedIn = () => (document.activeElement?.closest('#main') ? 'main' : document.activeElement?.closest('#side') ? 'side' : null);",
  // The count's status as it is now, kept to compare with the one shown later.
  'window.keepStatus = () => void (window.kept = document.querySelector(\'[aria-label="Grid"] [role="status"]\'));',
  'window.sameStatus = () => !!window.kept && window.kept === document.querySelector(\'[aria-label="Grid"] [role="status"]\');'
].join('\n');

/** The preload bridge: every call answers nothing, but a save, which is recorded and answered. */
const BRIDGE = `
  window.saved = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path !== 'project.apply') return path === 'on' ? () => {} : Promise.resolve(undefined);
      window.saved.push(...args[0].operations);
      return Promise.resolve({ ok: true, revision: 2, results: [{}] });
    }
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
        name: 'collection-jumps',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The controls did not bundle');
  return chunk.code;
}

const BY_TITLE = { collectionId: 'team', sort: [{ field: 'title' }] };

/** Team: five published people and a draft; Foundation's Team grid on Home shows them by name, and a loop shows them too. */
function project(query: Record<string, unknown> = BY_TITLE) {
  let s: ProjectState = createStarterState('business', 'Coast Realty', false);
  const owner: OwnerRef = { kind: 'page', id: s.site.homePageId };
  const apply = (...ops: EditOperation[]) => {
    const r = applyOperations(s, ops);
    s = r.state;
    return r.results[0]?.nodeId as string;
  };
  apply({
    type: 'collection.create',
    collectionId: 'team',
    name: 'Team',
    kind: 'structured',
    singularName: 'Team member',
    route: '/team/',
    fields: {}
  } as EditOperation);
  for (const [entryId, title] of [
    ['en_hannah', 'Hannah Wells'],
    ['en_ines', 'Ines Park'],
    ['en_jo', 'Jo Banks'],
    ['en_kai', 'Kai Moss'],
    ['en_marcus', 'Marcus Lee']
  ])
    apply({ type: 'entry.create', collectionId: 'team', entryId, title, draft: false } as EditOperation);
  apply({ type: 'entry.create', collectionId: 'team', entryId: 'en_dana', title: 'Dana Draft' } as EditOperation);
  const grid = apply({ type: 'node.insert', owner, parentId: null, componentId: 'team.grid' } as EditOperation);
  apply({
    type: 'instance.setListSource',
    owner,
    nodeId: grid,
    prop: 'people',
    source: { query, fields: { name: 'title' } }
  } as EditOperation);
  const box = apply({ type: 'node.insert', owner, parentId: null, primitive: 'container' } as EditOperation);
  const loop = apply({ type: 'node.insert', owner, parentId: box, primitive: 'repeat', query } as EditOperation);
  return { s, owner, grid, loop };
}

const hannahCard = (owner: OwnerRef, grid: string): ElementRef => ({
  owner,
  instancePath: [grid],
  nodeId: 'card',
  partId: 'card',
  itemPath: ['en_hannah']
});

describe.skipIf(!browserInstalled)('the way from a collection-connected section to Content', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    // A desktop window: a narrow one gives the dock the sidebar's room.
    context = await browser.newContext({ viewport: { width: 1600, height: 1600 } });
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

  type Shown = {
    s: ProjectState;
    owner: OwnerRef;
    grid: string;
    loop?: string;
    selection?: ElementRef | null;
    role?: string | null;
    templateMode?: unknown;
    readOnly?: unknown;
  };
  const show = async ({ s, owner, grid, loop, selection = null, role = null, templateMode = null, readOnly = null }: Shown) => {
    await page.evaluate(
      `window.show(${JSON.stringify(s)}, ${JSON.stringify(owner)}, ${JSON.stringify(grid)}, ${JSON.stringify(loop ?? null)}, ${JSON.stringify(selection)}, ${JSON.stringify(role)}, ${JSON.stringify(templateMode)}, ${JSON.stringify(readOnly)})`
    );
  };
  const store = () =>
    page.evaluate<{
      leftTab: string | null;
      workspace: string | null;
      post: unknown;
      contentCollection: string | null;
      contentReturn: Record<string, unknown> | null;
      contentRequest: Record<string, unknown> | null;
      newEntry: Record<string, unknown> | null;
      selection: ElementRef | null;
      pageId: string;
      back: string | null;
    }>('window.store()');
  const saved = () => page.evaluate<EditOperation[]>('window.saved');
  const area = (name: string) => page.getByRole('region', { name });

  it('opens the collection’s settings at A page for each entry from a list left unlinked without them', async () => {
    const p = project();
    const list = p.s.pages[p.owner.id].nodes[p.grid] as InstanceNode;
    list.listSources!.people.fields.link = 'entryLink';
    p.s = applyOperations(p.s, [
      { type: 'collection.update', collectionId: 'team', pages: { detail: false, archive: false } } as EditOperation
    ]).state;
    await show(p);
    const settings = area('Grid').getByRole('button', { name: 'Collection settings of Team' });
    await settings.click();
    const dialog = page.getByRole('dialog');
    const pages = dialog.getByRole('switch', { name: 'A page for each entry' });
    await pages.waitFor();
    const focused = () => page.evaluate<string>('document.activeElement?.getAttribute("role") ?? ""');
    await expect.poll(focused).toBe('switch');
    expect(await pages.getAttribute('aria-checked')).toBe('false');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await expect.poll(() => page.evaluate('document.activeElement?.getAttribute("aria-label")')).toBe('Collection settings of Team');
    expect(await saved()).toEqual([]);
    // Turned on and saved from there, the collection the list shows gets its pages.
    await settings.click();
    await pages.click();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect.poll(saved).toMatchObject([{ type: 'collection.update', collectionId: 'team', pages: { detail: true } }]);
  });

  it('gives a list moved to a collection without entry pages no Link to its page', async () => {
    const p = project();
    p.s = applyOperations(p.s, [
      {
        type: 'collection.create',
        collectionId: 'work',
        name: 'Work',
        kind: 'structured',
        singularName: 'Mark',
        route: '/work/',
        fields: {}
      },
      { type: 'collection.update', collectionId: 'work', pages: { detail: false, archive: false } }
    ] as EditOperation[]).state;
    (p.s.pages[p.owner.id].nodes[p.grid] as InstanceNode).listSources!.people.fields.link = 'entryLink';
    await show(p);
    await area('Grid').getByRole('combobox', { name: 'Collection', exact: true }).selectOption('work');
    await expect.poll(async () => (await saved()).length).toBe(1);
    expect((await saved())[0]).toMatchObject({
      type: 'instance.setListSource',
      source: { query: { collectionId: 'work' }, fields: { name: 'title' } }
    });
    expect(((await saved())[0] as { source: { fields: object } }).source.fields).not.toHaveProperty('link');
  });

  it('names each entry a list finds as a link outside its status, and opens the collection, an entry, or its new-entry form', async () => {
    const p = project();
    await show(p);
    const grid = area('Grid');
    // The card's count is its status (the Inspector's info toggletips have their own), read with the titles it shows; the
    // titles are links under it, each saying its collection.
    const status = grid.locator('.cq-found').getByRole('status');
    await expect(status.textContent()).resolves.toBe('Shows 5 team members: Hannah Wells, Ines Park, Jo Banks');
    await expect(status.getByRole('button').count()).resolves.toBe(0);
    await expect(grid.locator('.cq-found-list > li').allInnerTexts()).resolves.toEqual([
      'Hannah Wells',
      'Ines Park',
      'Jo Banks',
      'and 2 more'
    ]);
    await expect(grid.locator('.cq-found-drafts').innerText()).resolves.toBe('One matching draft is left out. Review it in Content');
    await expect(grid.getByRole('button', { name: 'Open Hannah Wells in Team' }).count()).resolves.toBe(1);
    await expect(grid.getByRole('button', { name: 'Open Team', exact: true }).count()).resolves.toBe(1);

    await grid.getByRole('button', { name: 'Open Team', exact: true }).click();
    await expect.poll(() => store().then((x) => x.contentCollection)).toBe('team');
    let now = await store();
    expect([now.leftTab, now.workspace, now.post, now.contentRequest]).toEqual(['posts', 'posts', null, null]);
    expect(now.contentReturn).toEqual({
      opening: 'w',
      view: { kind: 'page', pageId: p.owner.id },
      section: { owner: p.owner, instancePath: [], nodeId: p.grid }
    });
    expect(now.back).toBe('Back to Home');

    await show(p);
    await area('Grid').getByRole('button', { name: 'Open Jo Banks in Team' }).click();
    await expect.poll(() => store().then((x) => x.post)).toEqual({ collectionId: 'team', entryId: 'en_jo' });

    // Add begins a new entry, its form in Content's main list; nothing is made until it is sent.
    await show(p);
    await area('Grid').getByRole('button', { name: 'Add team member' }).click();
    await expect.poll(() => store().then((x) => x.newEntry?.collectionId)).toBe('team');
    now = await store();
    expect([now.contentCollection, now.contentRequest, now.newEntry?.at, now.newEntry?.opening, now.newEntry?.title]).toEqual([
      'team',
      null,
      'list',
      'w',
      ''
    ]);
    expect(await saved()).toEqual([]);

    // A loop offers the same, and the drafts it leaves out open in Content's drafts.
    await show(p);
    await area('Loop').getByRole('button', { name: 'Open Team', exact: true }).click();
    await expect.poll(() => store().then((x) => x.contentReturn?.section)).toEqual({ owner: p.owner, instancePath: [], nodeId: p.loop });
    await show(p);
    await area('Loop').getByRole('button', { name: 'Review it in Content' }).click();
    await expect.poll(() => store().then((x) => x.contentRequest?.kind)).toBe('drafts');
  });

  it('offers a list that finds nothing its first entry and its drafts', async () => {
    const p = project({ ...BY_TITLE, where: [{ field: 'title', op: 'contains', value: 'Dana' }] });
    await show(p);
    const grid = area('Grid');
    await expect(grid.locator('.cq-found').getByRole('status').textContent()).resolves.toBe(
      'No published team members match these filters.'
    );
    await expect(grid.locator('.cq-found-drafts').innerText()).resolves.toBe('One matching draft is left out. Review it in Content');
    await grid.getByRole('button', { name: 'Add team member' }).click();
    await expect.poll(() => store().then((x) => x.newEntry?.at)).toBe('list');
    await show(p);
    await area('Grid').getByRole('button', { name: 'Review it in Content' }).click();
    await expect.poll(() => store().then((x) => x.contentRequest?.kind)).toBe('drafts');
  });

  it('tells the scheduled entries a list leaves out from its drafts, and asks Content for each by its status (#6487)', async () => {
    const later = (s: ProjectState) =>
      applyOperations(s, [
        {
          type: 'entry.create',
          collectionId: 'team',
          entryId: 'en_lena',
          title: 'Lena Later',
          draft: false,
          publishAt: '2099-01-01T00:00:00Z'
        } as EditOperation
      ]).state;

    // Only a scheduled one is left out: it is not called a draft, and the way there asks for Scheduled.
    const only = project({ ...BY_TITLE, where: [{ field: 'title', op: 'contains', value: 'Lena' }] });
    await show({ ...only, s: later(only.s) });
    const left = area('Grid').locator('.cq-found-drafts');
    await expect(left.allInnerTexts()).resolves.toEqual(['One matching scheduled team member is left out. Review it in Content']);
    await area('Grid').getByRole('button', { name: 'Review it in Content, under Scheduled' }).click();
    await expect.poll(() => store().then((x) => x.contentRequest?.kind)).toBe('scheduled');

    // One of each: a line and a way of its own for each, and neither is listed.
    const both = project();
    await show({ ...both, s: later(both.s) });
    await expect(left.allInnerTexts()).resolves.toEqual([
      'One matching draft is left out. Review it in Content',
      'One matching scheduled team member is left out. Review it in Content'
    ]);
    await expect(area('Grid').locator('.cq-found').getByRole('status').textContent()).resolves.toContain('Shows 5 team members');
    await area('Grid').getByRole('button', { name: 'Review it in Content, under Drafts' }).click();
    await expect.poll(() => store().then((x) => x.contentRequest?.kind)).toBe('drafts');
    await show({ ...both, s: later(both.s) });
    await area('Grid').getByRole('button', { name: 'Review it in Content, under Scheduled' }).click();
    await expect.poll(() => store().then((x) => x.contentRequest?.kind)).toBe('scheduled');
  });

  it('stops calling an entry scheduled once its time comes, with the card still shown (#6487)', async () => {
    const p = project();
    const due = applyOperations(p.s, [
      {
        type: 'entry.create',
        collectionId: 'team',
        entryId: 'en_lena',
        title: 'Lena Later',
        draft: false,
        publishAt: new Date(Date.now() + 5_000).toISOString()
      } as EditOperation
    ]).state;
    await show({ ...p, s: due });
    const left = area('Grid').locator('.cq-found-drafts');
    await expect(left.count()).resolves.toBe(2);
    await expect.poll(() => left.count(), { timeout: 15_000 }).toBe(1);
    await expect(area('Grid').locator('.cq-found').getByRole('status').textContent()).resolves.toContain('Shows 6 team members');
  });

  it('keeps one status while the count goes to none and back, so the change is heard', async () => {
    await show(project());
    await page.evaluate('window.keepStatus()');
    await show(project({ ...BY_TITLE, where: [{ field: 'title', op: 'contains', value: 'Dana' }] }));
    await expect(area('Grid').locator('.cq-found').getByRole('status').textContent()).resolves.toBe(
      'No published team members match these filters.'
    );
    await expect(page.evaluate('window.sameStatus()')).resolves.toBe(true);
    await show(project());
    await expect(area('Grid').locator('.cq-found').getByRole('status').textContent()).resolves.toBe(
      'Shows 5 team members: Hannah Wells, Ines Park, Jo Banks'
    );
    await expect(page.evaluate('window.sameStatus()')).resolves.toBe(true);
  });

  it('views a synced collection, offering no Add, and offers a live session’s viewer none of it', async () => {
    const p = project();
    p.s.collections.team.settings.sourceId = 'src_people';
    await show(p);
    const grid = area('Grid');
    await expect(grid.getByRole('button', { name: 'View Team', exact: true }).count()).resolves.toBe(1);
    await expect(grid.getByRole('button', { name: 'View Hannah Wells in Team' }).count()).resolves.toBe(1);
    await expect(grid.getByRole('button', { name: /^Add (the first )?team member/ }).count()).resolves.toBe(0);

    const v = project();
    await show({ ...v, role: 'viewer', selection: hannahCard(v.owner, v.grid) });
    // No way into Content (the held count only scrolls back to the card above it).
    await expect(
      page
        .getByRole('button', { name: /Team|Hannah|Review|^Add (the first )?team member/ })
        .and(page.locator('button:not(.cq-held-btn)'))
        .count()
    ).resolves.toBe(0);
    await expect(area('Grid').locator('.cq-found').getByRole('status').textContent()).resolves.toBe(
      'Shows 5 team members: Hannah Wells, Ines Park, Jo Banks'
    );
    await expect(area('Grid').locator('.cq-found-list > li').allInnerTexts()).resolves.toEqual([
      'Hannah Wells',
      'Ines Park',
      'Jo Banks',
      'and 2 more'
    ]);
    // The card still says where it comes from.
    await expect(area('Card').innerText()).resolves.toMatch(/From “Hannah Wells” in Team/);

    // A collaborator has Content: the ways are there.
    await show({ ...project(), role: 'collaborator' });
    await expect(area('Grid').getByRole('button', { name: 'Add team member' }).count()).resolves.toBe(1);
    // A copy editor whose editing is held opens the collection, and adds nothing to it until it may.
    await show({
      ...project(),
      role: 'copy-editor',
      readOnly: { reason: 'Paused', canUnlock: false, copyOnly: { props: {}, paused: true } }
    });
    await expect(area('Grid').getByRole('button', { name: 'Open Team', exact: true }).count()).resolves.toBe(1);
    await expect(
      area('Grid')
        .getByRole('button', { name: /^Add (the first )?team member/ })
        .count()
    ).resolves.toBe(0);
  });

  it('shows a copy editor what a selected loop lists, each entry a way to it, and the rest the collection', async () => {
    const p = project();
    await page.evaluate(
      `window.sources(${JSON.stringify(p.s)}, ${JSON.stringify(p.owner)}, ${JSON.stringify(p.loop)}, 'copy-editor', ${JSON.stringify({ reason: 'Copy only', canUnlock: false, copyOnly: { props: {}, paused: false } })})`
    );
    const sources = area('Sources');
    await expect(sources.locator('.cq-found').getByRole('status').textContent()).resolves.toBe(
      'Shows 5 team members: Hannah Wells, Ines Park, Jo Banks'
    );
    await expect(sources.getByRole('button', { name: 'Add team member' }).count()).resolves.toBe(1);
    await sources.getByRole('button', { name: 'Open Team', exact: true }).click();
    await expect.poll(() => store().then((x) => x.contentCollection)).toBe('team');
    expect((await store()).contentReturn?.section).toEqual({ owner: p.owner, instancePath: [], nodeId: p.loop });
  });

  it('has Content take what a jump asks once it shows the collection: the new entry’s form in its main list, or its drafts', async () => {
    const p = project();
    const { s } = p;
    const posts = (request: Record<string, unknown> | null, key: number, keep = false) =>
      page.evaluate(`window.posts(${JSON.stringify(s)}, 'team', ${JSON.stringify(request)}, ${key}, ${keep})`);
    // The section's Add, then Content as it shows: its form in the main list, focused there, and none in the sidebar.
    await show(p);
    await area('Grid').getByRole('button', { name: 'Add team member' }).click();
    await expect.poll(() => store().then((x) => x.newEntry?.at)).toBe('list');
    await posts(null, 1, true);
    await expect.poll(() => page.evaluate('window.focusedName()')).toBe('New team member title');
    expect(await page.evaluate('window.focusedIn()')).toBe('main');
    await expect(page.locator('#side').getByLabel('New team member title').count()).resolves.toBe(0);
    expect(await saved()).toEqual([]);

    // Its drafts: the main list shows just those, and the sidebar's Status scope says Drafts is the one chosen (#5910).
    const titles = () => page.locator('#main .entry-list-row .entry-list-title').allInnerTexts();
    const scope = (name: RegExp) => page.locator('#side').getByRole('radio', { name }).getAttribute('aria-checked');
    await posts({ opening: 'w', collectionId: 'team', kind: 'drafts', seq: 2 }, 2);
    await expect.poll(titles).toEqual(['Dana Draft']);
    expect(await scope(/^Drafts/)).toBe('true');
    expect((await store()).contentRequest).toBeNull();

    // Its scheduled entries, asked the same way: the main list and the sidebar both go to Scheduled (#6487).
    const waiting = applyOperations(s, [
      {
        type: 'entry.create',
        collectionId: 'team',
        entryId: 'en_lena',
        title: 'Lena Later',
        draft: false,
        publishAt: '2099-01-01T00:00:00Z'
      } as EditOperation
    ]).state;
    await page.evaluate(
      `window.posts(${JSON.stringify(waiting)}, 'team', ${JSON.stringify({ opening: 'w', collectionId: 'team', kind: 'scheduled', seq: 3 })}, 3)`
    );
    await expect.poll(titles).toEqual(['Lena Later']);
    expect(await scope(/^Scheduled/)).toBe('true');
    expect((await store()).contentRequest).toBeNull();

    // One asked in another opening is let go, and the list keeps every entry.
    await posts({ opening: 'elsewhere', collectionId: 'team', kind: 'drafts', seq: 4 }, 4);
    await expect.poll(() => store().then((x) => x.contentRequest)).toBeNull();
    await expect.poll(async () => (await titles()).length).toBe(6);
    expect(await scope(/^Any status/)).toBe('true');
  });

  it('says which entry a selected card shows, opens it, and Back returns to the page with the same card selected', async () => {
    const p = project();
    const card = hannahCard(p.owner, p.grid);
    await show({ ...p, selection: card });
    const note = area('Card');
    await expect(note.innerText()).resolves.toMatch(/^From “Hannah Wells” in Team\./);
    await note.getByRole('button', { name: 'Edit Hannah Wells' }).click();
    await expect.poll(() => store().then((x) => x.post)).toEqual({ collectionId: 'team', entryId: 'en_hannah' });
    expect((await store()).contentReturn).toEqual({
      opening: 'w',
      view: { kind: 'page', pageId: p.owner.id },
      section: { owner: p.owner, instancePath: [], nodeId: p.grid },
      item: { ref: card, entryId: 'en_hannah' }
    });
    await expect(page.evaluate('window.back()')).resolves.toBe(true);
    const back = await store();
    expect([back.workspace, back.leftTab, back.selection, back.contentReturn, back.pageId]).toEqual([
      null,
      'pages',
      card,
      null,
      p.owner.id
    ]);
  });

  it('chooses the section when a save removes the card and the updated list arrives after Back', async () => {
    const p = project();
    await show({ ...p, selection: hannahCard(p.owner, p.grid) });
    await area('Card').getByRole('button', { name: 'Edit Hannah Wells' }).click();
    await expect.poll(() => store().then((x) => x.post)).toEqual({ collectionId: 'team', entryId: 'en_hannah' });
    const op = { type: 'entry.update', collectionId: 'team', entryId: 'en_hannah', draft: true } as EditOperation;
    const edited = applyOperations(p.s, [op]).state;
    // The apply reply arrived. The renderer has not received project:changed for it yet.
    await page.evaluate(`window.save(${JSON.stringify(op)})`);
    await page.evaluate('window.returning = window.back(); void 0');
    await page.evaluate(`window.publish(${JSON.stringify(edited)})`);
    await expect(page.evaluate('window.returning')).resolves.toBe(true);
    expect((await store()).selection).toEqual({ owner: p.owner, instancePath: [], nodeId: p.grid });
  });

  it('leaves the new selection alone if the author moved on before the saved list appeared', async () => {
    const p = project();
    await show({ ...p, selection: hannahCard(p.owner, p.grid) });
    await area('Card').getByRole('button', { name: 'Edit Hannah Wells' }).click();
    await expect.poll(() => store().then((x) => x.post)).toEqual({ collectionId: 'team', entryId: 'en_hannah' });
    const op = { type: 'entry.update', collectionId: 'team', entryId: 'en_hannah', title: 'Hannah Price' } as EditOperation;
    await page.evaluate(`window.save(${JSON.stringify(op)})`);
    await page.evaluate('window.returning = window.back(); void 0');
    const other = { owner: p.owner, instancePath: [], nodeId: p.loop };
    await page.evaluate(`window.pick(${JSON.stringify(other)})`);
    expect((await store()).selection).toEqual(other);
    await page.evaluate(`window.publish(${JSON.stringify(applyOperations(p.s, [op]).state)})`);
    await expect(page.evaluate('window.returning')).resolves.toBe(false);
    expect((await store()).selection).toEqual(other);
  });

  it('opens a layout’s own collection for “this collection”, and goes back to the layout', async () => {
    let { s } = project();
    s = applyOperations(s, [{ type: 'collection.update', collectionId: 'team', template: 'start' } as EditOperation]).state;
    const owner: OwnerRef = { kind: 'template', id: 'team' };
    const r = applyOperations(s, [{ type: 'node.insert', owner, parentId: null, componentId: 'team.grid' } as EditOperation]);
    const grid = r.results[0]?.nodeId as string;
    s = applyOperations(r.state, [
      {
        type: 'instance.setListSource',
        owner,
        nodeId: grid,
        prop: 'people',
        source: { query: { collectionId: '$current', excludeCurrent: true }, fields: { name: 'title' } }
      } as EditOperation
    ]).state;
    await show({ s, owner, grid, templateMode: { collectionId: 'team', entryId: 'en_hannah' } });
    // Shown on Hannah's page, the list leaves her out.
    await expect(area('Grid').getByRole('button', { name: 'Open Hannah Wells in Team' }).count()).resolves.toBe(0);
    await area('Grid').getByRole('button', { name: 'Open Team', exact: true }).click();
    await expect.poll(() => store().then((x) => x.contentCollection)).toBe('team');
    expect((await store()).back).toBe('Back to the layout');
    await expect(page.evaluate('window.back()')).resolves.toBe(true);
    const back = await store();
    expect([back.workspace, back.leftTab, back.selection]).toEqual([null, 'layers', { owner, instancePath: [], nodeId: grid }]);
  });
});

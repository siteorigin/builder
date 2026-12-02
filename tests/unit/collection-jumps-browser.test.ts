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
import type { ElementRef, OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://collection-jumps.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { EntrySourceNote, ListSourceSwitch, LoopSourceControls } from ${renderer('panels/CollectionListControls')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { backFromContent, backLabel } from ${renderer('lib/collection-jumps')};`,
  `import { remoteOpening } from ${renderer('lib/remote-snapshot')};`,
  "const root = createRoot(document.getElementById('root'));",
  'window.store = () => { const s = useStore.getState(); return { leftTab: s.leftTab, workspace: s.workspace, post: s.post, contentCollection: s.contentCollection, contentReturn: s.contentReturn, contentRequest: s.contentRequest, selection: s.selection, pageId: s.pageId, back: backLabel(s) }; };',
  'window.back = () => backFromContent();',
  'window.show = (state, owner, gridId, loopId, selection, role, templateMode) => {',
  "  const remote = role ? { ...useStore.getState().remote, phase: 'admitted', joinId: 'j1', role } : { ...useStore.getState().remote, phase: 'idle' };",
  "  flushSync(() => useStore.setState({ remote, snapshot: { workspaceKey: role ? remoteOpening('j1') : 'w', state, revision: 1 }, pageId: state.site.homePageId, templateMode: templateMode ?? null, selection: null, mode: 'edit', leftTab: 'pages', workspace: null, post: null, contentReturn: null, contentRequest: null }));",
  '  const nodes = owner.kind === "template" ? state.collections[owner.id].settings.template.nodes : state.pages[owner.id].nodes;',
  '  const grid = nodes[gridId];',
  '  const schema = state.components[grid.definitionId].properties.people;',
  "  flushSync(() => root.render(h('div', null, h('section', { 'aria-label': 'Grid' }, h(ListSourceSwitch, { state, owner, node: grid, prop: 'people', schema, manual: null })), loopId ? h('section', { 'aria-label': 'Loop' }, h(LoopSourceControls, { state, owner, node: nodes[loopId] })) : null, selection ? h('section', { 'aria-label': 'Card' }, h(EntrySourceNote, { state, selection })) : null)));",
  '};'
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
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'collection-jumps',
        enforce: 'pre',
        resolveId: (id, importer) => (id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null),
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
  apply({ type: 'collection.create', collectionId: 'team', name: 'Team', kind: 'structured', singularName: 'Team member', route: '/team/', fields: {} } as EditOperation);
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
  apply({ type: 'instance.setListSource', owner, nodeId: grid, prop: 'people', source: { query, fields: { name: 'title' } } } as EditOperation);
  const box = apply({ type: 'node.insert', owner, parentId: null, primitive: 'container' } as EditOperation);
  const loop = apply({ type: 'node.insert', owner, parentId: box, primitive: 'repeat', query } as EditOperation);
  return { s, owner, grid, loop };
}

const hannahCard = (owner: OwnerRef, grid: string): ElementRef => ({ owner, instancePath: [grid], nodeId: 'card', partId: 'card', itemPath: ['en_hannah'] });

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
        : route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>` })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  type Shown = { s: ProjectState; owner: OwnerRef; grid: string; loop?: string; selection?: ElementRef | null; role?: string | null; templateMode?: unknown };
  const show = async ({ s, owner, grid, loop, selection = null, role = null, templateMode = null }: Shown) => {
    await page.evaluate(`window.show(${JSON.stringify(s)}, ${JSON.stringify(owner)}, ${JSON.stringify(grid)}, ${JSON.stringify(loop ?? null)}, ${JSON.stringify(selection)}, ${JSON.stringify(role)}, ${JSON.stringify(templateMode)})`);
  };
  const store = () => page.evaluate<{ leftTab: string | null; workspace: string | null; post: unknown; contentCollection: string | null; contentReturn: Record<string, unknown> | null; contentRequest: Record<string, unknown> | null; selection: ElementRef | null; pageId: string; back: string | null }>('window.store()');
  const saved = () => page.evaluate<EditOperation[]>('window.saved');
  const area = (name: string) => page.getByRole('region', { name });

  it('names each entry a list finds as a link outside its status, and opens the collection, an entry, or its new-entry form', async () => {
    const p = project();
    await show(p);
    const grid = area('Grid');
    // The count is the status; the names are links beside it, each saying its collection.
    const status = grid.getByRole('status');
    await expect(status.innerText()).resolves.toBe('Shows 5 entries:');
    await expect(status.getByRole('button').count()).resolves.toBe(0);
    await expect(grid.locator('.cq-found').innerText()).resolves.toBe('Shows 5 entries: Hannah Wells, Ines Park, Jo Banks, Kai Moss, and 1 more. One matching draft is left out. Review it in Content');
    await expect(grid.getByRole('button', { name: 'Open Hannah Wells in Team' }).count()).resolves.toBe(1);
    await expect(grid.getByRole('button', { name: 'Open all 5 team members in Team' }).count()).resolves.toBe(1);

    await grid.getByRole('button', { name: 'Open Team', exact: true }).click();
    await expect.poll(() => store().then((x) => x.contentCollection)).toBe('team');
    let now = await store();
    expect([now.leftTab, now.workspace, now.post, now.contentRequest]).toEqual(['posts', 'posts', null, null]);
    expect(now.contentReturn).toEqual({ opening: 'w', view: { kind: 'page', pageId: p.owner.id }, section: { owner: p.owner, instancePath: [], nodeId: p.grid } });
    expect(now.back).toBe('Back to Home');

    await show(p);
    await area('Grid').getByRole('button', { name: 'Open Jo Banks in Team' }).click();
    await expect.poll(() => store().then((x) => x.post)).toEqual({ collectionId: 'team', entryId: 'en_jo' });

    // Add opens the form; nothing is made until it is sent.
    await show(p);
    await area('Grid').getByRole('button', { name: 'Add team member' }).click();
    await expect.poll(() => store().then((x) => x.contentRequest?.kind)).toBe('add');
    now = await store();
    expect([now.contentCollection, now.contentRequest?.collectionId, now.contentRequest?.opening]).toEqual(['team', 'team', 'w']);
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
    await expect(grid.getByRole('status').innerText()).resolves.toBe('No published entries match yet. One matching draft is left out.');
    await grid.getByRole('button', { name: 'Add the first team member' }).click();
    await expect.poll(() => store().then((x) => x.contentRequest?.kind)).toBe('add');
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
    await expect(page.getByRole('button', { name: /Team|Hannah/ }).count()).resolves.toBe(0);
    await expect(area('Grid').locator('.cq-found').innerText()).resolves.toMatch(/^Shows 5 entries: Hannah Wells, Ines Park/);
    // The card still says where it comes from.
    await expect(area('Card').innerText()).resolves.toMatch(/From “Hannah Wells” in Team/);

    // A collaborator has Content: the ways are there.
    await show({ ...project(), role: 'collaborator' });
    await expect(area('Grid').getByRole('button', { name: 'Add team member' }).count()).resolves.toBe(1);
  });

  it('says which entry a selected card shows, opens it, and Back returns to the page with the same card selected', async () => {
    const p = project();
    const card = hannahCard(p.owner, p.grid);
    await show({ ...p, selection: card });
    const note = area('Card');
    await expect(note.innerText()).resolves.toMatch(/^From “Hannah Wells” in Team\./);
    await note.getByRole('button', { name: 'Edit Hannah Wells' }).click();
    await expect.poll(() => store().then((x) => x.post)).toEqual({ collectionId: 'team', entryId: 'en_hannah' });
    expect((await store()).contentReturn).toEqual({ opening: 'w', view: { kind: 'page', pageId: p.owner.id }, section: { owner: p.owner, instancePath: [], nodeId: p.grid }, item: { ref: card, entryId: 'en_hannah' } });
    await expect(page.evaluate('window.back()')).resolves.toBe(true);
    const back = await store();
    expect([back.workspace, back.leftTab, back.selection, back.contentReturn, back.pageId]).toEqual([null, 'pages', card, null, p.owner.id]);
  });

  it('opens a layout’s own collection for “this collection”, and goes back to the layout', async () => {
    let { s } = project();
    s = applyOperations(s, [{ type: 'collection.update', collectionId: 'team', template: 'start' } as EditOperation]).state;
    const owner: OwnerRef = { kind: 'template', id: 'team' };
    const r = applyOperations(s, [{ type: 'node.insert', owner, parentId: null, componentId: 'team.grid' } as EditOperation]);
    const grid = r.results[0]?.nodeId as string;
    s = applyOperations(r.state, [{ type: 'instance.setListSource', owner, nodeId: grid, prop: 'people', source: { query: { collectionId: '$current', excludeCurrent: true }, fields: { name: 'title' } } } as EditOperation]).state;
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

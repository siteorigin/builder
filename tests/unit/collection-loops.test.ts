/**
 * Collections shown in lists (#677): a placed section's list property connected to a collection (a Team grid's people
 * from a Team collection), collection loops (repeats over a query's entries) on pages, in a collection's layout and in
 * a component's design, and a collection's archive layout, whose loop shows the entries each archive page lists.
 * Everything is written into the exported site as plain markup: nothing reads a collection in the visitor's browser.
 */
import { afterAll, describe, expect, it } from 'vitest';
import type { InstanceNode, ListItem, ListProp, OwnerRef, ProjectState, RepeatNode } from '@shared/types';
import { connectedItems } from '@shared/collection-rows';
import { describeOps } from '@agent/report';
import { EditOperationSchema, type EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { EngineError } from '@engine/tree';
import { validateState } from '@pipeline/validate';
import { STYLES_DIR, generateProject, pageFile } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { defFile } from '@shared/component-paths';
import { GenerationCache } from '@generator/cache';
import { archiveFile } from '@generator/archive';
import { removeRendered, serverHtml } from './generated-site';
import { P, item, prop } from '@catalogue/dsl';
import { projectDesign } from './fixtures/packs';

afterAll(removeRendered);

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const errors = (s: ProjectState) => validateState(s).filter((d) => d.severity === 'error');

/** The engine error a change is refused with. */
function refusal(s: ProjectState, ...ops: EditOperation[]): string {
  try {
    applyOperations(s, ops);
  } catch (e) {
    expect(e).toBeInstanceOf(EngineError);
    return (e as Error).message;
  }
  throw new Error('Expected the change to be refused.');
}

const home = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });

/** A site with a data-only Team collection (role and location fields) and a Projects collection with entry pages. */
function studio(): ProjectState {
  return run(
    createStarterState('business', 'Riverside Studio', false),
    {
      type: 'collection.create',
      collectionId: 'team',
      kind: 'structured',
      singularName: 'Team member',
      hasBody: false,
      pages: { detail: false, archive: false },
      fields: {
        role: { type: 'string', label: 'Role' },
        location: { type: 'string', label: 'Location' },
        senior: { type: 'boolean', label: 'Senior' }
      }
    },
    {
      type: 'entry.create',
      collectionId: 'team',
      entryId: 'en_ruiz',
      title: 'Ana Ruiz',
      draft: false,
      excerpt: 'Leads every build.',
      values: { role: 'Architect', location: 'London', senior: true }
    },
    {
      type: 'entry.create',
      collectionId: 'team',
      entryId: 'en_okafor',
      title: 'Ben Okafor',
      draft: false,
      values: { role: 'Engineer', location: 'Leeds' }
    },
    {
      type: 'entry.create',
      collectionId: 'team',
      entryId: 'en_patel',
      title: 'Dev Patel',
      draft: false,
      values: { role: 'Architect', location: '' }
    },
    {
      type: 'entry.create',
      collectionId: 'team',
      entryId: 'en_diaz',
      title: 'Cara Diaz',
      draft: true,
      values: { role: 'Architect', location: 'Bristol' }
    },
    {
      type: 'collection.create',
      collectionId: 'projects',
      kind: 'structured',
      singularName: 'Project',
      route: '/work/',
      pages: { detail: true, archive: true },
      pageSize: 1,
      fields: { client: { type: 'string', label: 'Client' }, completed: { type: 'date', label: 'Completed' } }
    },
    {
      type: 'entry.create',
      collectionId: 'projects',
      entryId: 'en_mill',
      title: 'The Old Mill',
      slug: 'old-mill',
      draft: false,
      publishedAt: '2026-03-01',
      values: { client: 'Hart Family', completed: '2025-11-20' }
    },
    {
      type: 'entry.create',
      collectionId: 'projects',
      entryId: 'en_dock',
      title: 'Dockside Offices',
      slug: 'dockside',
      draft: false,
      publishedAt: '2026-05-01',
      values: { client: 'Northwind Ltd' }
    }
  );
}

/** A Team grid placed on Home, and its node ID. */
function withTeam(s: ProjectState): { s: ProjectState; id: string } {
  const r = applyOperations(s, [{ type: 'node.insert', owner: home(s), parentId: null, componentId: 'team.grid' }]);
  return { s: r.state, id: r.results[0].nodeId as string };
}

/**
 * Foundation's Team grid inside `depth` designs built in the editor, each handing its own people on to the one inside
 * it, the outermost placed on Home: its node ID.
 */
function withWrappedTeam(s: ProjectState, depth: number): { s: ProjectState; id: string } {
  s = structuredClone(withTeam(s).s);
  const team = Object.values(s.components).find((d) => d.owner === 'theme' && d.componentId === 'team.grid')!;
  let inner = team.id;
  for (let i = depth; i >= 1; i--) {
    const def = projectDesign(s, {
      componentId: `project.wrap${i}`,
      name: `Wrap ${i}`,
      properties: { people: structuredClone(team.properties.people) },
      parts: { root: { nodeId: 'root', label: 'Wrap' } },
      build: (b) => b.el('root', 'section', { name: 'Wrap' }, [])
    });
    def.tree!.nodes.inner = { id: 'inner', kind: 'instance', definitionId: inner, props: { people: { $prop: 'people' } } } as InstanceNode;
    (def.tree!.nodes.root as { children: string[] }).children.push('inner');
    inner = def.id;
  }
  const r = applyOperations(s, [{ type: 'node.insert', owner: home(s), parentId: null, definitionId: inner }]);
  return { s: r.state, id: r.results[0].nodeId as string };
}

/**
 * A team design built in the editor, with a heading and a list of people, placed on Home: a placement that can be
 * detached into elements, which Foundation's Team grid (a code component) cannot.
 */
function withTeamDesign(s: ProjectState, parentId: string | null = null): { s: ProjectState; id: string } {
  s = structuredClone(s);
  const def = projectDesign(s, {
    componentId: 'project.team',
    name: 'Team',
    properties: {
      heading: P.str('Heading', 'The people you will work with'),
      people: P.list('People', 'Person', { name: P.str('Name', 'Name'), role: P.str('Role', ''), bio: P.text('Bio', '') }, [
        { name: 'Hannah Wells', role: 'Founder', bio: 'Fifteen years designing homes.' }
      ])
    },
    parts: { root: { nodeId: 'root', label: 'Team' } },
    build: (b) =>
      b.el('root', 'section', { name: 'Team' }, [
        b.text('heading', 'h2', prop('heading'), { name: 'Heading' }),
        b.el('grid', 'ul', { name: 'People' }, [
          b.repeat('members', 'people', [
            b.el('member', 'li', { name: 'Person' }, [
              b.text('name', 'h3', item('name'), { name: 'Name' }),
              b.text('role', 'p', item('role'), { name: 'Role' }),
              b.text('bio', 'p', item('bio'), { name: 'Bio' })
            ])
          ])
        ])
      ])
  });
  const r = applyOperations(s, [{ type: 'node.insert', owner: home(s), parentId, definitionId: def.id }]);
  return { s: r.state, id: r.results[0].nodeId as string };
}

const ARCHITECTS = {
  collectionId: 'team',
  where: [{ field: 'field.role', op: 'eq', value: 'Architect' }],
  sort: [{ field: 'title', direction: 'desc' }],
  limit: 5
};
/** Architects by name, A to Z, at most two: the collection's own order (newest first) would put Dev Patel first. */
const FIRST_TWO = {
  collectionId: 'team',
  where: [{ field: 'field.role', op: 'eq', value: 'Architect' }],
  sort: [{ field: 'title' }],
  limit: 2
};
const PEOPLE = { name: 'title', role: 'field.role', bio: 'field.location' };

describe('a list property connected to a collection', () => {
  it("shows a Team grid's people from the published entries its query finds, in its order, in the exported page", async () => {
    let { s, id } = withTeam(studio());
    s = run(s, {
      type: 'instance.setListSource',
      owner: home(s),
      nodeId: id,
      prop: 'people',
      source: { query: ARCHITECTS, fields: PEOPLE }
    });
    expect(errors(s)).toEqual([]);
    const files = generateProject(publishedState(s));
    const html = await serverHtml(files, 'loops-team-');
    // Architects only, newest-named first by the query's sort; the draft and the engineer are left out.
    expect(html).toContain('Dev Patel');
    expect(html.indexOf('Dev Patel')).toBeLessThan(html.indexOf('Ana Ruiz'));
    expect(html).toContain('London');
    expect(html).not.toContain('Ben Okafor');
    expect(html).not.toContain('Cara Diaz');
    // The sample people the section came with are not shown, and nothing of the editor is in the page.
    expect(html).not.toContain('Hannah Wells');
    expect(html).not.toMatch(/data-so-/);
    expect(files.get(pageFile(s.pages[s.site.homePageId]))).not.toContain('collectionId');
    expect(files.get(pageFile(s.pages[s.site.homePageId]))).not.toContain('$query');
  });

  it("sorts and limits as its query says, against the collection's own order, and leaves drafts out of the unpublished state too", async () => {
    let { s, id } = withTeam(studio());
    // A third architect, so the limit of two leaves one out; the draft architect would sort first by name.
    s = run(
      s,
      { type: 'entry.create', collectionId: 'team', entryId: 'en_zola', title: 'Zoe Zola', draft: false, values: { role: 'Architect' } },
      { type: 'entry.update', collectionId: 'team', entryId: 'en_patel', publishedAt: '2026-09-01' },
      { type: 'instance.setListSource', owner: home(s), nodeId: id, prop: 'people', source: { query: FIRST_TWO, fields: PEOPLE } }
    );
    const html = await serverHtml(generateProject(s), 'loops-sort-');
    expect(html).toContain('Ana Ruiz');
    expect(html).toContain('Dev Patel');
    expect(html.indexOf('Ana Ruiz')).toBeLessThan(html.indexOf('Dev Patel'));
    expect(html).not.toContain('Zoe Zola');
    expect(html).not.toContain('Cara Diaz');
    expect(html).not.toContain('Ben Okafor');
  });

  it("never shows a Services grid's starter copy on cards bound to entries with no excerpt (#5302)", async () => {
    const site = studio();
    const placed = applyOperations(site, [{ type: 'node.insert', owner: home(site), parentId: null, componentId: 'features.grid' }]);
    const id = placed.results[0].nodeId as string;
    const starter = 'Describe what this service includes and who it is for.';
    // The first map switching to "A collection" makes: the title from the entry's, the description left unmapped.
    let s = run(placed.state, {
      type: 'instance.setListSource',
      owner: home(placed.state),
      nodeId: id,
      prop: 'items',
      source: { query: { collectionId: 'projects' }, fields: { title: 'title', link: 'entryLink' } }
    });
    expect(errors(s)).toEqual([]);
    let html = await serverHtml(generateProject(publishedState(s)), 'loops-services-');
    expect(html).toContain('The Old Mill');
    expect(html).toContain('Dockside Offices');
    expect(html).not.toContain(starter);
    // Mapped to the excerpt these entries leave blank, the cards still say nothing in its place.
    s = run(s, {
      type: 'instance.setListSource',
      owner: home(s),
      nodeId: id,
      prop: 'items',
      source: { query: { collectionId: 'projects' }, fields: { title: 'title', description: 'excerpt' } }
    });
    html = await serverHtml(generateProject(publishedState(s)), 'loops-services-excerpt-');
    expect(html).toContain('The Old Mill');
    expect(html).not.toContain(starter);
    // Any text field the author chooses fills it instead.
    s = run(s, {
      type: 'instance.setListSource',
      owner: home(s),
      nodeId: id,
      prop: 'items',
      source: { query: { collectionId: 'projects' }, fields: { description: 'field.client' } }
    });
    html = await serverHtml(generateProject(publishedState(s)), 'loops-services-client-');
    expect(html).toContain('Hart Family');
    expect(html).not.toContain(starter);
    // The title left unmapped is each entry's own, never the starter "Service".
    expect(html).toContain('The Old Mill');
    expect(html).toContain('Dockside Offices');
    expect(html).not.toMatch(/>\s*Service\s*</);
  });

  it('leaves an unmapped item field at its default unless that default is only sample copy (#5302)', () => {
    const s = studio();
    const grid = Object.values(s.components).find((d) => d.owner === 'theme' && d.componentId === 'features.grid')!;
    const schema = grid.properties.items as ListProp;
    expect(schema.fields.description.sampleDefault).toBe(true);
    const projects = s.collections.projects;
    const items = connectedItems(s, schema.fields, { fields: { title: 'title' } }, projects, Object.values(projects.entries));
    expect(items.length).toBeGreaterThan(0);
    for (const it of items) {
      expect(it.description).toBe('');
      // A default ready to publish as it is, an icon, still shows.
      expect(it.icon).toBe(schema.fields.icon.default);
    }
    // Mapped to an excerpt these entries leave blank, it is just as empty.
    const mapped = connectedItems(
      s,
      schema.fields,
      { fields: { title: 'title', description: 'excerpt' } },
      projects,
      Object.values(projects.entries)
    );
    expect(mapped.map((it) => it.description)).toEqual(items.map(() => ''));
    // Rich text sample copy left unmapped is no paragraphs at all.
    const rich = connectedItems(
      s,
      { body: { type: 'richtext', label: 'Body', default: [{ type: 'p', spans: [{ text: 'Say more.' }] }], sampleDefault: true } },
      { fields: {} },
      projects,
      Object.values(projects.entries)
    );
    expect(rich.map((it) => it.body)).toEqual(items.map(() => []));
  });

  it("names a menu's links by their entries' titles when the label is left unmapped, never with no words (#5302)", () => {
    const s = studio();
    const header = Object.values(s.components).find((d) => d.owner === 'theme' && d.componentId === 'shell.header')!;
    const links = header.properties.links as ListProp;
    expect(links.titleField).toBe('label');
    expect(links.fields.label.sampleDefault).toBe(true);
    const projects = s.collections.projects;
    const entries = Object.values(projects.entries);
    const items = connectedItems(s, links.fields, { fields: { link: 'entryLink' } }, projects, entries, links.titleField);
    expect(items.map((it) => it.label)).toEqual(entries.map((e) => e.title));
    expect(items.every((it) => typeof it.label === 'string' && it.label.length > 0)).toBe(true);
    expect(items.some((it) => it.label === links.fields.label.default)).toBe(false);
  });

  it('keeps its own items while connected, and shows them again once disconnected', () => {
    let { s, id } = withTeam(studio());
    const own = (st: ProjectState) => (st.pages[st.site.homePageId].nodes[id] as InstanceNode).props.people as ListItem[];
    const before = own(s);
    s = run(s, {
      type: 'instance.setListSource',
      owner: home(s),
      nodeId: id,
      prop: 'people',
      source: { query: ARCHITECTS, fields: PEOPLE }
    });
    expect(own(s)).toEqual(before);
    s = run(s, { type: 'instance.setListSource', owner: home(s), nodeId: id, prop: 'people', source: null });
    expect((s.pages[s.site.homePageId].nodes[id] as InstanceNode).listSources).toBeUndefined();
    expect(generateProject(publishedState(s)).get(pageFile(s.pages[s.site.homePageId]))).toContain('Hannah Wells');
  });

  it('is written again when an entry it shows changes, even though the same entries are found', () => {
    let { s, id } = withTeam(studio());
    s = run(s, {
      type: 'instance.setListSource',
      owner: home(s),
      nodeId: id,
      prop: 'people',
      source: { query: ARCHITECTS, fields: PEOPLE }
    });
    const cache = new GenerationCache();
    const file = pageFile(s.pages[s.site.homePageId]);
    expect(generateProject(s, {}, cache).get(file)).toContain('London');
    s = run(s, { type: 'entry.update', collectionId: 'team', entryId: 'en_ruiz', values: { location: 'Lisbon' } });
    const again = generateProject(s, {}, cache);
    expect(cache.made).toContain(`page:${s.site.homePageId}#clean`);
    expect(again.get(file)).toContain('Lisbon');
    expect([...again]).toEqual([...generateProject(s)]);
    // An entry the list does not show changes nothing it shows: Home is not made again.
    s = run(s, { type: 'entry.update', collectionId: 'team', entryId: 'en_okafor', values: { location: 'York' } });
    generateProject(s, {}, cache);
    expect(cache.made).not.toContain(`page:${s.site.homePageId}#clean`);
    expect(again.get(file)).not.toContain('Ben Okafor');
    // An entry that starts matching joins the list.
    s = run(s, { type: 'entry.update', collectionId: 'team', entryId: 'en_okafor', values: { role: 'Architect' } });
    expect(generateProject(s, {}, cache).get(file)).toContain('Ben Okafor');
  });

  it('refuses a connection that cannot show: a field items lack, an entry field the collection lacks, a kind that does not fit, an item field left unfilled', () => {
    const { s, id } = withTeam(studio());
    const connect = (fields: Record<string, string>, query: Record<string, unknown> = ARCHITECTS) =>
      refusal(s, { type: 'instance.setListSource', owner: home(s), nodeId: id, prop: 'people', source: { query, fields } });
    expect(connect({ ...PEOPLE, shoe: 'title' })).toMatch(/fills "shoe"/);
    expect(connect({ ...PEOPLE, role: 'field.salary' })).toMatch(/from "field.salary", which entries of Team do not have/);
    // A field an item needs is filled from one every entry has: an excerpt can be empty.
    expect(connect({ ...PEOPLE, name: 'excerpt' })).toMatch(/can be empty/);
    expect(connect({ ...PEOPLE, portrait: 'title' })).toMatch(/cannot fill/);
    expect(connect({ role: 'field.role' })).toMatch(/unfilled/);
    expect(connect(PEOPLE, { collectionId: 'staff' })).toMatch(/does not have/);
    expect(connect(PEOPLE, { collectionId: '$current' })).toMatch(/collection of the page it is on/);
    expect(connect(PEOPLE, { collectionId: 'team', where: [{ field: 'field.salary', op: 'eq', value: 1 }] })).toMatch(
      /filters by "field.salary"/
    );
    expect(connect(PEOPLE, { collectionId: 'team', sort: [{ field: 'field.salary' }] })).toMatch(/sorts by "field.salary"/);
    // A link to an entry's page is the row's, not a value a query sorts by.
    expect(connect(PEOPLE, { collectionId: 'team', sort: [{ field: 'entryLink' }] })).toMatch(/sorts by "entryLink"/);
  });

  it('refuses a change elsewhere that would break it: the collection removed, a field it shows retyped', () => {
    let { s, id } = withTeam(studio());
    s = run(s, {
      type: 'instance.setListSource',
      owner: home(s),
      nodeId: id,
      prop: 'people',
      source: { query: ARCHITECTS, fields: PEOPLE }
    });
    expect(refusal(s, { type: 'collection.remove', collectionId: 'team' })).toMatch(/does not have/);
    // Location (shown as each bio) turned into a yes/no, its values cleared first so the entries allow it.
    s = run(
      s,
      ...['en_ruiz', 'en_okafor', 'en_patel', 'en_diaz'].map((entryId): EditOperation => ({
        type: 'entry.update',
        collectionId: 'team',
        entryId,
        values: { location: null }
      }))
    );
    expect(
      refusal(s, {
        type: 'collection.update',
        collectionId: 'team',
        fields: {
          role: { type: 'string', label: 'Role' },
          location: { type: 'boolean', label: 'Location' },
          senior: { type: 'boolean', label: 'Senior' }
        }
      })
    ).toMatch(/fills “Bio” of “People”, but "Location" \(yes\/no\) cannot fill "Bio"/);
    // Disconnected first, the collection can go.
    s = run(
      s,
      { type: 'instance.setListSource', owner: home(s), nodeId: id, prop: 'people', source: null },
      { type: 'collection.remove', collectionId: 'team' }
    );
    expect(s.collections.team).toBeUndefined();
  });

  it("reports a connection broken by hand, and the site shows the placement's own items meanwhile", () => {
    let { s, id } = withTeam(studio());
    s = structuredClone(s);
    (s.pages[s.site.homePageId].nodes[id] as InstanceNode).listSources = {
      people: { query: { collectionId: 'team' }, fields: { name: 'field.nickname' } }
    };
    expect(errors(s).map((d) => d.code)).toContain('COLLECTION_SOURCE');
  });
});

/** A collection loop on Home: a container whose loop over `query` shows each entry's title, client and link. */
function withLoop(
  s: ProjectState,
  query: Record<string, unknown>,
  owner: OwnerRef = home(s)
): { s: ProjectState; loop: string; title: string; client: string; link: string } {
  const box = applyOperations(s, [{ type: 'node.insert', owner, parentId: null, primitive: 'container' }]);
  s = box.state;
  const parentId = box.results[0].nodeId as string;
  const loopR = applyOperations(s, [{ type: 'node.insert', owner, parentId, primitive: 'repeat', query }]);
  s = loopR.state;
  const loop = loopR.results[0].nodeId as string;
  const ins = applyOperations(s, [
    { type: 'node.insert', owner, parentId: loop, primitive: 'heading', text: 'Title' },
    { type: 'node.insert', owner, parentId: loop, primitive: 'paragraph', text: 'Client' },
    { type: 'node.insert', owner, parentId: loop, primitive: 'button', text: 'View' }
  ]);
  s = ins.state;
  const [title, client, link] = ins.results.map((r) => r.nodeId as string);
  s = run(
    s,
    { type: 'node.setBinding', owner, nodeId: title, field: 'text', binding: { $item: 'title' } },
    { type: 'node.setBinding', owner, nodeId: client, field: 'text', binding: { $item: 'field.client' } },
    { type: 'node.setBinding', owner, nodeId: client, field: 'when', binding: { $item: 'field.client' } },
    { type: 'node.setBinding', owner, nodeId: link, field: 'link', binding: { $item: 'entryLink' } }
  );
  return { s, loop, title, client, link };
}

describe('collection loops', () => {
  it('can hide a group of optional values per row, and a page container around an empty loop', async () => {
    const { s, client, loop } = withLoop(studio(), { collectionId: 'projects' });
    const owner = home(s);
    const wrapper = applyOperations(s, [{ type: 'node.wrap', owner, nodeIds: [client], primitive: 'stack' }]);
    const group = wrapper.results[0].nodeId as string;
    const parent = Object.values(s.pages[owner.id].nodes).find((n) => n.kind === 'element' && n.children.includes(loop))!;
    const collapsed = run(
      wrapper.state,
      { type: 'node.setContent', owner, nodeId: group, field: 'collapseEmpty', value: true },
      { type: 'node.setContent', owner, nodeId: group, field: 'tag', value: 'aside' },
      { type: 'node.setContent', owner, nodeId: parent.id, field: 'collapseEmpty', value: true },
      { type: 'node.setContent', owner, nodeId: parent.id, field: 'ariaLabel', value: 'All project cards' }
    );
    delete collapsed.collections.projects.entries.en_dock.values!.client;
    const nested = applyOperations(collapsed, [{ type: 'node.wrap', owner, nodeIds: [client], primitive: 'stack' }]);
    expect(nested.state.pages[owner.id].nodes[nested.results[0].nodeId as string]).toMatchObject({ collapseEmpty: true });
    const html = await serverHtml(generateProject(publishedState(nested.state)), 'loops-hidden-group-');
    expect(html).toContain('All project cards');
    expect(html.match(/<aside\b/g)).toHaveLength(1);
    expect(html).toContain('Hart Family');
    collapsed.collections.projects.entries = {};
    const empty = await serverHtml(generateProject(publishedState(collapsed)), 'loops-hidden-outer-');
    expect(empty).not.toContain('All project cards');
  });

  it("shows each entry a page's loop finds with its own fields and a link to its page, in plain markup", async () => {
    const { s } = withLoop(studio(), { collectionId: 'projects', sort: [{ field: 'publishedAt', direction: 'asc' }] });
    expect(errors(s)).toEqual([]);
    const files = generateProject(publishedState(s));
    const html = await serverHtml(files, 'loops-page-');
    expect(html.indexOf('The Old Mill')).toBeGreaterThan(-1);
    expect(html.indexOf('The Old Mill')).toBeLessThan(html.indexOf('Dockside Offices'));
    expect(html).toContain('Hart Family');
    expect(html).toContain('href="/work/old-mill/"');
    expect(html).toContain('href="/work/dockside/"');
    expect(html).not.toMatch(/data-so-/);
  });

  it("decides each row's conditions by its own entry", async () => {
    const { s } = withLoop(studio(), { collectionId: 'projects' });
    const html = await serverHtml(generateProject(publishedState(s)), 'loops-when-');
    // Dockside has a client; neither leaves an empty paragraph behind for a client it lacks.
    const s2 = run(s, { type: 'entry.update', collectionId: 'projects', entryId: 'en_dock', values: { client: null } });
    const html2 = await serverHtml(generateProject(publishedState(s2)), 'loops-when2-');
    expect(html).toContain('Northwind Ltd');
    expect(html2).not.toContain('Northwind Ltd');
    expect(html2).toContain('Hart Family');
    expect((html2.match(/<p/g) ?? []).length).toBe((html.match(/<p/g) ?? []).length - 1);
  });

  it('shows a number a row gives as zero, and leaves out one left at its default of zero (#2227)', async () => {
    let { s, client } = withLoop(studio(), { collectionId: 'projects', sort: [{ field: 'publishedAt', direction: 'asc' }] });
    const fields = {
      ...structuredClone(s.collections.projects.settings.fields),
      seats: { type: 'number', label: 'Open seats', default: 0 }
    };
    s = run(
      s,
      { type: 'collection.update', collectionId: 'projects', fields } as unknown as EditOperation,
      { type: 'entry.update', collectionId: 'projects', entryId: 'en_mill', values: { seats: 0 } },
      { type: 'node.setBinding', owner: home(s), nodeId: client, field: 'text', binding: { $item: 'field.seats' } },
      { type: 'node.setBinding', owner: home(s), nodeId: client, field: 'when', binding: { $item: 'field.seats' } }
    );
    expect(errors(s)).toEqual([]);
    const paragraphs = (html: string) => [...html.matchAll(/<p[^>]*>([^<]*)<\/p>/g)].map((m) => m[1]);
    // The Old Mill is sold out; Dockside never said, and shows no paragraph for it.
    const html = await serverHtml(generateProject(publishedState(s)), 'loops-zero-');
    expect(html).toContain('Dockside Offices');
    expect(paragraphs(html).filter((t) => t === '0')).toHaveLength(1);
    const unset = run(s, { type: 'entry.update', collectionId: 'projects', entryId: 'en_mill', values: { seats: null } });
    expect(paragraphs(await serverHtml(generateProject(publishedState(unset)), 'loops-zero2-')).filter((t) => t === '0')).toHaveLength(0);
  });

  it('marks each row in the editor preview, so an element of any row selects the element of the loop', () => {
    const { s, title } = withLoop(studio(), { collectionId: 'projects' });
    const dev = generateProject(s, { instrument: true }).get(pageFile(s.pages[s.site.homePageId]))!;
    expect(dev).toMatch(new RegExp(`data-so-node="${title}" data-so-items=\\{`));
  });

  it('refuses an element of a loop reading a field the collection lacks, or a date as a <time> that is none', () => {
    const { s, title, client } = withLoop(studio(), { collectionId: 'projects' });
    expect(
      refusal(s, { type: 'node.setBinding', owner: home(s), nodeId: title, field: 'text', binding: { $item: 'field.budget' } })
    ).toMatch(/no field "field.budget"/);
    expect(
      refusal(s, { type: 'node.setBinding', owner: home(s), nodeId: client, field: 'datetime', binding: { $item: 'field.client' } })
    ).toMatch(/not a date/);
    // A date field states its date.
    const ok = run(s, {
      type: 'node.setBinding',
      owner: home(s),
      nodeId: client,
      field: 'datetime',
      binding: { $item: 'field.completed' }
    });
    expect(errors(ok)).toEqual([]);
  });

  it('refuses a loop inside a list, a query the page cannot have, and a field outside every loop', () => {
    const { s, loop } = withLoop(studio(), { collectionId: 'projects' });
    expect(
      refusal(s, { type: 'node.insert', owner: home(s), parentId: loop, primitive: 'repeat', query: { collectionId: 'team' } })
    ).toMatch(/another list/);
    expect(
      refusal(s, { type: 'node.setRepeatSource', owner: home(s), nodeId: loop, source: { $query: { collectionId: '$current' } } })
    ).toMatch(/collection of the page it is on/);
    expect(refusal(s, { type: 'node.setRepeatSource', owner: home(s), nodeId: loop, source: { $archive: true } })).toMatch(
      /archive layout/
    );
    expect(refusal(s, { type: 'collection.remove', collectionId: 'projects' })).toMatch(
      /collection “projects”, which the project does not have/
    );
  });

  it("in a collection's layout, lists the collection's other entries", async () => {
    let s = studio();
    const owner: OwnerRef = { kind: 'template', id: 'projects' };
    ({ s } = withLoop(s, { collectionId: '$current', excludeCurrent: true }, owner));
    expect(errors(s)).toEqual([]);
    const files = generateProject(publishedState(s));
    const mill = files.get('src/routes/work/old-mill/+page.svelte')!;
    const dock = files.get('src/routes/work/dockside/+page.svelte')!;
    expect(mill).toContain('"id":"en_dock"');
    expect(mill).not.toContain('"id":"en_mill"');
    expect(dock).toContain('"id":"en_mill"');
    expect(dock).not.toContain('"id":"en_dock"');
  });

  it("in a component's design, writes the rows into the component's own file", () => {
    let s = studio();
    const made = applyOperations(s, [{ type: 'component.create', name: 'Project list', category: 'content' } as EditOperation]);
    s = made.state;
    const defId = made.results[0].definitionId as string;
    const owner: OwnerRef = { kind: 'component', id: defId };
    const root = s.components[defId].tree!.rootIds[0];
    const loopR = applyOperations(s, [
      { type: 'node.insert', owner, parentId: root, primitive: 'repeat', query: { collectionId: 'projects' } }
    ]);
    s = loopR.state;
    const loop = loopR.results[0].nodeId as string;
    const t = applyOperations(s, [{ type: 'node.insert', owner, parentId: loop, primitive: 'paragraph', text: 'x' }]);
    s = run(t.state, { type: 'node.setBinding', owner, nodeId: t.results[0].nodeId as string, field: 'text', binding: { $item: 'title' } });
    expect(errors(s)).toEqual([]);
    const file = generateProject(publishedState(s)).get(defFile(s.components[defId]))!;
    expect(file).toContain('Dockside Offices');
    expect(file).toContain('The Old Mill');
    // A design shown on every page cannot read "the collection of the page it is on".
    expect(refusal(s, { type: 'node.setRepeatSource', owner, nodeId: loop, source: { $query: { collectionId: '$current' } } })).toMatch(
      /component's design/
    );
  });
});

describe("a collection's archive layout", () => {
  it('hides the starter Facts list only on cards with no facts and lets the editor toggle it', async () => {
    const s = run(studio(), { type: 'collection.update', collectionId: 'projects', archiveTemplate: 'start', pageSize: 10 });
    delete s.collections.projects.entries.en_dock.values!.client;
    const owner: OwnerRef = { kind: 'archive', id: 'projects' };
    const facts = Object.values(s.collections.projects.settings.archiveTemplate!.nodes).find((n) => n.kind === 'element' && n.tag === 'dl');
    if (facts?.kind !== 'element') throw new Error('Expected a starter list of facts');
    expect(facts.collapseEmpty).toBe(true);
    const count = async (state: ProjectState, label: string) => {
      const html = await serverHtml(generateProject(publishedState(state)), label, 'src/routes/work/+page.svelte');
      expect(html).toContain('Dockside Offices');
      expect(html).toContain('Hart Family');
      return html.match(/<dl\b/g)?.length;
    };
    expect(await count(s, 'archive-optional-')).toBe(1);
    const toggle = (value: boolean): EditOperation => ({ type: 'node.setContent', owner, nodeId: facts.id, field: 'collapseEmpty', value });
    const off = run(s, toggle(false));
    expect(await count(off, 'archive-always-')).toBe(2);
    const on = run(off, toggle(true));
    expect(await count(on, 'archive-restored-')).toBe(1);
    expect(refusal(on, { type: 'node.wrap', owner, nodeIds: [facts.children[0]], primitive: 'stack' })).toMatch(/description list/);
  });

  it('shows each archive page its own entries through the layout, keeping the heading and page links', async () => {
    let s = studio();
    s = run(s, { type: 'collection.update', collectionId: 'projects', archiveTemplate: 'start' });
    const layout = s.collections.projects.settings.archiveTemplate!;
    const loop = Object.values(layout.nodes).find((n) => n.kind === 'repeat') as RepeatNode;
    expect(loop.list).toEqual({ $archive: true });
    expect(errors(s)).toEqual([]);
    const files = generateProject(publishedState(s));
    // One entry a page, newest first: Dockside on the first, the Old Mill on the second.
    const first = files.get(archiveFile('/work/'))!;
    const second = files.get(archiveFile('/work/page/2/'))!;
    expect(first).toContain('Dockside Offices');
    expect(first).not.toContain('The Old Mill');
    expect(second).toContain('The Old Mill');
    expect(first).toContain('so-archive__pages');
    expect(first).not.toContain('so-archive__card');
    const html = await serverHtml(files, 'loops-archive-', 'src/routes/work/+page.svelte');
    expect(html).toContain('href="/work/dockside/"');
    expect(html).not.toMatch(/data-so-/);
    // Without a layout of its own, the ready-made cards again.
    s = run(s, { type: 'collection.update', collectionId: 'projects', archiveTemplate: null });
    expect(generateProject(publishedState(s)).get(archiveFile('/work/'))).toContain('so-archive__card');
  });

  it("is edited like a page's: an element added to its loop shows a field of each entry", async () => {
    let s = run(studio(), { type: 'collection.update', collectionId: 'projects', archiveTemplate: 'start' });
    const owner: OwnerRef = { kind: 'archive', id: 'projects' };
    const loop = Object.values(s.collections.projects.settings.archiveTemplate!.nodes).find((n) => n.kind === 'repeat')!;
    const card = (loop as RepeatNode).children[0];
    const r = applyOperations(s, [{ type: 'node.insert', owner, parentId: card, primitive: 'paragraph', text: 'Client' }]);
    s = run(r.state, {
      type: 'node.setBinding',
      owner,
      nodeId: r.results[0].nodeId as string,
      field: 'text',
      binding: { $item: 'field.client' }
    });
    expect(errors(s)).toEqual([]);
    const html = await serverHtml(generateProject(publishedState(s)), 'loops-archive-edit-', 'src/routes/work/+page.svelte');
    expect(html).toContain('Northwind Ltd');
    // Only an archive layout repeats the archive page's entries.
    expect(refusal(s, { type: 'node.insert', owner: home(s), parentId: null, primitive: 'repeat', archive: true })).toMatch(
      /archive layout/
    );
  });
});

describe('the editor', () => {
  it("inserts a collection list on a page as one change: a Stack whose loop shows each entry's title", async () => {
    const s0 = studio();
    const { insertOps } = await import('@shared/insert-at');
    const ops = insertOps({ owner: home(s0), parentId: null, index: 0 }, { primitive: 'stack', loop: 'projects' }, 'element');
    const s = applyOperations(s0, ops).state;
    expect(errors(s)).toEqual([]);
    const loop = Object.values(s.pages[s.site.homePageId].nodes).find((n) => n.kind === 'repeat') as RepeatNode;
    expect(loop.list).toEqual({ $query: { collectionId: 'projects' } });
    const html = await serverHtml(generateProject(publishedState(s)), 'loops-insert-');
    expect(html).toContain('Dockside Offices');
  });

  it("shows a collection's index layout on its index, and leaves it when the layout goes", async () => {
    const { keepTemplateValid, shownView, templateOwner } = await import('@shared/template-view');
    let s = run(studio(), { type: 'collection.update', collectionId: 'projects', archiveTemplate: 'start' });
    const mode = { collectionId: 'projects', entryId: null, archive: true as const };
    expect(templateOwner(mode)).toEqual({ kind: 'archive', id: 'projects' });
    expect(shownView(s, s.site.homePageId, mode)?.route).toBe('/work/');
    expect(keepTemplateValid(s, mode)).toBe(mode);
    s = run(s, { type: 'collection.update', collectionId: 'projects', archiveTemplate: null });
    expect(keepTemplateValid(s, mode)).toBeNull();
  });
});

describe('detaching', () => {
  it('refuses to detach a section that shows a collection, which would freeze it to its own items', () => {
    let { s, id } = withTeam(studio());
    s = run(s, {
      type: 'instance.setListSource',
      owner: home(s),
      nodeId: id,
      prop: 'people',
      source: { query: ARCHITECTS, fields: PEOPLE }
    });
    expect(refusal(s, { type: 'component.detachInstance', owner: home(s), nodeId: id } as EditOperation)).toMatch(/cannot be detached/);
  });
});

describe('review regressions', () => {
  it('generates a page with a collection loop through the generation cache, in both modes, as a full run does', () => {
    let { s } = withLoop(studio(), { collectionId: 'projects' });
    const cache = new GenerationCache();
    for (const opts of [{}, { instrument: true }]) expect([...generateProject(s, opts, cache)]).toEqual([...generateProject(s, opts)]);
    s = run(s, { type: 'entry.update', collectionId: 'projects', entryId: 'en_mill', values: { client: 'Fernhill Yoga' } });
    for (const opts of [{}, { instrument: true }]) {
      const files = generateProject(s, opts, cache);
      expect([...files]).toEqual([...generateProject(s, opts)]);
      expect(files.get(pageFile(s.pages[s.site.homePageId]))).toContain('Fernhill Yoga');
    }
  });

  it("keeps a design's own conditions inside its collection loop: a property still decides what each row shows", async () => {
    let s = studio();
    const made = applyOperations(s, [{ type: 'component.create', name: 'Project list' } as EditOperation]);
    s = made.state;
    const defId = made.results[0].definitionId as string;
    const owner: OwnerRef = { kind: 'component', id: defId };
    const root = s.components[defId].tree!.rootIds[0];
    s = run(s, {
      type: 'component.setPropSchema',
      definitionId: defId,
      prop: 'showClient',
      schema: { type: 'boolean', label: 'Show client', default: true }
    } as EditOperation);
    const loop = applyOperations(s, [
      { type: 'node.insert', owner, parentId: root, primitive: 'repeat', query: { collectionId: 'projects' } }
    ]);
    s = loop.state;
    const p = applyOperations(s, [
      { type: 'node.insert', owner, parentId: loop.results[0].nodeId as string, primitive: 'paragraph', text: 'x' }
    ]);
    const para = p.results[0].nodeId as string;
    s = run(
      p.state,
      { type: 'node.setBinding', owner, nodeId: para, field: 'text', binding: { $item: 'field.client' } },
      { type: 'node.setBinding', owner, nodeId: para, field: 'when', binding: { $prop: 'showClient' } }
    );
    expect(errors(s)).toEqual([]);
    const placed = applyOperations(s, [
      { type: 'node.insert', owner: home(s), parentId: null, index: 0, definitionId: defId, props: { showClient: false } }
    ]);
    s = placed.state;
    const off = await serverHtml(generateProject(publishedState(s)), 'loops-design-off-');
    expect(off).not.toContain('Hart Family');
    s = run(s, { type: 'instance.setProp', owner: home(s), nodeId: placed.results[0].nodeId as string, prop: 'showClient', value: true });
    const on = await serverHtml(generateProject(publishedState(s)), 'loops-design-on-');
    expect(on).toContain('Hart Family');
    expect(on).not.toMatch(/data-so-/);
    // A design showing a collection is never frozen into code.
    expect(
      refusal(s, { type: 'component.convertToCode', owner: home(s), nodeId: placed.results[0].nodeId as string } as EditOperation)
    ).toMatch(/collection's entries/);
  });

  it("keys the site's rows by place in the loop, not by editor node", () => {
    const { s, title } = withLoop(studio(), { collectionId: 'projects' });
    const clean = generateProject(publishedState(s)).get(pageFile(s.pages[s.site.homePageId]))!;
    expect(clean).not.toContain(`${title}|`);
    expect(clean).toMatch(/"f0":/);
  });

  it('refuses to detach a section a loop repeats while it shows each entry', () => {
    const { s: looped, loop } = withLoop(studio(), { collectionId: 'projects' });
    const { s, id: grid } = withTeamDesign(looped, loop);
    const bound = run(s, {
      type: 'node.setBinding',
      owner: home(s),
      nodeId: grid,
      field: 'prop',
      prop: 'heading',
      binding: { $item: 'title' }
    });
    expect(refusal(bound, { type: 'component.detachInstance', owner: home(s), nodeId: grid } as EditOperation)).toMatch(
      /each entry’s fields/
    );
  });

  it('refuses to detach a placement repeated by a loop that shows each entry, and detaches once disconnected', () => {
    let { s, id } = withTeamDesign(studio());
    s = run(s, {
      type: 'instance.setListSource',
      owner: home(s),
      nodeId: id,
      prop: 'people',
      source: { query: ARCHITECTS, fields: PEOPLE }
    });
    s = run(s, { type: 'instance.setListSource', owner: home(s), nodeId: id, prop: 'people', source: null });
    const after = run(s, { type: 'component.detachInstance', owner: home(s), nodeId: id } as EditOperation);
    expect(after.pages[after.site.homePageId].nodes[id]).toBeUndefined();
  });

  it("refuses removing a grouping's term a loop filters by, and leaves a project's existing problem alone when the collection is renamed", () => {
    let s = run(studio(), {
      type: 'collection.update',
      collectionId: 'projects',
      taxonomies: { sectors: { label: 'Sectors', terms: { homes: { label: 'Homes' }, offices: { label: 'Offices' } } } }
    });
    ({ s } = withLoop(s, { collectionId: 'projects', where: [{ field: 'terms.sectors', op: 'eq', value: 'homes' }] }));
    expect(
      refusal(s, { type: 'collection.removeTerm', collectionId: 'projects', taxonomyId: 'sectors', termId: 'homes' } as EditOperation)
    ).toMatch(/term of “Sectors”/);
    // A loop element reading a field the collection lacks (a hand edit) is reported, and renaming the collection,
    // which changes how the problem is worded, is not refused for it.
    const broken = structuredClone(s);
    const text = Object.values(broken.pages[broken.site.homePageId].nodes).find(
      (n) => n.kind === 'text' && (n as { text?: unknown }).text && typeof (n as { text?: unknown }).text === 'object'
    )!;
    (text as unknown as { text: unknown }).text = { $item: 'field.gone' };
    expect(errors(broken).map((d) => d.code)).toContain('COLLECTION_SOURCE');
    expect(run(broken, { type: 'collection.update', collectionId: 'projects', name: 'Work' }).collections.projects.settings.name).toBe(
      'Work'
    );
  });

  it('connects a list that fills itself from posts, which then shows the collection instead', async () => {
    let s = studio();
    const r = applyOperations(s, [{ type: 'node.insert', owner: home(s), parentId: null, index: 0, componentId: 'blog.posts' }]);
    s = r.state;
    const id = r.results[0].nodeId as string;
    // Only the projects for one client: the feed it fills itself with would list them all.
    s = run(s, {
      type: 'instance.setListSource',
      owner: home(s),
      nodeId: id,
      prop: 'items',
      source: {
        query: { collectionId: 'projects', where: [{ field: 'field.client', op: 'eq', value: 'Hart Family' }] },
        fields: { title: 'title', pageLink: 'entryLink' }
      }
    });
    expect(errors(s)).toEqual([]);
    const html = await serverHtml(generateProject(publishedState(s)), 'loops-feed-');
    expect(html).toContain('The Old Mill');
    expect(html).toContain('href="/work/old-mill/"');
    expect(html).not.toContain('Dockside Offices');
  });

  it('refuses a guest binding a form destination to each entry of a loop', async () => {
    const { checkEditBatch } = await import('@shared/live/capabilities');
    const op = {
      type: 'node.setBinding',
      owner: { kind: 'page', id: 'p' },
      nodeId: 'n_abcd',
      field: 'prop',
      prop: 'endpoint',
      binding: { $item: 'title' }
    };
    expect(checkEditBatch('collaborator', { operations: [op] })).toMatchObject({ ok: false });
  });

  it('gives an archive layout given whole fresh node IDs, so it shares no node with the page it was copied from', () => {
    const s0 = studio();
    const page = s0.pages[s0.site.homePageId];
    const s = run(s0, {
      type: 'collection.update',
      collectionId: 'projects',
      archiveTemplate: { rootIds: page.rootIds, nodes: page.nodes as Record<string, unknown> }
    });
    const layout = s.collections.projects.settings.archiveTemplate!;
    expect(Object.keys(layout.nodes).length).toBe(Object.keys(page.nodes).length);
    expect(Object.keys(layout.nodes).some((id) => Object.hasOwn(page.nodes, id))).toBe(false);
    expect(
      refusal(s0, {
        type: 'collection.update',
        collectionId: 'projects',
        archiveTemplate: { rootIds: ['x'], nodes: { x: { id: 'x', kind: 'slot', slot: 'a' } } }
      })
    ).toMatch(/not one it can hold/);
    expect(
      refusal(s0, {
        type: 'collection.update',
        collectionId: 'projects',
        archiveTemplate: {
          rootIds: ['x'],
          nodes: { x: { id: 'x', kind: 'element', tag: 'div', children: ['y', 'y'] }, y: { id: 'y', kind: 'text', tag: 'p', text: 'Hi' } }
        }
      })
    ).toMatch(/twice/);
    // A layout whose IDs are its own keeps them, so the same batch can go on to edit its nodes.
    const own = run(
      s0,
      {
        type: 'collection.update',
        collectionId: 'projects',
        archiveTemplate: { rootIds: ['n_arch1'], nodes: { n_arch1: { id: 'n_arch1', kind: 'element', tag: 'section', children: [] } } }
      },
      { type: 'node.rename', owner: { kind: 'archive', id: 'projects' }, nodeId: 'n_arch1', name: 'Entries' }
    );
    expect(own.collections.projects.settings.archiveTemplate!.nodes.n_arch1.name).toBe('Entries');
  });
});

describe('last review regressions', () => {
  it("never lets a form inside a loop send to an entry's field", () => {
    const { s, loop } = withLoop(studio(), { collectionId: 'projects' });
    const r = applyOperations(s, [{ type: 'node.insert', owner: home(s), parentId: loop, componentId: 'contact.form' }]);
    const form = r.results[0].nodeId as string;
    expect(
      refusal(r.state, {
        type: 'node.setBinding',
        owner: home(s),
        nodeId: form,
        field: 'prop',
        prop: 'endpoint',
        binding: { $item: 'field.client' }
      })
    ).toMatch(/destination/);
  });

  it('refuses filling a required text field from a number, which can show as nothing', () => {
    const { s, id } = withTeam(studio());
    const r = applyOperations(s, [
      {
        type: 'collection.update',
        collectionId: 'team',
        fields: {
          role: { type: 'string', label: 'Role' },
          location: { type: 'string', label: 'Location' },
          senior: { type: 'boolean', label: 'Senior' },
          years: { type: 'number', label: 'Years' }
        }
      }
    ]);
    expect(
      refusal(r.state, {
        type: 'instance.setListSource',
        owner: home(s),
        nodeId: id,
        prop: 'people',
        source: { query: { collectionId: 'team' }, fields: { name: 'field.years' } }
      })
    ).toMatch(/can show as nothing/);
  });

  it('fills a required rich text field from text every entry has, and refuses text one may leave empty (#2178)', async () => {
    const { s } = withTeam(studio());
    const r = applyOperations(s, [
      {
        type: 'collection.update',
        collectionId: 'team',
        fields: {
          role: { type: 'string', label: 'Role' },
          location: { type: 'string', label: 'Location' },
          senior: { type: 'boolean', label: 'Senior' }
        }
      },
      { type: 'node.insert', owner: home(s), parentId: null, componentId: 'faq.list' }
    ] as EditOperation[]);
    const nodeId = r.results[1].nodeId as string;
    const source = (answer: string): EditOperation =>
      ({
        type: 'instance.setListSource',
        owner: home(s),
        nodeId,
        prop: 'items',
        source: { query: { collectionId: 'team' }, fields: { question: 'title', answer } }
      }) as EditOperation;
    expect(refusal(r.state, source('field.role'))).toMatch(/“Content” is required, but “Role” can be empty/);
    const role = applyOperations(r.state, [
      {
        type: 'collection.update',
        collectionId: 'team',
        fields: {
          role: { type: 'string', label: 'Role', required: true, default: 'Member' },
          location: { type: 'string', label: 'Location' },
          senior: { type: 'boolean', label: 'Senior' }
        }
      }
    ] as EditOperation[]).state;
    const shown = applyOperations(role, [source('field.role')]).state;
    expect(validateState(shown).filter((d) => d.severity === 'error')).toEqual([]);
    const html = await serverHtml(generateProject(publishedState(shown)), 'collection-loops-faq-', 'src/routes/+page.svelte');
    const drawers = [...html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<details[\s\S]*?<\/details>/g)].map((m) => m[0]);
    const ana = drawers.find((d) => d.includes('Ana Ruiz'))!;
    expect(ana.slice(ana.indexOf('</summary>'))).toMatch(/<p[^>]*>Architect<\/p>/);
  });

  it('refuses an archive layout given whole whose list repeats nothing', () => {
    const s = studio();
    expect(
      refusal(s, {
        type: 'collection.update',
        collectionId: 'projects',
        archiveTemplate: { rootIds: ['r1'], nodes: { r1: { id: 'r1', kind: 'repeat', children: [] } } }
      })
    ).toMatch(/repeats nothing/);
  });

  it('counts a connected list as rows Find cannot replace in place', async () => {
    let { s, id } = withTeamDesign(studio());
    s = run(s, {
      type: 'instance.setListSource',
      owner: home(s),
      nodeId: id,
      prop: 'people',
      source: { query: ARCHITECTS, fields: PEOPLE }
    });
    const { renderedContent } = await import('@generator/checks');
    const rows = renderedContent(s, s.pages[s.site.homePageId]).filter((t) => t.value === 'Ana Ruiz');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((t) => t.computed)).toBe(true);
  });

  it('counts a connected list in the shipped theme’s Team grid as rows Find cannot replace in place', async () => {
    let { s, id } = withTeam(studio());
    s = run(s, {
      type: 'instance.setListSource',
      owner: home(s),
      nodeId: id,
      prop: 'people',
      source: { query: ARCHITECTS, fields: PEOPLE }
    });
    const { renderedContent } = await import('@generator/checks');
    const rows = renderedContent(s, s.pages[s.site.homePageId]).filter((t) => t.value === 'Ana Ruiz');
    expect(rows.length).toBeGreaterThan(0);
    // An entry's row is no item of the placement's own list (#1341).
    expect(rows.every((t) => t.computed && !t.source)).toBe(true);
    // The Team grid's own words are its placement's (#1341); the collection's names are found and changed in the
    // collection alone, never as a locked match on the page showing them (#5299).
    const { findContent } = await import('@shared/find-content');
    const found = findContent(s, 'Ana Ruiz');
    expect(found.length).toBeGreaterThan(0);
    expect(found.filter((m) => !m.field.entry)).toEqual([]);
  });

  it('counts the shipped Team grid’s rows as the collection’s however many designs hand the connected list down', async () => {
    const { renderedContent } = await import('@generator/checks');
    for (const depth of [1, 2]) {
      let { s, id } = withWrappedTeam(studio(), depth);
      s = run(s, {
        type: 'instance.setListSource',
        owner: home(s),
        nodeId: id,
        prop: 'people',
        source: { query: ARCHITECTS, fields: PEOPLE }
      });
      const rows = renderedContent(s, s.pages[s.site.homePageId]).filter((t) => t.value === 'Ana Ruiz');
      expect(rows.length, `${depth} designs`).toBeGreaterThan(0);
      expect(
        rows.every((t) => t.computed && !t.source),
        `${depth} designs`
      ).toBe(true);
    }
  });
});

describe('an empty-state message (#2870)', () => {
  /** Only Cara Diaz, a draft, is in Bristol: nothing published matches until she is. */
  const BRISTOL = { collectionId: 'team', where: [{ field: 'field.location', op: 'eq' as const, value: 'Bristol' }] };
  const NO_CLIENT = { collectionId: 'projects', where: [{ field: 'field.client', op: 'eq' as const, value: 'Nobody' }] };
  const publishCara = (s: ProjectState) =>
    run(s, { type: 'entry.update', collectionId: 'team', entryId: 'en_diaz', draft: false } as EditOperation);

  it("shows a connected Team grid's message after it, in the site's container, while its query finds no published entry, and drops it once one is", async () => {
    let { s, id } = withTeam(studio());
    s = run(s, {
      type: 'instance.setListSource',
      owner: home(s),
      nodeId: id,
      prop: 'people',
      source: { query: BRISTOL, fields: PEOPLE, empty: '  Nobody in <Bristol> {yet}.  ' }
    });
    expect(errors(s)).toEqual([]);
    // Kept trimmed, beside the query and never part of it.
    expect((s.pages[s.site.homePageId].nodes[id] as InstanceNode).listSources!.people).toEqual({
      query: BRISTOL,
      fields: PEOPLE,
      empty: 'Nobody in <Bristol> {yet}.'
    });
    const html = await serverHtml(generateProject(publishedState(s)), 'empty-team-');
    // Text, never markup or a Svelte expression, after the section and not inside it.
    // Just after the Team grid's own section, never inside it.
    expect(html).toMatch(
      /<\/section>(\s|<!--[^>]*-->)*<div class="so-container"><p class="so-collection-empty">Nobody in &lt;Bristol(>|&gt;) \{yet\}\.<\/p><\/div>/
    );
    // The site's stylesheet has its rule though no loop on the site has a message.
    expect(generateProject(publishedState(s)).get(`${STYLES_DIR}/components.css`)).toContain(':where(.so-collection-empty)');
    expect(html).not.toContain('Cara Diaz');
    const html2 = await serverHtml(generateProject(publishedState(publishCara(s))), 'empty-team2-');
    expect(html2).toContain('Cara Diaz');
    expect(html2).not.toContain('so-collection-empty');
    expect(html2).not.toContain('Nobody in');
  });

  it('shows nothing extra while the message is left blank, as before, and keeps none', async () => {
    let { s, id } = withTeam(studio());
    s = run(s, {
      type: 'instance.setListSource',
      owner: home(s),
      nodeId: id,
      prop: 'people',
      source: { query: BRISTOL, fields: PEOPLE, empty: '   ' }
    });
    expect((s.pages[s.site.homePageId].nodes[id] as InstanceNode).listSources!.people).not.toHaveProperty('empty');
    const html = await serverHtml(generateProject(publishedState(s)), 'empty-blank-');
    expect(html).not.toContain('so-collection-empty');
  });

  it("shows a loop's message in its rows' place while its query finds nothing, and only then", async () => {
    let { s, loop } = withLoop(studio(), NO_CLIENT);
    s = run(s, {
      type: 'node.setRepeatSource',
      owner: home(s),
      nodeId: loop,
      source: { $query: NO_CLIENT, empty: 'No projects for this client yet.' }
    });
    expect(errors(s)).toEqual([]);
    expect((s.pages[s.site.homePageId].nodes[loop] as RepeatNode).list).toEqual({
      $query: NO_CLIENT,
      empty: 'No projects for this client yet.'
    });
    const html = await serverHtml(generateProject(publishedState(s)), 'empty-loop-');
    expect(html).toContain('<p class="so-collection-empty">No projects for this client yet.</p>');
    // In the loop's own place: what its rows show when there are none.
    expect(generateProject(publishedState(s)).get(pageFile(s.pages[s.site.homePageId]))).toMatch(
      /\{:else\}\s*<p class="so-collection-empty">\{"No projects for this client yet\."\}<\/p>\s*\{\/each\}/
    );
    // The site's stylesheet stretches it across a grid's columns.
    expect(generateProject(publishedState(s)).get(`${STYLES_DIR}/components.css`)).toContain(
      ':where(.so-collection-empty) { grid-column: 1 / -1;'
    );
    const matching = run(s, {
      type: 'node.setRepeatSource',
      owner: home(s),
      nodeId: loop,
      source: { $query: { collectionId: 'projects' }, empty: 'No projects for this client yet.' }
    });
    const html2 = await serverHtml(generateProject(publishedState(matching)), 'empty-loop2-');
    expect(html2).toContain('The Old Mill');
    expect(html2).not.toContain('so-collection-empty');
  });

  it('is a list item inside a bulleted list, and each placement says it in its own words', () => {
    let { s, loop } = withLoop(studio(), NO_CLIENT);
    s = run(s, {
      type: 'node.setRepeatSource',
      owner: home(s),
      nodeId: loop,
      source: { $query: NO_CLIENT, empty: 'Aucun projet pour le moment.' }
    });
    const second = withLoop(s, NO_CLIENT);
    s = run(second.s, {
      type: 'node.setRepeatSource',
      owner: home(s),
      nodeId: second.loop,
      source: { $query: NO_CLIENT, empty: 'لا توجد مشاريع بعد.' }
    });
    s = structuredClone(s);
    const nodes = s.pages[s.site.homePageId].nodes;
    const holder = Object.values(nodes).find((n) => n.kind === 'element' && n.children.includes(loop))!;
    (holder as { tag: string }).tag = 'ul';
    const file = generateProject(publishedState(s)).get(pageFile(s.pages[s.site.homePageId]))!;
    expect(file).toMatch(
      /<ul[^>]*>\s*\{#each [^\n]*\n[\s\S]*?\{:else\}\s*<li class="so-collection-empty">\{"Aucun projet pour le moment\."\}<\/li>\s*\{\/each\}\s*<\/ul>/
    );
    expect(file).toMatch(/\{:else\}\s*<p class="so-collection-empty">\{"لا توجد مشاريع بعد\."\}<\/p>\s*\{\/each\}/);
  });

  it('is decided on the date the list is seen on, for a query comparing a date with today', async () => {
    // The Old Mill was completed in 2025: on any later day it is past, never still to come.
    const make = (op: string) => {
      const query = { collectionId: 'projects', where: [{ field: 'field.completed', op, value: 'today' }] };
      let { s, loop } = withLoop(studio(), query);
      s = run(s, {
        type: 'node.setRepeatSource',
        owner: home(s),
        nodeId: loop,
        source: { $query: query, empty: 'Nothing on the list for today.' }
      });
      const team = withTeam(s);
      return run(team.s, {
        type: 'instance.setListSource',
        owner: home(team.s),
        nodeId: team.id,
        prop: 'people',
        source: { query, fields: { name: 'title' }, empty: 'Nobody listed for today.' }
      });
    };
    const upcoming = make('gte');
    expect(errors(upcoming)).toEqual([]);
    // Both are decided as the page shows them, on the visitor's date, never fixed when the site is generated.
    const file = generateProject(publishedState(upcoming)).get(pageFile(upcoming.pages[upcoming.site.homePageId]))!;
    expect(file).toMatch(
      /\{#if soPickOnDay\([^\n]*\)\.length === 0\}\s*<div class="so-container">\s*<p class="so-collection-empty">\{"Nobody listed for today\."\}/
    );
    expect(file).toMatch(/\{#each soOnDay\([\s\S]*?\{:else\}\s*<p class="so-collection-empty">\{"Nothing on the list for today\."\}/);
    const html = await serverHtml(generateProject(publishedState(upcoming)), 'empty-today-');
    expect(html).toContain('<p class="so-collection-empty">Nothing on the list for today.</p>');
    expect(html).toContain('<p class="so-collection-empty">Nobody listed for today.</p>');
    expect(html).not.toContain('The Old Mill');
    const past = await serverHtml(generateProject(publishedState(make('lt'))), 'empty-today2-');
    expect(past).toContain('The Old Mill');
    expect(past).not.toContain('so-collection-empty');
  });

  it('refuses a message that is not text or too long, and reports one damaged by hand', () => {
    const { s, loop } = withLoop(studio(), NO_CLIENT);
    expect(
      refusal(s, {
        type: 'node.setRepeatSource',
        owner: home(s),
        nodeId: loop,
        source: { $query: NO_CLIENT, empty: 5 as unknown as string }
      })
    ).toMatch(/message for when nothing matches that is not text/);
    expect(
      refusal(s, { type: 'node.setRepeatSource', owner: home(s), nodeId: loop, source: { $query: NO_CLIENT, empty: 'x'.repeat(301) } })
    ).toMatch(/too long/);
    const team = withTeam(studio());
    expect(
      refusal(team.s, {
        type: 'instance.setListSource',
        owner: home(team.s),
        nodeId: team.id,
        prop: 'people',
        source: { query: BRISTOL, fields: PEOPLE, empty: 'x'.repeat(301) }
      })
    ).toMatch(/too long/);
    // The operations' own schemas hold the same line before the engine sees them.
    const parse = (op: unknown) => EditOperationSchema.safeParse(op).success;
    expect(parse({ type: 'node.setRepeatSource', owner: home(s), nodeId: loop, source: { $query: NO_CLIENT, empty: 'None yet.' } })).toBe(
      true
    );
    expect(
      parse({
        type: 'instance.setListSource',
        owner: home(s),
        nodeId: team.id,
        prop: 'people',
        source: { query: BRISTOL, fields: PEOPLE, empty: 'x'.repeat(300) }
      })
    ).toBe(true);
    expect(parse({ type: 'node.setRepeatSource', owner: home(s), nodeId: loop, source: { $query: NO_CLIENT, empty: 5 } })).toBe(false);
    expect(
      parse({
        type: 'instance.setListSource',
        owner: home(s),
        nodeId: team.id,
        prop: 'people',
        source: { query: BRISTOL, fields: PEOPLE, empty: 'x'.repeat(301) }
      })
    ).toBe(false);
    expect(parse({ type: 'node.setRepeatSource', owner: home(s), nodeId: loop, source: { $archive: true, empty: 'None yet.' } })).toBe(
      false
    );
    const damaged = structuredClone(s);
    (damaged.pages[damaged.site.homePageId].nodes[loop] as RepeatNode).list = {
      $query: NO_CLIENT,
      empty: ['no']
    } as unknown as RepeatNode['list'];
    expect(errors(damaged).length).toBeGreaterThan(0);
    const damagedTeam = structuredClone(team.s);
    (damagedTeam.pages[damagedTeam.site.homePageId].nodes[team.id] as InstanceNode).listSources = {
      people: { query: BRISTOL, fields: PEOPLE, empty: 7 as unknown as string }
    };
    expect(errors(damagedTeam).map((d) => d.code)).toContain('COLLECTION_SOURCE');
    expect(
      errors(damagedTeam)
        .map((d) => d.message)
        .join('\n')
    ).toMatch(/message for when nothing matches that is not text/);
  });

  it("says in the assistant's report when only the message changed", () => {
    let { s, id } = withTeam(studio());
    s = run(s, { type: 'instance.setListSource', owner: home(s), nodeId: id, prop: 'people', source: { query: BRISTOL, fields: PEOPLE } });
    const ops: EditOperation[] = [
      {
        type: 'instance.setListSource',
        owner: home(s),
        nodeId: id,
        prop: 'people',
        source: { query: BRISTOL, fields: PEOPLE, empty: 'Nobody yet.' }
      }
    ];
    const r = applyOperations(s, ops);
    expect(describeOps(ops, s, r.state, r.results).map((c) => c.label)).toEqual([
      expect.stringMatching(/^Changed what the people of .* says when nothing matches$/)
    ]);
    // A new query is still reported as one.
    const other: EditOperation[] = [
      {
        type: 'instance.setListSource',
        owner: home(s),
        nodeId: id,
        prop: 'people',
        source: { query: { collectionId: 'team' }, fields: PEOPLE, empty: 'Nobody yet.' }
      }
    ];
    const r2 = applyOperations(s, other);
    expect(describeOps(other, s, r2.state, r2.results).map((c) => c.label)).toEqual([
      expect.stringMatching(/^Showed “team” in the people/)
    ]);
    // In one run, a message set after a new query is compared with that query, not the run's first one.
    const both: EditOperation[] = [
      ...other,
      {
        type: 'instance.setListSource',
        owner: home(s),
        nodeId: id,
        prop: 'people',
        source: { query: { collectionId: 'team' }, fields: PEOPLE, empty: '  ' }
      }
    ];
    const r3 = applyOperations(s, both);
    expect(describeOps(both, s, r3.state, r3.results).map((c) => c.label)).toEqual([
      expect.stringMatching(/^Showed “team” in the people/),
      expect.stringMatching(/^Removed what the people of .* says when nothing matches$/)
    ]);
    // A loop's message alone, set and removed.
    const { s: ls, loop } = withLoop(studio(), NO_CLIENT);
    const set: EditOperation[] = [
      { type: 'node.setRepeatSource', owner: home(ls), nodeId: loop, source: { $query: NO_CLIENT, empty: 'None yet.' } },
      { type: 'node.setRepeatSource', owner: home(ls), nodeId: loop, source: { $query: NO_CLIENT } }
    ];
    const r4 = applyOperations(ls, set);
    expect(describeOps(set, ls, r4.state, r4.results).map((c) => c.label)).toEqual([
      expect.stringMatching(/^Changed what .* says when nothing matches$/),
      expect.stringMatching(/^Removed what .* says when nothing matches$/)
    ]);
  });
});

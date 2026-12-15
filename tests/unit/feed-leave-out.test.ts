/**
 * A posts list that leaves out one entry by its link (#6717): an "Also by" list under a featured book, or a related
 * list under an entry that links to the next one, never lists the entry the page already shows. It is left out before
 * the category, tag and count, so the list fills its count with others, the same way in the written page, its Markdown
 * copy, the editor and Project health, and Content mode and the AI treat it as a query setting.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, InstanceNode, ListProp, OwnerRef, PropSchema, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { contentModeChecker } from '@pipeline/content-mode';
import { generateProject, pageFile } from '@generator/index';
import { pageMarkdown } from '@generator/markdown';
import { publishedState } from '@engine/published-state';
import { choosesEntries, codeEntryQueries, entryQuery, entryQueryKey, listedEntries } from '@shared/entry-feed';
import { placedFeedRows } from '@shared/model';
import { compactPropsSchema, propsJsonSchema } from '@agent/propschema';
import { projectDesign } from './fixtures/packs';
import { entryListSpec } from './fixtures/entry-list-design';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const page = (id: string): OwnerRef => ({ kind: 'page', id });
const POSTS: OwnerRef = { kind: 'template', id: 'posts' };
const link = (target: string) => ({ type: 'entry', target });
const NONE = { type: 'none', target: '' };

const post = (entryId: string, title: string, publishedAt: string, extra: Record<string, unknown> = {}): EditOperation =>
  ({
    type: 'entry.create',
    collectionId: 'posts',
    entryId,
    title,
    publishedAt,
    draft: false,
    body: [`${title}.`],
    ...extra
  }) as EditOperation;

/** Five published posts, newest first: New kiln (News), Glaze night (Craft), Open studio (News), Wheel basics (Craft), Hello (News). */
function blog(): ProjectState {
  const start = createStarterState('business', 'Riverside Studio', false);
  start.site.language = 'en-GB';
  return run(
    start,
    { type: 'site.update', baseUrl: 'https://example.com' },
    {
      type: 'collection.create',
      collectionId: 'posts',
      taxonomies: { categories: { label: 'Categories', terms: { news: { label: 'News' }, craft: { label: 'Craft' } } } }
    },
    post('en_kiln', 'New kiln', '2026-04-01', { terms: { categories: ['news'] } }),
    post('en_glaze', 'Glaze night', '2026-03-10', { terms: { categories: ['craft'] } }),
    post('en_open', 'Open studio', '2026-02-20', { terms: { categories: ['news'] } }),
    post('en_wheel', 'Wheel basics', '2026-02-01', { terms: { categories: ['craft'] } }),
    post('en_first', 'Hello', '2026-01-05', { terms: { categories: ['news'] } })
  );
}

/** The choice as Octavo's Posts declares it in studio-themes. */
const LEAVE_OUT = {
  type: 'link',
  label: 'Leave out this entry',
  default: NONE,
  description: 'An entry the page already links to, left out of the list.',
  group: 'Entries shown'
} as PropSchema;

/** The theme's Posts with the choice to leave out one entry by its link. */
function withLeaveOut(s: ProjectState): ProjectState {
  const def = Object.values(s.components).find((d) => d.componentId === 'blog.posts')!;
  return {
    ...s,
    components: { ...s.components, [def.id]: { ...def, properties: { ...def.properties, leaveOut: LEAVE_OUT } } as ComponentDefinition }
  };
}

/** Posts placed on Home with these props, the theme's Posts declaring the choice. */
function onHome(s: ProjectState, props: Record<string, unknown>) {
  const id = s.site.homePageId;
  const { leaveOut, ...rest } = props;
  const r = applyOperations(s, [{ type: 'node.insert', owner: page(id), componentId: 'blog.posts', props: rest } as EditOperation]);
  const nodeId = r.results[0].nodeId as string;
  let out = withLeaveOut(r.state);
  if (leaveOut !== undefined)
    out = run(out, { type: 'instance.setProp', owner: page(id), nodeId, prop: 'leaveOut', value: leaveOut } as EditOperation);
  return { s: out, id, nodeId };
}

/** The titles a placement on Home shows, by its rows as the editor and the generator read them. */
function shown(s: ProjectState, nodeId: string): string[] {
  const n = s.pages[s.site.homePageId].nodes[nodeId] as InstanceNode;
  const def = s.components[n.definitionId];
  return placedFeedRows(s, def.properties.items as ListProp, page(s.site.homePageId), def.properties, n.props, undefined, nodeId).map(
    (r) => r.title as string
  );
}

const homeSource = (s: ProjectState) => generateProject(publishedState(s)).get(pageFile(s.pages[s.site.homePageId]))!;
const times = (source: string, title: string) => source.split(`"title":${JSON.stringify(title)}`).length - 1;

describe('a posts list that leaves out one entry by its link (#6717)', () => {
  it('leaves it out and fills its count with the next entries, in the written page', () => {
    const plain = onHome(blog(), { count: 2 });
    expect(shown(plain.s, plain.nodeId)).toEqual(['New kiln', 'Glaze night']);
    const { s, nodeId } = onHome(blog(), { count: 2, leaveOut: link('en_kiln') });
    expect(shown(s, nodeId)).toEqual(['Glaze night', 'Open studio']);
    const source = homeSource(s);
    expect(times(source, 'New kiln')).toBe(0);
    expect(times(source, 'Open studio')).toBe(1);
    expect(validateState(s).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('leaves it out before its category and count', () => {
    // News is New kiln, Open studio and Hello: with New kiln left out, the first News story is Open studio.
    const { s, nodeId } = onHome(blog(), { category: 'news', count: 1, leaveOut: link('en_kiln') });
    expect(shown(s, nodeId)).toEqual(['Open studio']);
    // One outside the category changes nothing.
    const other = onHome(blog(), { category: 'news', count: 2, leaveOut: link('en_glaze') });
    expect(shown(other.s, other.nodeId)).toEqual(['New kiln', 'Open studio']);
  });

  it('leaves out nothing for a link to no entry, or to a page, and a pinned entry still shows', () => {
    expect(shown(...at(onHome(blog(), { count: 2, leaveOut: NONE })))).toEqual(['New kiln', 'Glaze night']);
    const elsewhere = { type: 'url', target: 'https://example.com/' };
    expect(shown(...at(onHome(blog(), { count: 2, leaveOut: elsewhere })))).toEqual(['New kiln', 'Glaze night']);
    const site = blog();
    const toPage = { type: 'page', target: site.site.homePageId };
    expect(shown(...at(onHome(site, { count: 2, leaveOut: toPage })))).toEqual(['New kiln', 'Glaze night']);
    // An entry removed since (a hand edit: the editor never stores a link to one) leaves out nothing.
    const q = { collection: 'posts', category: '', tag: '', count: 2 };
    expect(listedEntries(blog(), { ...q, leaveOut: 'en_missing' }).entries.map((e) => e.id)).toEqual(['en_kiln', 'en_glaze']);
    // A pinned entry shows whatever it says.
    expect(listedEntries(blog(), { ...q, entry: 'en_kiln', leaveOut: 'en_kiln' }).entries.map((e) => e.id)).toEqual(['en_kiln']);
  });

  it('reads the choice only from a feed that declares it as a link, and keys its rows by it', () => {
    const { s } = onHome(blog(), {});
    const posts = Object.values(s.components).find((d) => d.componentId === 'blog.posts')!;
    expect(entryQuery(posts.properties, { leaveOut: link('en_kiln') }).leaveOut).toBe('en_kiln');
    expect(entryQuery(posts.properties, { leaveOut: link(' en_kiln ') }).leaveOut).toBe('en_kiln');
    expect(entryQuery(posts.properties, {}).leaveOut).toBeUndefined();
    expect(entryQuery(posts.properties, { leaveOut: NONE }).leaveOut).toBeUndefined();
    // Bound from further out counts as unset; the property's default stands.
    expect(entryQuery(posts.properties, { leaveOut: { $prop: 'x' } }).leaveOut).toBeUndefined();
    const defaulted = { ...posts.properties, leaveOut: { ...LEAVE_OUT, default: link('en_open') } } as Record<string, PropSchema>;
    expect(entryQuery(defaulted, { leaveOut: { $prop: 'x' } }).leaveOut).toBe('en_open');
    expect(entryQuery(defaulted, { leaveOut: NONE }).leaveOut).toBeUndefined();
    // A feed that declares it as anything else, or not at all, ignores a stray value.
    const asText = { ...posts.properties, leaveOut: { type: 'string', label: 'Leave out', default: '' } } as Record<string, PropSchema>;
    expect(entryQuery(asText, { leaveOut: 'en_kiln' }).leaveOut).toBeUndefined();
    // Only the link is a setting that chooses entries; text of that name is the design's own.
    expect(choosesEntries(posts.properties, 'leaveOut')).toBe(true);
    expect(choosesEntries(asText, 'leaveOut')).toBe(false);
    expect(choosesEntries(asText, 'category')).toBe(true);
    const { leaveOut: _, ...without } = posts.properties;
    expect(entryQuery(without, { leaveOut: link('en_kiln') }).leaveOut).toBeUndefined();
    const q = { collection: 'posts', category: '', tag: '' };
    expect(entryQueryKey({ ...q, leaveOut: 'en_kiln' })).not.toBe(entryQueryKey(q));
    expect(entryQueryKey({ ...q, leaveOut: 'en_kiln', except: ['en_a'] })).not.toBe(entryQueryKey({ ...q, except: ['en_a'] }));
    // Code converted from a design reads its feed back under the key it was written with.
    const key = entryQueryKey({ ...q, count: 2, leaveOut: 'en_kiln' }, 6);
    const [read] = codeEntryQueries(`so_pages?.entries?.[${JSON.stringify(key)}]`);
    expect(read).toMatchObject({ key, query: { ...q, count: 2, leaveOut: 'en_kiln' }, max: 6 });
    expect(listedEntries(s, read.query).entries.map((e) => e.id)).toEqual(['en_glaze', 'en_open']);
    // A seventh part that names no entry is no key this version wrote.
    const bad = JSON.stringify(JSON.stringify(['posts', '', '', '', 2, 6, '']));
    expect(codeEntryQueries(`so_pages?.entries?.[${bad}]`)).toEqual([]);
  });

  it('leaves it out of the Markdown copy too', () => {
    let s = blog();
    const spec = entryListSpec('test.also-by');
    const properties = { ...spec.properties, leaveOut: LEAVE_OUT } as Record<string, PropSchema>;
    const definitionId = projectDesign(s, { ...spec, properties }).id;
    const id = s.site.homePageId;
    s = run(s, {
      type: 'node.insert',
      owner: page(id),
      definitionId,
      props: { heading: 'Also by', leaveOut: link('en_kiln') }
    } as EditOperation);
    const md = pageMarkdown({ state: s, route: '/', listedPage: () => true, listedEntry: () => true, href: (p) => p }, s.pages[id]);
    expect(md).toContain('Glaze night');
    expect(md).not.toContain('New kiln');
  });

  it('leaves out the next entry an entry’s page links to, through the layout’s binding', () => {
    let s = run(blog(), {
      type: 'node.insert',
      owner: POSTS,
      parentId: null,
      componentId: 'blog.posts',
      props: { count: 2 }
    } as EditOperation);
    const n = Object.values(s.collections.posts.settings.template.nodes).find(
      (x) => x.kind === 'instance' && s.components[x.definitionId]?.componentId === 'blog.posts'
    ) as InstanceNode;
    s = withLeaveOut(s);
    s = run(s, {
      type: 'node.setBinding',
      owner: POSTS,
      nodeId: n.id,
      field: 'prop',
      prop: 'leaveOut',
      binding: { $entry: 'nextEntry' }
    } as EditOperation);
    // Glaze night's page leaves out itself and the entry after it, Open studio.
    const files = generateProject(publishedState(s));
    const glaze = [...files].find(([f, src]) => f.endsWith('+page.svelte') && f.includes('glaze-night') && src)?.[1];
    expect(glaze).toBeDefined();
    expect(glaze).toContain('"title":"New kiln"');
    expect(glaze).toContain('"title":"Wheel basics"');
    expect(glaze).not.toContain('"title":"Open studio"');
    // The editor shows the rows of the entry the canvas has the layout on.
    const def = s.components[n.definitionId];
    const props = (s.collections.posts.settings.template.nodes[n.id] as InstanceNode).props;
    const sample = placedFeedRows(s, def.properties.items as ListProp, POSTS, def.properties, props, { entryId: 'en_glaze', nodeId: n.id });
    expect(sample.map((r) => r.id)).toEqual(['en_kiln', 'en_wheel']);
    // Across every entry's page, any entry may be the one left out: every row any of them can show.
    expect(placedFeedRows(s, def.properties.items as ListProp, POSTS, def.properties, props).map((r) => r.id)).toEqual([
      'en_kiln',
      'en_glaze',
      'en_open',
      'en_wheel',
      'en_first'
    ]);
  });

  it('says in Project health when the one entry it could show is the one it leaves out', () => {
    let s = run(
      blog(),
      { type: 'collection.create', collectionId: 'books' } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'books',
        entryId: 'en_ledger',
        title: 'The Salt Ledger',
        publishedAt: '2026-03-01',
        draft: false,
        body: ['A novel.']
      } as EditOperation
    );
    const spec = entryListSpec('test.also-by');
    const properties = {
      ...spec.properties,
      collection: { type: 'string', label: 'Collection', default: '' },
      leaveOut: LEAVE_OUT
    } as Record<string, PropSchema>;
    const definitionId = projectDesign(s, { ...spec, properties }).id;
    const id = s.site.homePageId;
    s = run(s, {
      type: 'node.insert',
      owner: page(id),
      definitionId,
      props: { heading: 'Also by', collection: 'books', leaveOut: link('en_ledger') }
    } as EditOperation);
    const nodeId = s.pages[id].rootIds.at(-1)!;
    const finding = validateState(s).find((d) => d.code === 'SECTION_EMPTY' && d.nodeId === nodeId);
    expect(finding?.message).toContain(
      'The only entry it could show, “The Salt Ledger”, is the one it leaves out: clear Leave out this entry'
    );
    const cleared = run(s, { type: 'instance.setProp', owner: page(id), nodeId, prop: 'leaveOut', value: NONE } as EditOperation);
    expect(validateState(cleared).some((d) => d.code === 'SECTION_EMPTY' && d.nodeId === nodeId)).toBe(false);
  });

  it('is a query setting: Content mode does not change it, and the AI is told what it does', () => {
    const { s, id, nodeId } = onHome(blog(), { leaveOut: link('en_kiln') });
    s.manifest.editingMode = 'content';
    const set = (prop: string, value: unknown) => ({ type: 'instance.setProp', owner: page(id), nodeId, prop, value }) as EditOperation;
    expect(contentModeChecker(s)(set('leaveOut', link('en_glaze')))).toBeTruthy();
    expect(contentModeChecker(s)(set('leaveOut', NONE))).toBeTruthy();
    const reset = { type: 'instance.resetProp', owner: page(id), nodeId, prop: 'leaveOut' } as EditOperation;
    expect(contentModeChecker(s)(reset)).toBeTruthy();
    expect(contentModeChecker(s)(set('heading', 'Also by'))).toBeNull();
    // The model writes it as entry:en_… (a link field takes that shorthand), not with the label the theme gives it.
    const posts = Object.values(s.components).find((d) => d.componentId === 'blog.posts')!;
    const schema = propsJsonSchema(posts) as { properties: Record<string, { description?: string }> };
    expect(schema.properties.leaveOut.description).toContain('as entry:en_…');
    // A first grammar of page routes cannot name an entry: it leaves the choice to the full section grammar.
    const first = compactPropsSchema(posts, { routes: ['/'], omitImages: true }) as { properties: Record<string, unknown> };
    expect(first.properties).not.toHaveProperty('leaveOut');
    expect((compactPropsSchema(posts) as { properties: Record<string, unknown> }).properties).toHaveProperty('leaveOut');
  });

  it('is never a link the page shows: one to a draft holds up no export', () => {
    const { s } = onHome(blog(), { leaveOut: link('en_kiln') });
    const held = run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_kiln', draft: true } as EditOperation);
    expect(validateState(held).filter((d) => d.code === 'LINK_TO_DRAFT')).toEqual([]);
    // A link of the same feed that it does show still does, even one named like a query setting.
    const shownLink = structuredClone(held);
    const home = shownLink.pages[shownLink.site.homePageId];
    const placed = Object.values(home.nodes).find(
      (n) => n.kind === 'instance' && shownLink.components[n.definitionId]?.componentId === 'blog.posts'
    ) as InstanceNode;
    const def = shownLink.components[placed.definitionId];
    def.properties.entry = { type: 'link', label: 'More', default: NONE } as PropSchema;
    placed.props.entry = link('en_kiln');
    expect(validateState(shownLink).filter((d) => d.code === 'LINK_TO_DRAFT')).toHaveLength(1);
  });

  it('keeps an entry left out on every page out of a layout’s rows when another choice is read from each entry', () => {
    let s = run(blog(), {
      type: 'node.insert',
      owner: POSTS,
      parentId: null,
      componentId: 'blog.posts',
      props: { count: 2 }
    } as EditOperation);
    const n = Object.values(s.collections.posts.settings.template.nodes).find(
      (x) => x.kind === 'instance' && s.components[x.definitionId]?.componentId === 'blog.posts'
    ) as InstanceNode;
    s = withLeaveOut(s);
    s = run(
      s,
      { type: 'instance.setProp', owner: POSTS, nodeId: n.id, prop: 'leaveOut', value: link('en_open') } as EditOperation,
      {
        type: 'node.setBinding',
        owner: POSTS,
        nodeId: n.id,
        field: 'prop',
        prop: 'category',
        binding: { $entry: 'categories' }
      } as EditOperation
    );
    const def = s.components[n.definitionId];
    const props = (s.collections.posts.settings.template.nodes[n.id] as InstanceNode).props;
    expect(placedFeedRows(s, def.properties.items as ListProp, POSTS, def.properties, props).map((r) => r.id)).toEqual([
      'en_kiln',
      'en_glaze',
      'en_wheel',
      'en_first'
    ]);
  });
});

/** A placement's state and node, as `shown` takes them. */
function at(placed: { s: ProjectState; nodeId: string }): [ProjectState, string] {
  return [placed.s, placed.nodeId];
}

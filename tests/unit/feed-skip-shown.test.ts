/**
 * A posts list that leaves out what the sections above it list (#5748): a "Latest articles" grid under a Featured post
 * never repeats its lead, and fills its count with the next entries instead, whether the lead is pinned, automatic,
 * filtered by a tag or from another collection, in the site the generator writes, in the editor and in Project health.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, InstanceNode, ListProp, OwnerRef, PropSchema, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject, pageFile } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { entriesShownAbove, entryQuery, entryQueryKey, placedQuery, rowsShownAbove } from '@shared/entry-feed';
import { placedFeedRows } from '@shared/model';
import { propsJsonSchema } from '@agent/propschema';
import { projectDesign } from './fixtures/packs';
import { entryListSpec } from './fixtures/entry-list-design';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const page = (id: string): OwnerRef => ({ kind: 'page', id });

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

/** Five published posts, newest first: New kiln, Glaze night (tagged Glaze), Open studio, Wheel basics, Hello; and a draft. */
function blog(): ProjectState {
  const start = createStarterState('business', 'Riverside Studio', false);
  start.site.language = 'en-GB';
  return run(
    start,
    { type: 'site.update', baseUrl: 'https://example.com' },
    {
      type: 'collection.create',
      collectionId: 'posts',
      taxonomies: {
        categories: { label: 'Categories', terms: { news: { label: 'News' }, craft: { label: 'Craft' } } },
        tags: { label: 'Tags', terms: { glaze: { label: 'Glaze' } } }
      }
    },
    post('en_kiln', 'New kiln', '2026-04-01', { terms: { categories: ['news'] } }),
    post('en_glaze', 'Glaze night', '2026-03-10', { terms: { categories: ['craft'], tags: ['glaze'] } }),
    post('en_open', 'Open studio', '2026-02-20', { terms: { categories: ['news'] } }),
    post('en_wheel', 'Wheel basics', '2026-02-01', { terms: { categories: ['craft'] } }),
    post('en_first', 'Hello', '2026-01-05', { terms: { categories: ['news'] } }),
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_secret',
      title: 'Secret plans',
      publishedAt: '2026-05-01',
      body: ['Not yet.']
    } as EditOperation
  );
}

/** The theme's Posts with the choice to leave out what is shown above it, as studio-themes declares it. */
function withSkip(s: ProjectState): ProjectState {
  const def = Object.values(s.components).find((d) => d.componentId === 'blog.posts');
  if (!def) return s;
  const skipShown = { type: 'boolean', label: 'Leave out entries shown above', default: false, group: 'Entries shown' };
  return {
    ...s,
    components: { ...s.components, [def.id]: { ...def, properties: { ...def.properties, skipShown } } as ComponentDefinition }
  };
}

/**
 * Sections placed on Home in order, each with its node ID, with the theme's Posts declaring the choice (withSkip) and
 * each placement's `skipShown` set once it does.
 */
function home(s: ProjectState, ...sections: Array<[string, Record<string, unknown>]>) {
  const id = s.site.homePageId;
  const ids: string[] = [];
  for (const [componentId, { skipShown: _, ...props }] of sections) {
    const r = applyOperations(s, [{ type: 'node.insert', owner: page(id), componentId, props } as EditOperation]);
    s = r.state;
    ids.push(r.results[0].nodeId as string);
  }
  s = withSkip(s);
  sections.forEach(([, props], i) => {
    if (props.skipShown !== undefined)
      s = run(s, { type: 'instance.setProp', owner: page(id), nodeId: ids[i], prop: 'skipShown', value: props.skipShown } as EditOperation);
  });
  return { s, id, ids };
}

/** The titles each section shows on Home as the generator writes the page, by the placement's rows. */
function shown(s: ProjectState, nodeId: string): string[] {
  const n = s.pages[s.site.homePageId].nodes[nodeId] as InstanceNode;
  const def = s.components[n.definitionId];
  const list = def.properties.items as ListProp;
  return placedFeedRows(s, list, page(s.site.homePageId), def.properties, n.props, undefined, nodeId).map((r) => r.title as string);
}

const homeSource = (s: ProjectState) => generateProject(publishedState(s)).get(pageFile(s.pages[s.site.homePageId]))!;
const times = (source: string, title: string) => source.split(`"title":${JSON.stringify(title)}`).length - 1;

describe('a posts list under a Featured post (#5748)', () => {
  it('repeats the lead unless it asks to leave it out', () => {
    const { s, ids } = home(blog(), ['blog.featured', {}], ['blog.posts', {}]);
    expect(shown(s, ids[0])).toEqual(['New kiln']);
    expect(shown(s, ids[1])).toEqual(['New kiln', 'Glaze night', 'Open studio']);
    expect(times(homeSource(s), 'New kiln')).toBe(2);
  });

  it('leaves out an older pinned lead and fills its count with the newest others, in the written page', () => {
    const { s, ids } = home(blog(), ['blog.featured', { entry: 'en_open' }], ['blog.posts', { skipShown: true }]);
    expect(shown(s, ids[0])).toEqual(['Open studio']);
    expect(shown(s, ids[1])).toEqual(['New kiln', 'Glaze night', 'Wheel basics']);
    const source = homeSource(s);
    expect(times(source, 'Open studio')).toBe(1);
    expect(times(source, 'Wheel basics')).toBe(1);
    expect(source).not.toContain('"title":"Hello"');
    expect(validateState(s).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('follows an automatic lead as the next post is published', () => {
    const { s, ids } = home(blog(), ['blog.featured', {}], ['blog.posts', { skipShown: true }]);
    expect(shown(s, ids[1])).toEqual(['Glaze night', 'Open studio', 'Wheel basics']);
    const next = run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_secret', draft: false } as EditOperation);
    expect(shown(next, ids[0])).toEqual(['Secret plans']);
    expect(shown(next, ids[1])).toEqual(['New kiln', 'Glaze night', 'Open studio']);
    const source = homeSource(next);
    expect(times(source, 'Secret plans')).toBe(1);
    expect(times(source, 'New kiln')).toBe(1);
  });

  it('leaves out only what it would list: a lead filtered by tag, or from another collection', () => {
    const tagged = home(blog(), ['blog.featured', { tag: 'glaze' }], ['blog.posts', { category: 'craft', skipShown: true }]);
    expect(shown(tagged.s, tagged.ids[0])).toEqual(['Glaze night']);
    expect(shown(tagged.s, tagged.ids[1])).toEqual(['Wheel basics']);
    const other = run(
      blog(),
      { type: 'collection.create', collectionId: 'notes' } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'notes',
        entryId: 'en_note',
        title: 'A note',
        publishedAt: '2026-06-01',
        draft: false,
        body: ['Hi.']
      } as EditOperation
    );
    const apart = home(other, ['blog.featured', { collection: 'notes' }], ['blog.posts', { collection: 'posts', skipShown: true }]);
    expect(shown(apart.s, apart.ids[0])).toEqual(['A note']);
    expect(shown(apart.s, apart.ids[1])).toEqual(['New kiln', 'Glaze night', 'Open studio']);
  });

  it('leaves out only what is above it, through every list above it in turn', () => {
    const below = home(blog(), ['blog.posts', { skipShown: true }], ['blog.featured', {}]);
    // Nothing is above the posts list: it shows the lead, which the Featured post below it shows too.
    expect(shown(below.s, below.ids[0])).toEqual(['New kiln', 'Glaze night', 'Open studio']);
    const three = home(
      blog(),
      ['blog.featured', {}],
      ['blog.posts', { skipShown: true, count: 2 }],
      ['blog.posts', { skipShown: true, count: 2 }]
    );
    expect(shown(three.s, three.ids[1])).toEqual(['Glaze night', 'Open studio']);
    expect(shown(three.s, three.ids[2])).toEqual(['Wheel basics', 'Hello']);
    expect(entriesShownAbove(three.s, three.s.pages[three.id], three.ids[2])).toEqual(['en_kiln', 'en_glaze', 'en_open']);
    // One that does not ask still lists what it would.
    const plain = home(blog(), ['blog.featured', {}], ['blog.posts', { skipShown: true, count: 2 }], ['blog.posts', { count: 2 }]);
    expect(shown(plain.s, plain.ids[2])).toEqual(['New kiln', 'Glaze night']);
  });

  const hide = (s: ProjectState, nodeId: string, scope: 'base' | 'phone' | 'cq-wide' = 'base', value: boolean | null = true) =>
    run(s, { type: 'node.setStyle', owner: page(s.site.homePageId), nodeId, scope, property: 'hidden', value } as EditOperation);

  it('leaves out nothing for a lead hidden at every size, as if it were removed (#6485)', () => {
    const { s, id, ids } = home(blog(), ['blog.featured', { entry: 'en_glaze' }], ['blog.posts', { skipShown: true, count: 2 }]);
    expect(shown(s, ids[1])).toEqual(['New kiln', 'Open studio']);
    const hidden = hide(s, ids[0]);
    const removed = run(s, { type: 'node.remove', owner: page(id), nodeId: ids[0] } as EditOperation);
    expect(entriesShownAbove(hidden, hidden.pages[id], ids[1])).toEqual([]);
    expect(rowsShownAbove(hidden, hidden.pages[id], ids[1])).toBe(0);
    expect(shown(hidden, ids[1])).toEqual(['New kiln', 'Glaze night']);
    expect(shown(removed, ids[1])).toEqual(['New kiln', 'Glaze night']);
    // The written page agrees: the hidden lead's markup still holds its story, and the list holds it again.
    expect(times(homeSource(s), 'Glaze night')).toBe(1);
    expect(times(homeSource(hidden), 'Glaze night')).toBe(2);
    // Shown again, it is left out again.
    expect(shown(hide(hidden, ids[0], 'base', null), ids[1])).toEqual(['New kiln', 'Open studio']);
  });

  it('still leaves out a lead shown at some size or container width (#6485)', () => {
    const { s, id, ids } = home(blog(), ['blog.featured', {}], ['blog.posts', { skipShown: true }]);
    const phone = hide(s, ids[0], 'phone');
    expect(entriesShownAbove(phone, phone.pages[id], ids[1])).toEqual(['en_kiln']);
    // Hidden by its design, and arranged by the placement where its container is wide, which shows it there.
    const tree = structuredClone(s.pages[id]);
    const lead = tree.nodes[ids[0]] as InstanceNode;
    const def = s.components[lead.definitionId];
    const root = { id: 'n_root', kind: 'element', tag: 'div', children: [], styles: { base: { hidden: true } } };
    const design = { ...def, parts: { root: { nodeId: 'n_root' } }, tree: { rootIds: ['n_root'], nodes: { n_root: root } } };
    const byDesign = { ...s, components: { ...s.components, [def.id]: design as unknown as ComponentDefinition } };
    expect(entriesShownAbove(byDesign, tree, ids[1])).toEqual([]);
    lead.overrides = { root: { 'cq-wide': { padding: '1rem' } as never } };
    expect(entriesShownAbove(byDesign, tree, ids[1])).toEqual([]);
    lead.overrides = { root: { 'cq-wide': { layout: { kind: 'stack' } } as never } };
    expect(entriesShownAbove(byDesign, tree, ids[1])).toEqual(['en_kiln']);
    // A hide of the placement's own holds at every container width, whatever it arranges there.
    lead.overrides.root.base = { hidden: true };
    expect(entriesShownAbove(byDesign, tree, ids[1])).toEqual([]);
    // Two options as strong as each other: the earlier one's container rule comes after the later one's hide.
    const option = (styles: Record<string, unknown>) => ({
      label: 'A',
      default: 'a',
      options: { a: { label: 'A', styles: { n_root: styles } } }
    });
    const variantAxes = { one: option({ 'cq-wide': { layout: { kind: 'stack' } } }), two: option({ base: { hidden: true } }) };
    const byOption = { ...s, components: { ...s.components, [def.id]: { ...design, variantAxes } as unknown as ComponentDefinition } };
    delete lead.overrides;
    expect(entriesShownAbove(byOption, tree, ids[1])).toEqual(['en_kiln']);
    // A hand-edited part that is no part at all is read as none.
    const broken = { ...s, components: { ...s.components, [def.id]: { ...def, parts: { root: null } } as unknown as ComponentDefinition } };
    expect(entriesShownAbove(broken, s.pages[id], ids[1])).toEqual(['en_kiln']);
  });

  it('leaves out nothing for a lead inside a hidden container (#6485)', () => {
    const { s, id, ids } = home(blog(), ['blog.featured', {}], ['blog.posts', { skipShown: true }]);
    const tree = structuredClone(s.pages[id]);
    tree.nodes.n_box = { id: 'n_box', kind: 'element', tag: 'div', children: [ids[0]], styles: { base: { hidden: true } } } as never;
    tree.rootIds[tree.rootIds.indexOf(ids[0])] = 'n_box';
    expect(entriesShownAbove(s, tree, ids[1])).toEqual([]);
  });

  it('leaves out nothing for a section that may not show', () => {
    const { s, id, ids } = home(blog(), ['blog.featured', {}], ['blog.posts', { skipShown: true }]);
    const tree = structuredClone(s.pages[id]);
    // A Featured post shown only on a condition may not show: nothing is left out for it.
    tree.nodes[ids[0]] = { ...tree.nodes[ids[0]], when: { $prop: 'missing' } } as InstanceNode;
    expect(entriesShownAbove(s, tree, ids[1])).toEqual([]);
    // A list itself shown on a condition still leaves out the lead above it.
    const listed = structuredClone(s.pages[id]);
    listed.nodes[ids[1]] = { ...listed.nodes[ids[1]], when: { $prop: 'missing' } } as InstanceNode;
    expect(entriesShownAbove(s, listed, ids[1])).toEqual(['en_kiln']);
  });

  it('counts every list of one placement against what is above it alone', () => {
    const { s, id, ids } = home(blog(), ['blog.featured', {}], ['blog.posts', { skipShown: true, count: 1 }], ['blog.posts', {}]);
    const posts = (s.pages[id].nodes[ids[1]] as InstanceNode).definitionId;
    const def = s.components[posts];
    const items = def.properties.items as ListProp;
    // A second list on the same placement, capped at two: both read what is above the placement.
    const two = {
      ...s,
      components: { ...s.components, [posts]: { ...def, properties: { ...def.properties, more: { ...items, max: 2 } } } }
    };
    // Each shows Glaze night, the newest left once the lead is out; neither moves on to Open studio because of the other.
    expect(entriesShownAbove(two, two.pages[id], ids[2])).toEqual(['en_kiln', 'en_glaze']);
  });

  it('reads the choice only from a feed that declares it, and keys its rows by what it leaves out', () => {
    const { s } = home(blog(), ['blog.posts', {}], ['blog.featured', {}]);
    const posts = Object.values(s.components).find((d) => d.componentId === 'blog.posts')!;
    const featured = Object.values(s.components).find((d) => d.componentId === 'blog.featured')!;
    expect(entryQuery(posts.properties, { skipShown: true }).skipShown).toBe(true);
    expect(entryQuery(posts.properties, {}).skipShown).toBeUndefined();
    // Bound from further out counts as unset; a feed without it ignores a stray value.
    expect(entryQuery(posts.properties, { skipShown: { $prop: 'x' } }).skipShown).toBeUndefined();
    expect(entryQuery(featured.properties, { skipShown: true }).skipShown).toBeUndefined();
    const q = { collection: '', category: '', tag: '' };
    expect(entryQueryKey(q)).toBe(entryQueryKey({ ...q, except: [] }));
    expect(entryQueryKey({ ...q, except: ['en_b', 'en_a'] })).toBe(entryQueryKey({ ...q, except: ['en_a', 'en_b'] }));
    expect(entryQueryKey({ ...q, except: ['en_a'] })).not.toBe(entryQueryKey(q));
    // Without the page it is placed on, nothing is left out.
    expect(placedQuery(s, undefined, 'n', { ...q, skipShown: true })).toEqual({ ...q, skipShown: true });
  });

  it('says in Project health when everything it could show is listed above it', () => {
    // Project health reads Foundation's sections as their release ships them: a list drawn in the editor stands in.
    const placed = home(blog(), ['blog.featured', { tag: 'glaze' }]);
    let s = structuredClone(placed.s);
    const spec = entryListSpec('test.latest');
    const properties = {
      ...spec.properties,
      tag: { type: 'string', label: 'Tag', default: '' },
      skipShown: { type: 'boolean', label: 'Leave out entries shown above', default: false }
    } as Record<string, PropSchema>;
    const definitionId = projectDesign(s, { ...spec, properties }).id;
    s = run(s, { type: 'node.insert', owner: page(placed.id), definitionId, props: { tag: 'glaze', skipShown: true } } as EditOperation);
    const nodeId = s.pages[placed.id].rootIds.at(-1)!;
    expect(shown(s, nodeId)).toEqual([]);
    const finding = validateState(s).find((d) => d.code === 'SECTION_EMPTY' && d.nodeId === nodeId);
    expect(finding?.message).toContain('Every entry it could show is listed by a section above it: turn off Leave out entries shown above');
    expect(times(homeSource(s), 'Glaze night')).toBe(1);
    // Shown here too, it lists the lead again and is no longer empty.
    const again = run(s, { type: 'instance.setProp', owner: page(placed.id), nodeId, prop: 'skipShown', value: false } as EditOperation);
    expect(shown(again, nodeId)).toEqual(['Glaze night']);
    expect(validateState(again).some((d) => d.code === 'SECTION_EMPTY' && d.nodeId === nodeId)).toBe(false);
  });

  it('tells the AI what the choice does', () => {
    const posts = Object.values(home(blog(), ['blog.posts', {}]).s.components).find((d) => d.componentId === 'blog.posts')!;
    const schema = propsJsonSchema(posts) as { properties: Record<string, { description?: string }> };
    expect(schema.properties.skipShown.description).toContain('Leave out entries shown above');
  });
});

/**
 * A computed list (#249, #2320): a list property with `feed: 'entries'` fills itself with a collection's published
 * entries wherever it is placed, each time the site is generated. Its rows are never stored, typed over, styled one by
 * one or offered to the AI as items to write; designs and code placed inside other designs are handed the rows.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, InstanceNode, ListProp, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject, pageFile } from '@generator/index';
import { renderedContent } from '@generator/checks';
import { pageText } from '@generator/search';
import { P, item as dslItem, prop } from '@catalogue/dsl';
import { compactPropsSchema, propsJsonSchema } from '@agent/propschema';
import { selectionTools } from '@agent/selection';
import { describeSelection } from '@agent/context';
import { repeatedPartList } from '@shared/item-styles';
import { entryQueryKey } from '@shared/entry-feed';
import { computedAt, shownValue } from '@shared/model';
import { projectDesign } from './fixtures/packs';
import { addEntryList, addPosts } from './fixtures/entry-list-design';

const page = (id: string) => ({ kind: 'page' as const, id });

/** The market site: two published posts, newer than any the starter has, and a list of posts on Home. */
function market() {
  let s = addPosts(createStarterState('business', 'Riverside Market', false), [
    {
      entryId: 'en_spring',
      title: 'Spring makers announced',
      publishedAt: '2099-03-02',
      author: 'Market team',
      excerpt: 'Twenty new stallholders join in March.'
    },
    { entryId: 'en_winter', title: 'Winter opening hours', publishedAt: '2098-11-14', excerpt: 'Shorter days from December.' }
  ]);
  s.site.language = 'en-GB';
  const list = addEntryList(s);
  const home = s.site.homePageId;
  const r = applyOperations(s, [{ type: 'node.insert', owner: page(home), definitionId: list, props: { heading: 'Market news' } }]);
  s = r.state;
  return { s, home, nodeId: r.results[0].nodeId as string, list };
}

const instance = (s: ProjectState, pageId: string, nodeId: string) => s.pages[pageId].nodes[nodeId] as InstanceNode;
const defOf = (s: ProjectState, n: InstanceNode) => s.components[n.definitionId];
const homeSource = (s: ProjectState, home: string) => generateProject(s).get(pageFile(s.pages[home]))!;
/** The key a placement with no collection, category, tag or count of its own reads its rows by, with the list's limit. */
const plainKey = (max?: number) => entryQueryKey({ collection: '', category: '', tag: '' }, max);

describe('a computed list placed on a page', () => {
  it('refuses edits to the computed items, which come from the collection', () => {
    const { s, home, nodeId, list } = market();
    const owner = page(home);
    // Its items as a whole, and each one, say where they come from and where to change them.
    const whole = /fills itself from a collection's published entries; choose which with its collection/;
    const one = /shows a collection’s published entries .* Edit a post in Posts/;
    expect(() => applyOperations(s, [{ type: 'instance.setProp', owner, nodeId, prop: 'items', value: [{ title: 'Typed' }] }])).toThrow(
      whole
    );
    expect(() =>
      applyOperations(s, [{ type: 'instance.setProp', owner, nodeId, prop: 'items', itemId: 'en_winter', field: 'title', value: 'Typed' }])
    ).toThrow(one);
    expect(() => applyOperations(s, [{ type: 'instance.listInsert', owner, nodeId, prop: 'items', item: { title: 'Typed' } }])).toThrow(
      one
    );
    expect(() => applyOperations(s, [{ type: 'instance.listMove', owner, nodeId, prop: 'items', itemId: 'en_winter', index: 0 }])).toThrow(
      one
    );
    expect(() => applyOperations(s, [{ type: 'instance.listRemove', owner, nodeId, prop: 'items', itemId: 'en_winter' }])).toThrow(one);
    expect(() => applyOperations(s, [{ type: 'node.insert', owner, definitionId: list, props: { items: [{ title: 'Typed' }] } }])).toThrow(
      whole
    );
    // An empty list is what it stores anyway.
    expect(() => applyOperations(s, [{ type: 'instance.setProp', owner, nodeId, prop: 'items', value: [] }])).not.toThrow();
  });

  it('styles a card for every post together, never one post on its own', () => {
    const { s, home, nodeId } = market();
    const def = defOf(s, instance(s, home, nodeId));
    // Its rows are entries worked out where it is placed, so no card is offered to the editor or the AI as an item to style.
    expect(repeatedPartList(def, 'card')).toBeUndefined();
    const selected = describeSelection(s, {
      owner: page(home),
      nodeId: 'card',
      instancePath: [nodeId],
      partId: 'card',
      itemPath: ['en_winter']
    });
    expect(selected).not.toHaveProperty('styleReach');
    expect(String(selected?.note)).not.toMatch(/itemId to style one item/);
    expect(() =>
      applyOperations(s, [
        {
          type: 'node.setStyle',
          owner: page(home),
          nodeId,
          partId: 'card',
          itemId: 'en_winter',
          scope: 'base',
          property: 'background',
          value: '#fff5cc'
        }
      ])
    ).toThrow(/not shown once per list item/);
    // The shared card style still applies to every post.
    const styled = applyOperations(s, [
      { type: 'node.setStyle', owner: page(home), nodeId, partId: 'card', scope: 'base', property: 'background', value: '#fff5cc' }
    ]).state;
    expect(instance(styled, home, nodeId).overrides?.card?.base?.background).toBe('#fff5cc');
    expect(homeSource(styled, home)).not.toContain('so_oi');
  });

  it('tells the checks and search what the visitor sees, without offering the computed words as fields to edit', () => {
    const { s, home } = market();
    const content = renderedContent(s, s.pages[home]).filter(
      (c) => c.kind === 'text' && (c.value === 'Winter opening hours' || c.value === 'Shorter days from December.')
    );
    expect(content.map((c) => c.value).sort()).toEqual(['Shorter days from December.', 'Winter opening hours']);
    for (const c of content) {
      expect(c.computed).toBe(true);
      expect(c.source).toBeUndefined();
    }
    // The section's own heading is the placement's field, not an entry's.
    const heading = renderedContent(s, s.pages[home]).find((c) => c.value === 'Market news')!;
    expect(heading.computed).toBeUndefined();
    expect(heading.source).toMatchObject({ kind: 'prop', prop: 'heading' });
    expect(pageText(s, s.pages[home])).toContain('Spring makers announced');
    expect(pageText(s, s.pages[home])).toContain('Twenty new stallholders join in March.');
  });
});

describe('computed lists inside designs', () => {
  /** A project design whose tree places `child` (a definition) once, placed on `pageId`; the generated files. */
  function wrap(s: ProjectState, childDef: ComponentDefinition, pageId: string, props: Record<string, unknown> = {}) {
    const wrapper: ComponentDefinition = {
      schemaVersion: 1,
      id: 'project.wrapper',
      componentId: 'project.wrapper',
      contractVersion: 1,
      kind: 'managed',
      owner: 'project',
      name: 'Wrapper',
      description: '',
      category: 'custom',
      tags: [],
      properties: {},
      parts: { root: { nodeId: 'root', label: 'Root' } },
      tree: {
        rootIds: ['root'],
        nodes: {
          root: { id: 'root', kind: 'element', tag: 'div', children: ['inner'] },
          inner: { id: 'inner', kind: 'instance', definitionId: childDef.id, props }
        }
      }
    };
    s.components[childDef.id] = childDef;
    s.components[wrapper.id] = wrapper;
    const node: InstanceNode = { id: 'n_wrapper', kind: 'instance', definitionId: wrapper.id, props: {} };
    s.pages[pageId].nodes[node.id] = node;
    s.pages[pageId].rootIds.push(node.id);
    return generateProject(s);
  }
  const fileOf = (files: Map<string, string>, needle: string) => [...files.values()].find((f) => f.includes(needle))!;
  /** The list design's definition as one of the project's own, under another ID. */
  const ownCopy = (s: ProjectState, list: string, id: string) => {
    const def = structuredClone(s.components[list]);
    def.id = id;
    def.componentId = id;
    def.owner = 'project';
    return def;
  };
  const code = (
    id: string,
    items: ListProp,
    source = '<script>let { items = [] } = $props();</script>{#each items as item}<p>{item.title}</p>{/each}'
  ): ComponentDefinition => ({
    schemaVersion: 1,
    id,
    componentId: id,
    contractVersion: 1,
    kind: 'code',
    owner: 'project',
    name: id,
    description: '',
    category: 'custom',
    tags: [],
    properties: { items },
    parts: {},
    source
  });

  it('declares the rows in a design whose only computed list belongs to a code component', () => {
    const { s: base, list } = market();
    // An older third post, and no other list on Home: the page hands down the code's two rows alone.
    const s = addPosts(base, [{ entryId: 'en_autumn', title: 'Autumn market', publishedAt: '2098-09-01' }]);
    const home = s.pages[s.site.homePageId];
    home.rootIds = home.rootIds.filter((id) => (home.nodes[id] as InstanceNode).definitionId !== list);
    const files = wrap(
      s,
      code('project.code-news', {
        type: 'list',
        label: 'News',
        itemLabel: 'Post',
        fields: { title: { type: 'string', label: 'Title', default: '' } },
        default: [],
        feed: 'entries',
        max: 2
      }),
      s.site.homePageId
    );
    const wrapper = fileOf(files, 'so-project-wrapper');
    expect(wrapper).toContain('so_pages = undefined,');
    // Shaped as the list's own items: its ID and its declared fields, nothing else a row carries.
    expect(wrapper).toContain(
      `items={(so_pages?.entries?.[${JSON.stringify(plainKey(2))}] ?? []).slice(0, 2).map((row) => ({ id: row.id, "title": row["title"] }))}`
    );
    const route = files.get(pageFile(s.pages[s.site.homePageId]))!;
    const handed = /so_pages=\{(\{"entries":.*?\}\]\}\})\}/.exec(route)?.[1];
    expect(Object.keys(JSON.parse(handed!).entries)).toEqual([plainKey(2)]);
    expect(JSON.parse(handed!).entries[plainKey(2)].map((r: { id: string }) => r.id)).toEqual(['en_spring', 'en_winter']);
  });

  it('hands nothing to a design whose computed list shows no rows, and reads none there', () => {
    const { s, list } = market();
    const none = ownCopy(s, list, 'project.news-none');
    (none.properties.items as ListProp).max = 0;
    // Only the list on Home reads rows: take it away, so the page has none to hand down.
    const home = s.pages[s.site.homePageId];
    home.rootIds = home.rootIds.filter((id) => (home.nodes[id] as InstanceNode).definitionId !== list);
    const files = wrap(s, none, s.site.homePageId);
    const wrapper = fileOf(files, 'so-project-wrapper');
    expect(wrapper).not.toContain('so_pages');
    expect(wrapper).toContain('items={[]}');
    expect(files.get(pageFile(s.pages[s.site.homePageId]))).not.toContain('so_pages');
  });

  it('hands the rows on through a design inside a design, and to code converted from it', () => {
    const { s, home, nodeId } = market();
    // The list of posts made a component of its own, twice over: an outer design placing one placing the list.
    /** The placement on Home of the design named `name`. */
    const placedAs = (st: ProjectState, name: string) =>
      st.pages[home].rootIds.find((id) => st.components[(st.pages[home].nodes[id] as InstanceNode).definitionId]?.name === name)!;
    const once = applyOperations(s, [{ type: 'component.createFromNode', owner: page(home), nodeId, name: 'News block' }]);
    const twice = applyOperations(once.state, [
      { type: 'component.createFromNode', owner: page(home), nodeId: placedAs(once.state, 'News block'), name: 'Outer news block' }
    ]);
    const outer = placedAs(twice.state, 'Outer news block');
    expect(outer).toBeTruthy();
    const files = generateProject(twice.state);
    expect(files.get(pageFile(twice.state.pages[home]))).toMatch(/so_pages=\{\{"entries":\{[^}]*\[\{"id":"en_spring"/);
    // Each design between the page and the list declares the rows; the outer one passes them on.
    const designs = [...files.values()].filter((f) => f.includes('so_pages = undefined,'));
    expect(designs).toHaveLength(2);
    expect(designs.filter((f) => f.includes('so_pages={so_pages}'))).toHaveLength(1);
    expect(designs.filter((f) => f.includes('so_pages?.entries?.['))).toHaveLength(1);
    expect(designs.join('\n')).not.toContain('Spring makers announced');
    expect(pageText(twice.state, twice.state.pages[home])).toContain('Winter opening hours');
    // Converted to code, the outer design still passes on the rows its page hands it.
    const code = applyOperations(twice.state, [{ type: 'component.convertToCode', owner: page(home), nodeId: outer }]).state;
    const converted = Object.values(code.components).find((d) => d.kind === 'code' && d.owner === 'project')!;
    expect(converted.source).toContain('so_pages = undefined,');
    expect(converted.source).toContain('so_pages={so_pages}');
    expect(generateProject(code).get(pageFile(code.pages[home]))).toMatch(/so_pages=\{\{"entries":\{[^}]*\[\{"id":"en_spring"/);
  });

  it('keeps each row’s own key when a computed list declares a field named id', () => {
    const { s, list } = market();
    const news = ownCopy(s, list, 'project.news-id');
    (news.properties.items as ListProp).fields.id = { type: 'string', label: 'ID', default: 'same' };
    const wrapper = fileOf(wrap(s, news, s.site.homePageId), 'so-project-wrapper');
    expect(wrapper).toContain('.map((row) => ({ id: row.id, "pageLink": row["pageLink"]');
    expect(wrapper).not.toContain('"id": "same"');
  });

  it('gives a code component’s computed list its rich text as paragraphs, as it gives every other property', () => {
    const { s } = market();
    const notes = code(
      'project.code-notes',
      {
        type: 'list',
        label: 'News',
        itemLabel: 'Post',
        fields: {
          title: { type: 'string', label: 'Title', default: '' },
          note: { type: 'richtext', label: 'Note', default: [{ type: 'p', spans: [{ text: 'Read more' }] }] }
        },
        default: [],
        feed: 'entries'
      },
      '<script>let { items = [] } = $props();</script>{#each items as item}<p>{item.title} {item.note[0]}</p>{/each}'
    );
    s.components[notes.id] = notes;
    const node: InstanceNode = { id: 'n_notes', kind: 'instance', definitionId: notes.id, props: {} };
    s.pages[s.site.homePageId].nodes[node.id] = node;
    s.pages[s.site.homePageId].rootIds.push(node.id);
    expect(homeSource(s, s.site.homePageId)).toContain('"title":"Spring makers announced","note":["Read more"]');
  });

  it('gives a computed list’s own fields their defaults inside a design, and never writes a hand-edited limit as code', () => {
    const { s } = market();
    const news: ComponentDefinition = {
      schemaVersion: 1,
      id: 'project.news-prefix',
      componentId: 'project.news-prefix',
      contractVersion: 1,
      kind: 'managed',
      owner: 'project',
      name: 'Prefixed news',
      description: '',
      category: 'custom',
      tags: [],
      properties: {
        items: {
          type: 'list',
          label: 'News',
          itemLabel: 'Post',
          fields: {
            title: { type: 'string', label: 'Title', default: '' },
            prefix: { type: 'string', label: 'Prefix', default: 'Published' }
          },
          default: [],
          feed: 'entries',
          max: 'twelve' as never
        }
      },
      parts: { root: { nodeId: 'root', label: 'Root' } },
      tree: {
        rootIds: ['root'],
        nodes: {
          root: { id: 'root', kind: 'repeat', list: { $prop: 'items' }, children: ['t'] },
          t: { id: 't', kind: 'text', tag: 'p', text: { $item: 'prefix' } }
        }
      }
    };
    // Even bound to a property of the design around it, a computed list is the collection's rows.
    const wrapper = fileOf(wrap(s, news, s.site.homePageId, { items: { $prop: 'nothing' } }), 'so-project-wrapper');
    expect(wrapper).toContain(
      `items={(so_pages?.entries?.[${JSON.stringify(plainKey())}] ?? []).map((row) => ({ id: row.id, "title": row["title"], "prefix": "Published" }))}`
    );
    expect(wrapper).not.toContain('twelve');
    expect(validateState(s).find((d) => d.code === 'FEED_INVALID')).toMatchObject({
      owner: { kind: 'component', id: 'project.news-prefix' }
    });
    expect(pageText(s, s.pages[s.site.homePageId])).toContain('Published');
  });

  it('never offers a computed list handed to another component’s ordinary list as that placement’s items', () => {
    const { s } = market();
    const plain = code('project.code-list', {
      type: 'list',
      label: 'Items',
      itemLabel: 'Item',
      fields: { title: { type: 'string', label: 'Title', default: '' } },
      default: []
    });
    const fed: ComponentDefinition = {
      schemaVersion: 1,
      id: 'project.fed',
      componentId: 'project.fed',
      contractVersion: 1,
      kind: 'managed',
      owner: 'project',
      name: 'Fed',
      description: '',
      category: 'custom',
      tags: [],
      properties: {
        news: {
          type: 'list',
          label: 'News',
          itemLabel: 'Post',
          fields: { title: { type: 'string', label: 'Title', default: '' } },
          default: [],
          feed: 'entries'
        }
      },
      parts: { root: { nodeId: 'root', label: 'Root' } },
      tree: {
        rootIds: ['root'],
        nodes: { root: { id: 'root', kind: 'instance', definitionId: plain.id, props: { items: { $prop: 'news' } } } }
      }
    };
    s.components[plain.id] = plain;
    s.components[fed.id] = fed;
    const home = s.pages[s.site.homePageId];
    home.nodes.n_fed = { id: 'n_fed', kind: 'instance', definitionId: fed.id, props: {} };
    home.rootIds.push('n_fed');
    const shown = renderedContent(s, home).filter((c) => c.nodeId === 'n_fed' && c.kind === 'text');
    expect(shown.map((c) => c.value)).toEqual(expect.arrayContaining(['Spring makers announced', 'Winter opening hours']));
    // Code shows them, so the checks know the words but offer no field of the placement to edit them in.
    for (const c of shown) expect(c.source, String(c.value)).toBeUndefined();
    // The checks see the rows as the generator writes them: a field the computed list does not declare shows nothing.
    const bylines: ComponentDefinition = {
      ...structuredClone(fed),
      id: 'project.bylines',
      componentId: 'project.bylines',
      tree: {
        rootIds: ['root'],
        nodes: {
          root: { id: 'root', kind: 'repeat', list: { $prop: 'news' }, children: ['t'] },
          t: { id: 't', kind: 'text', tag: 'p', text: { $item: 'byline' } }
        }
      }
    };
    s.components[bylines.id] = bylines;
    home.nodes.n_bylines = { id: 'n_bylines', kind: 'instance', definitionId: bylines.id, props: {} };
    home.rootIds.push('n_bylines');
    expect(renderedContent(s, home).filter((c) => c.nodeId === 'n_bylines' && c.value === 'Market team')).toEqual([]);
    // A declared field of the same rows shows.
    const titled = structuredClone(bylines);
    titled.id = titled.componentId = 'project.titles';
    (titled.tree!.nodes.t as { text: unknown }).text = { $item: 'title' };
    s.components[titled.id] = titled;
    home.nodes.n_titles = { id: 'n_titles', kind: 'instance', definitionId: titled.id, props: {} };
    home.rootIds.push('n_titles');
    expect(
      renderedContent(s, home)
        .filter((c) => c.nodeId === 'n_titles')
        .map((c) => c.value)
    ).toEqual(expect.arrayContaining(['Spring makers announced', 'Winter opening hours']));
  });
});

describe('computed lists in the editor and the AI tools', () => {
  it('never offers the computed items as something to write', () => {
    const { s, home, nodeId } = market();
    const def = defOf(s, instance(s, home, nodeId));
    expect(Object.keys((propsJsonSchema(def) as { properties: object }).properties)).toEqual(['heading']);
    expect(Object.keys((compactPropsSchema(def) as { properties: object }).properties)).not.toContain('items');
    expect(Object.keys((compactPropsSchema(def) as { properties: object }).properties)).toContain('heading');
    const tools = selectionTools(s, { owner: page(home), nodeId })!;
    expect(tools.map((t) => t.name)).not.toContain('edit_selected_list');
  });

  it('treats a computed card on the canvas as its entry’s words, not a field to type over', () => {
    const { s: market0, home } = market();
    const fields = { pageLink: P.link('Link'), title: P.str('Title', '') };
    const newsDesign = projectDesign(market0, {
      componentId: 'project.news',
      name: 'News',
      properties: {
        heading: P.str('Heading', 'Latest news'),
        items: P.list('Posts', 'Post', fields, [], { titleField: 'title', min: 0, max: 12, feed: 'entries' })
      },
      parts: {},
      build: (b) =>
        b.el('root', 'section', {}, [
          b.text('heading', 'h2', prop('heading')),
          b.repeat('cards', 'items', [b.link('card-title', dslItem('pageLink'), dslItem('title'), 'plain')])
        ])
    });
    const placed = applyOperations(market0, [{ type: 'node.insert', owner: page(home), definitionId: newsDesign.id }]);
    const s = placed.state;
    const nodeId = placed.results[0].nodeId as string;
    const def = defOf(s, instance(s, home, nodeId));
    const title = def.tree!.nodes['card-title'] as { label: unknown };
    const ref = { owner: page(home), instancePath: [nodeId], nodeId: 'card-title', itemPath: ['en_winter'] };
    expect(computedAt(s, ref, title.label)).toBe(true);
    expect(shownValue(s, ref, title.label)).toBe('Winter opening hours');
    expect(shownValue(s, { ...ref, itemPath: ['en_spring'] }, title.label)).toBe('Spring makers announced');
    // The section's own heading is still typed where it shows.
    expect(computedAt(s, { ...ref, nodeId: 'heading', itemPath: [] }, (def.tree!.nodes.heading as { text: unknown }).text)).toBe(false);
  });
});

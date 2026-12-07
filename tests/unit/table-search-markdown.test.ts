/**
 * Every table the website shows in full (#3450): a table property a component marks as published (#3443) reaches site
 * search and the Markdown copies (llms.txt), whatever component draws it, as the table projection lists it. An
 * unmarked table, a hidden one and a draft's reach neither; Foundation's Data table keeps its introduction and caption.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, GraphNode, InstanceNode, ProjectState, PropSchema, TableValue } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import { buildSearchIndex } from '@generator/search';

const TABLE: TableValue = {
  columns: [
    { id: 'col_day', label: 'Kiln day' },
    { id: 'col_fee', label: 'Firing fee', align: 'end' }
  ],
  rows: [
    { id: 'row_1', cells: { col_day: [{ text: 'Stoneware Tuesday' }], col_fee: [{ text: 'R120 | per shelf', strong: true }] } },
    { id: 'row_2', cells: { col_day: [{ text: 'Raku Thursday' }], col_fee: [] } }
  ]
};
const OTHER: TableValue = {
  columns: [{ id: 'col_glaze', label: 'Glaze' }],
  rows: [{ id: 'row_1', cells: { col_glaze: [{ text: 'Celadon green' }] } }]
};
const THIRD: TableValue = {
  columns: [{ id: 'col_clay', label: 'Clay body' }],
  rows: [{ id: 'row_1', cells: { col_clay: [{ text: 'Porcelain white' }] } }]
};
const PLAIN: TableValue = {
  columns: [{ id: 'col_x', label: 'Unmarked column' }],
  rows: [{ id: 'row_1', cells: { col_x: [{ text: 'Unmarked cell' }] } }]
};

const TABLE_MD = '| Kiln day | Firing fee |\n| --- | ---: |\n| Stoneware Tuesday | **R120 \\| per shelf** |\n| Raku Thursday |   |';

const run = (s: ProjectState, ...ops: EditOperation[]): ProjectState => applyOperations(s, ops).state;
const table = (published: boolean, label = 'Table'): PropSchema => ({
  type: 'table',
  label,
  default: TABLE,
  ...(published ? { published: true as const } : {})
});

function def(
  s: ProjectState,
  id: string,
  kind: 'code' | 'managed',
  properties: Record<string, PropSchema>,
  nodes: GraphNode[] = []
): ComponentDefinition {
  const d: ComponentDefinition = {
    schemaVersion: 1,
    id,
    componentId: id,
    contractVersion: 1,
    kind,
    owner: 'project',
    name: id,
    description: '',
    category: 'content',
    tags: [],
    properties,
    parts: kind === 'managed' ? {} : { root: { nodeId: 'root', label: 'Root' } },
    ...(kind === 'code'
      ? { source: '<script>\n  let { table } = $props();\n</script>\n\n<table></table>\n' }
      : { tree: { rootIds: [nodes[0].id], nodes: Object.fromEntries(nodes.map((n) => [n.id, n])) } })
  };
  s.components[id] = d;
  return d;
}

const inst = (id: string, definitionId: string, props: Record<string, unknown> = {}, extra: Partial<InstanceNode> = {}): InstanceNode => ({
  id,
  kind: 'instance',
  definitionId,
  props,
  ...extra
});

/** A business starter with llms.txt and the Markdown copies on, at a public address, its marked and unmarked table components. */
function site(): ProjectState {
  const s = run(createStarterState('business', 'Kiln Studio', false), {
    type: 'site.update',
    baseUrl: 'https://example.com',
    language: 'en',
    llmsFull: true,
    markdownMirrors: true
  } as EditOperation);
  def(s, 'c_marked', 'code', { table: table(true) });
  def(s, 'c_plain', 'code', { table: table(false) });
  return s;
}

/** Sets a page's own nodes, the first `roots` of them at its top level. */
function fill(s: ProjectState, pageId: string, nodes: GraphNode[], roots = nodes.map((n) => n.id)): void {
  const page = s.pages[pageId];
  page.nodes = Object.fromEntries(nodes.map((n) => [n.id, n]));
  page.rootIds = roots;
}

const searchText = (s: ProjectState, route: string) => buildSearchIndex(s).find((e) => e.route === route)?.text;
const markdown = (s: ProjectState, route: string) => generateProject(s).get(`static${route}index.html.md`);
const count = (text: string, part: string) => text.split(part).length - 1;

describe('tables shown in full in search and the Markdown copies (#3450)', () => {
  it('reads a marked custom table in search and the Markdown, and an unmarked one in neither', () => {
    const s = site();
    const home = s.site.homePageId;
    fill(s, home, [inst('n_marked', 'c_marked'), inst('n_plain', 'c_plain', { table: PLAIN })]);
    const text = searchText(s, '/')!;
    expect(text.split('\n')).toEqual(
      expect.arrayContaining(['Kiln day', 'Firing fee', 'Stoneware Tuesday', 'R120 | per shelf', 'Raku Thursday'])
    );
    expect(text).not.toContain('Unmarked');
    const md = markdown(s, '/')!;
    // Each cell in its column, its marks kept, and a pipe in a cell escaped so it stays in its cell.
    expect(md).toContain(TABLE_MD);
    expect(md).not.toContain('Unmarked');
    const full = generateProject(s).get('static/llms-full.txt')!;
    expect(full).toContain(TABLE_MD);
    expect(full).not.toContain('Unmarked');
  });

  it('reads the placement’s own table, a table a design hands down, and every marked table of one component', () => {
    const s = site();
    def(s, 'c_pair', 'code', { first: table(true, 'First'), second: table(true, 'Second'), third: table(false, 'Third') });
    def(s, 'm_frame', 'managed', { prices: table(false, 'Prices') }, [
      { id: 'f_root', kind: 'element', tag: 'section', children: ['f_table'] },
      inst('f_table', 'c_marked', { table: { $prop: 'prices' } })
    ]);
    fill(s, s.site.homePageId, [
      inst('n_frame', 'm_frame', { prices: OTHER }),
      inst('n_pair', 'c_pair', { first: THIRD, second: TABLE, third: PLAIN })
    ]);
    const text = searchText(s, '/')!;
    for (const words of ['Celadon green', 'Porcelain white', 'Stoneware Tuesday']) expect(text).toContain(words);
    expect(text).not.toContain('Unmarked');
    const md = markdown(s, '/')!;
    expect(md).toContain('| Glaze |\n| --- |\n| Celadon green |');
    expect(md).toContain('| Clay body |\n| --- |\n| Porcelain white |');
    expect(md).toContain(TABLE_MD);
    // In the order the page shows them: the design's, then the component's own in its properties' order.
    expect(md.indexOf('Celadon green')).toBeLessThan(md.indexOf('Porcelain white'));
    expect(md.indexOf('Porcelain white')).toBeLessThan(md.indexOf('Stoneware Tuesday'));
    expect(md).not.toContain('Unmarked');
  });

  it('leaves out a table hidden at every size: by the page, by its placement’s root styles, or by a design', () => {
    const s = site();
    def(s, 'm_wrapped', 'managed', {}, [
      { id: 'w_root', kind: 'element', tag: 'div', children: ['w_box'] },
      { id: 'w_box', kind: 'element', tag: 'div', children: ['w_table'], styles: { base: { hidden: true } } },
      inst('w_table', 'c_marked', { table: OTHER })
    ]);
    def(s, 'm_toggle', 'managed', { show: { type: 'boolean', label: 'Show', default: true } }, [
      { id: 't_root', kind: 'element', tag: 'div', children: ['t_table'] },
      inst('t_table', 'c_marked', { table: OTHER }, { when: { $prop: 'show' } })
    ]);
    fill(
      s,
      s.site.homePageId,
      [
        { id: 'n_box', kind: 'element', tag: 'div', children: ['n_boxed'], styles: { base: { hidden: true } } },
        inst('n_boxed', 'c_marked', { table: OTHER }),
        inst('n_root_hidden', 'c_marked', {}, { overrides: { root: { base: { hidden: true } } } }),
        inst('n_wrapped', 'm_wrapped'),
        inst('n_toggle', 'm_toggle', { show: false }),
        inst('n_visible', 'c_marked', { table: THIRD })
      ],
      ['n_box', 'n_root_hidden', 'n_wrapped', 'n_toggle', 'n_visible']
    );
    const text = searchText(s, '/')!;
    const md = markdown(s, '/')!;
    // The one table the page shows is read; none of the hidden ones.
    expect(text).toContain('Porcelain white');
    expect(md).toContain('| Porcelain white |');
    for (const words of ['Stoneware Tuesday', 'Celadon green']) {
      expect(text).not.toContain(words);
      expect(md).not.toContain(words);
    }
    // Shown on a phone only: still on the page, so still read.
    (s.pages[s.site.homePageId].nodes.n_root_hidden as InstanceNode).overrides = { root: { desktop: { hidden: true } } };
    expect(searchText(s, '/')).toContain('Stoneware Tuesday');
    expect(markdown(s, '/')).toContain(TABLE_MD);
  });

  it('leaves out a table in the slot of Foundation’s Section that a design hides whole', () => {
    const base = site();
    const placed = applyOperations(base, [
      { type: 'node.insert', owner: { kind: 'page', id: base.site.homePageId }, componentId: 'layout.section' } as EditOperation
    ]);
    const s = placed.state;
    const section = s.components[(s.pages[s.site.homePageId].nodes[placed.results[0].nodeId as string] as InstanceNode).definitionId];
    expect(section.componentId).toBe('layout.section');
    def(s, 'm_outer', 'managed', {}, [
      { id: 'o_root', kind: 'element', tag: 'div', children: ['o_section'] },
      inst('o_section', section.id, {}, { overrides: { root: { base: { hidden: true } } }, slots: { content: ['o_table'] } }),
      inst('o_table', 'c_marked', { table: OTHER })
    ]);
    fill(s, s.site.homePageId, [inst('n_outer', 'm_outer'), inst('n_visible', 'c_marked', { table: THIRD })]);
    expect(searchText(s, '/')).toContain('Porcelain white');
    expect(markdown(s, '/')).toContain('| Porcelain white |');
    expect(searchText(s, '/')).not.toContain('Celadon green');
    expect(markdown(s, '/')).not.toContain('Celadon green');
    (s.components.m_outer.tree!.nodes.o_section as InstanceNode).overrides = {};
    expect(searchText(s, '/')).toContain('Celadon green');
    expect(markdown(s, '/')).toContain('| Celadon green |');
  });

  it('leaves out a draft page’s table', () => {
    let s = site();
    fill(s, s.site.homePageId, [inst('n_home', 'c_marked', { table: THIRD })]);
    s = run(s, { type: 'page.create', pageId: 'pg_rates', title: 'Rates', route: '/rates/' } as EditOperation);
    fill(s, 'pg_rates', [inst('n_rates', 'c_marked', { table: OTHER })]);
    expect(searchText(s, '/rates/')).toContain('Celadon green');
    expect(markdown(s, '/rates/')).toContain('Celadon green');
    s = run(s, { type: 'page.update', pageId: 'pg_rates', draft: true } as EditOperation);
    expect(buildSearchIndex(s).some((e) => e.text.includes('Celadon green'))).toBe(false);
    const out = generateProject(s);
    expect(out.has('static/rates/index.html.md')).toBe(false);
    const full = out.get('static/llms-full.txt')!;
    expect(full).toContain('| Porcelain white |');
    expect(full).not.toContain('Celadon green');
    expect(searchText(s, '/')).toContain('Porcelain white');
  });

  it('writes a table each time the page shows it, and lists its words once in search', () => {
    const s = site();
    def(s, 'm_fixed', 'managed', {}, [
      { id: 'fx_root', kind: 'element', tag: 'div', children: ['fx_table'] },
      inst('fx_table', 'c_marked', { table: OTHER })
    ]);
    // A design repeating its table for each item of a list, and one handing each placement's own table down.
    def(s, 'm_list', 'managed', { items: { type: 'list', label: 'Items', itemLabel: 'Item', fields: {}, default: [] } }, [
      { id: 'l_root', kind: 'element', tag: 'div', children: ['l_repeat'] },
      { id: 'l_repeat', kind: 'repeat', list: { $prop: 'items' }, children: ['l_table'] },
      inst('l_table', 'c_marked', { table: THIRD })
    ]);
    def(s, 'm_handed', 'managed', { prices: table(false, 'Prices') }, [
      { id: 'h_root', kind: 'element', tag: 'div', children: ['h_table'] },
      inst('h_table', 'c_marked', { table: { $prop: 'prices' } })
    ]);
    const glaze = (words: string): TableValue => ({
      columns: [{ id: 'col_glaze', label: 'Glaze' }],
      rows: [{ id: 'row_1', cells: { col_glaze: [{ text: words }] } }]
    });
    fill(s, s.site.homePageId, [
      inst('n_a', 'm_fixed'),
      inst('n_b', 'm_fixed'),
      inst('n_c', 'c_marked'),
      inst('n_d', 'c_marked'),
      inst('n_list', 'm_list', { items: [{ id: 'it_1' }, { id: 'it_2' }, { id: 'it_3' }] }),
      inst('n_h1', 'm_handed', { prices: glaze('Tenmoku brown') }),
      inst('n_h2', 'm_handed', { prices: glaze('Shino orange') })
    ]);
    const text = searchText(s, '/')!;
    expect(count(text, 'Celadon green')).toBe(1);
    expect(count(text, 'Stoneware Tuesday')).toBe(1);
    expect(count(text, 'Porcelain white')).toBe(1);
    expect(text).toContain('Tenmoku brown');
    expect(text).toContain('Shino orange');
    const md = markdown(s, '/')!;
    expect(count(md, '| Celadon green |')).toBe(2);
    expect(count(md, TABLE_MD)).toBe(2);
    expect(count(md, '| Porcelain white |')).toBe(3);
    expect(md.indexOf('| Tenmoku brown |')).toBeLessThan(md.indexOf('| Shino orange |'));
    expect(md.indexOf('| Tenmoku brown |')).toBeGreaterThan(-1);
  });

  it('reads each language’s page as its own table says it', () => {
    let s = site();
    const home = s.site.homePageId;
    fill(s, home, [inst('n_t', 'c_marked')]);
    const res = applyOperations(s, [{ type: 'page.duplicate', pageId: home, title: 'Accueil' } as EditOperation]);
    s = res.state;
    const fr = (res.results[0] as { pageId: string }).pageId;
    s = run(s, { type: 'page.update', pageId: fr, route: '/fr/', language: 'fr', linkTranslationTo: home } as EditOperation);
    const french: TableValue = {
      columns: [{ id: 'col_day', label: 'Jour de cuisson' }],
      rows: [{ id: 'row_1', cells: { col_day: [{ text: 'Mardi grès | four' }] } }]
    };
    const placed = Object.values(s.pages[fr].nodes).find((n) => n.kind === 'instance' && n.definitionId === 'c_marked') as InstanceNode;
    placed.props.table = french;
    const index = buildSearchIndex(s);
    expect(index.find((e) => e.route === '/')!.text).toContain('Stoneware Tuesday');
    const frEntry = index.find((e) => e.route === '/fr/')!;
    expect(frEntry.language).toBe('fr');
    expect(frEntry.text).toContain('Mardi grès | four');
    expect(frEntry.text).not.toContain('Stoneware Tuesday');
    expect(index.find((e) => e.route === '/')!.text).not.toContain('Mardi');
    expect(markdown(s, '/fr/')).toContain('| Jour de cuisson |\n| --- |\n| Mardi grès \\| four |');
    expect(markdown(s, '/')).toContain(TABLE_MD);
  });

  it('keeps Foundation’s Data table’s heading and caption, writing its table once', () => {
    let s = site();
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    fill(s, owner.id, []);
    s = run(s, {
      type: 'node.insert',
      owner,
      componentId: 'data.table',
      props: { heading: 'Kiln rates', lead: 'Book a shelf ahead.', caption: 'Per firing', table: TABLE }
    } as EditOperation);
    const md = markdown(s, '/')!;
    expect(md).toContain(`### Kiln rates\n\nBook a shelf ahead.\n\n**Per firing**\n\n${TABLE_MD}`);
    expect(count(md, '| Kiln day |')).toBe(1);
    const text = searchText(s, '/')!;
    for (const words of ['Kiln rates', 'Per firing', 'Stoneware Tuesday', 'R120 | per shelf']) expect(text).toContain(words);
  });
});

/**
 * Every table the website shows in full (#3450): a table property a component marks as published (#3443) reaches site
 * search and the Markdown copies (llms.txt), whatever component draws it, as the table projection lists it. An
 * unmarked table, a hidden one and a draft's reach neither; Foundation's Data table keeps its introduction and caption.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, GraphNode, InstanceNode, ProjectState, PropSchema, TableValue } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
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
const OTHER: TableValue = { columns: [{ id: 'col_glaze', label: 'Glaze' }], rows: [{ id: 'row_1', cells: { col_glaze: [{ text: 'Celadon green' }] } }] };
const PLAIN: TableValue = { columns: [{ id: 'col_x', label: 'Unmarked column' }], rows: [{ id: 'row_1', cells: { col_x: [{ text: 'Unmarked cell' }] } }] };

const TABLE_MD = '| Kiln day | Firing fee |\n| --- | ---: |\n| Stoneware Tuesday | **R120 \\| per shelf** |\n| Raku Thursday |   |';

const run = (s: ProjectState, ...ops: EditOperation[]): ProjectState => applyOperations(s, ops).state;
const table = (published: boolean, label = 'Table'): PropSchema => ({ type: 'table', label, default: TABLE, ...(published ? { published: true as const } : {}) });

function def(s: ProjectState, id: string, kind: 'code' | 'managed', properties: Record<string, PropSchema>, nodes: GraphNode[] = [], extra: Partial<ComponentDefinition> = {}): ComponentDefinition {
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
    ...(kind === 'code' ? { source: '<script>\n  let { table } = $props();\n</script>\n\n<table></table>\n' } : { tree: { rootIds: [nodes[0].id], nodes: Object.fromEntries(nodes.map((n) => [n.id, n])) } }),
    ...extra
  };
  s.components[id] = d;
  return d;
}

const inst = (id: string, definitionId: string, props: Record<string, unknown> = {}, extra: Partial<InstanceNode> = {}): InstanceNode => ({ id, kind: 'instance', definitionId, props, ...extra });

/** A business starter with llms.txt and the Markdown copies on, at a public address, its marked and unmarked table components. */
function site(): ProjectState {
  const s = run(createStarterState('business', 'Kiln Studio', false), { type: 'site.update', baseUrl: 'https://example.com', language: 'en', llmsFull: true, markdownMirrors: true } as EditOperation);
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
    expect(text.split('\n')).toEqual(expect.arrayContaining(['Kiln day', 'Firing fee', 'Stoneware Tuesday', 'R120 | per shelf', 'Raku Thursday']));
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
    def(s, 'm_frame', 'managed', { prices: table(false, 'Prices') }, [{ id: 'f_root', kind: 'element', tag: 'section', children: ['f_table'] }, inst('f_table', 'c_marked', { table: { $prop: 'prices' } })]);
    fill(s, s.site.homePageId, [inst('n_frame', 'm_frame', { prices: OTHER }), inst('n_pair', 'c_pair', { first: OTHER, second: TABLE, third: PLAIN })]);
    const text = searchText(s, '/')!;
    expect(text).toContain('Celadon green');
    expect(text).toContain('Stoneware Tuesday');
    expect(text).not.toContain('Unmarked');
    const md = markdown(s, '/')!;
    expect(md).toContain('| Glaze |\n| --- |\n| Celadon green |');
    expect(md).toContain(TABLE_MD);
    expect(md.indexOf('Celadon green')).toBeLessThan(md.indexOf('Stoneware Tuesday'));
    expect(md).not.toContain('Unmarked');
  });

  it('leaves out a table hidden at every size: by the page, by its placement’s root styles, or by a design', () => {
    const s = site();
    def(s, 'm_wrapped', 'managed', {}, [{ id: 'w_root', kind: 'element', tag: 'div', children: ['w_box'] }, { id: 'w_box', kind: 'element', tag: 'div', children: ['w_table'], styles: { base: { hidden: true } } }, inst('w_table', 'c_marked', { table: OTHER })]);
    def(s, 'm_toggle', 'managed', { show: { type: 'boolean', label: 'Show', default: true } }, [{ id: 't_root', kind: 'element', tag: 'div', children: ['t_table'] }, inst('t_table', 'c_marked', { table: OTHER }, { when: { $prop: 'show' } })]);
    fill(
      s,
      s.site.homePageId,
      [
        { id: 'n_box', kind: 'element', tag: 'div', children: ['n_boxed'], styles: { base: { hidden: true } } },
        inst('n_boxed', 'c_marked', { table: OTHER }),
        inst('n_root_hidden', 'c_marked', {}, { overrides: { root: { base: { hidden: true } } } }),
        inst('n_wrapped', 'm_wrapped'),
        inst('n_toggle', 'm_toggle', { show: false })
      ],
      ['n_box', 'n_root_hidden', 'n_wrapped', 'n_toggle']
    );
    for (const words of ['Stoneware Tuesday', 'Celadon green']) {
      expect(searchText(s, '/') ?? '').not.toContain(words);
      expect(markdown(s, '/') ?? '').not.toContain(words);
    }
    // Shown on a phone only: still on the page, so still read.
    (s.pages[s.site.homePageId].nodes.n_root_hidden as InstanceNode).overrides = { root: { desktop: { hidden: true } } };
    expect(searchText(s, '/')).toContain('Stoneware Tuesday');
    expect(markdown(s, '/')).toContain(TABLE_MD);
  });

  it('reads a table a visitor opens by changing the page’s state, after the words around it', () => {
    const s = site();
    const opener: GraphNode = { id: 'p_open', kind: 'link', link: { type: 'none', target: '' }, label: 'Show glazes', appearance: 'primary', stateAction: { state: 'open', op: 'toggle' } };
    def(s, 'm_panel', 'managed', { intro: { type: 'string', label: 'Intro', default: '' } }, [{ id: 'p_root', kind: 'element', tag: 'div', children: ['p_intro', 'p_open', 'p_table'] }, { id: 'p_intro', kind: 'text', tag: 'p', text: { $prop: 'intro' } }, opener, inst('p_table', 'c_marked', { table: OTHER }, { when: { $state: 'open' } })], {
      state: { open: { type: 'boolean', label: 'Open', initial: false } }
    });
    def(s, 'm_after', 'managed', { words: { type: 'string', label: 'Words', default: '' } }, [{ id: 'a_root', kind: 'text', tag: 'p', text: { $prop: 'words' } }]);
    fill(s, s.site.homePageId, [inst('n_panel', 'm_panel', { intro: 'Our glaze range.' }), inst('n_after', 'm_after', { words: 'Book a firing.' })]);
    expect(searchText(s, '/')).toContain('Celadon green');
    const md = markdown(s, '/')!;
    expect(count(md, '| Celadon green |')).toBe(1);
    expect(md.indexOf('Our glaze range.')).toBeLessThan(md.indexOf('| Glaze |'));
    expect(md.indexOf('| Glaze |')).toBeLessThan(md.indexOf('Book a firing.'));
  });

  it('leaves out what a design shows in the slot of a code component its placement hides whole', () => {
    const s = site();
    const wrap = def(s, 'c_wrap', 'code', {});
    wrap.slots = { body: { label: 'Body' } };
    def(s, 'm_outer', 'managed', {}, [{ id: 'o_root', kind: 'element', tag: 'div', children: ['o_wrap'] }, inst('o_wrap', 'c_wrap', {}, { overrides: { root: { base: { hidden: true } } }, slots: { body: ['o_table'] } }), inst('o_table', 'c_marked', { table: OTHER })]);
    fill(s, s.site.homePageId, [inst('n_outer', 'm_outer')]);
    expect(searchText(s, '/') ?? '').not.toContain('Celadon green');
    expect(markdown(s, '/') ?? '').not.toContain('Celadon green');
    (s.components.m_outer.tree!.nodes.o_wrap as InstanceNode).overrides = {};
    expect(searchText(s, '/')).toContain('Celadon green');
    expect(markdown(s, '/')).toContain('| Celadon green |');
  });

  it('leaves out a draft page’s table', () => {
    let s = site();
    s = run(s, { type: 'page.create', pageId: 'pg_rates', title: 'Rates', route: '/rates/' } as EditOperation);
    fill(s, 'pg_rates', [inst('n_rates', 'c_marked', { table: OTHER })]);
    expect(searchText(s, '/rates/')).toContain('Celadon green');
    expect(markdown(s, '/rates/')).toContain('Celadon green');
    s = run(s, { type: 'page.update', pageId: 'pg_rates', draft: true } as EditOperation);
    expect(buildSearchIndex(s).some((e) => e.text.includes('Celadon green'))).toBe(false);
    const out = generateProject(s);
    expect(out.has('static/rates/index.html.md')).toBe(false);
    expect(out.get('static/llms-full.txt') ?? '').not.toContain('Celadon green');
  });

  it('writes a table each time the page shows it, and lists its words once in search', () => {
    const s = site();
    def(s, 'm_fixed', 'managed', {}, [{ id: 'fx_root', kind: 'element', tag: 'div', children: ['fx_table'] }, inst('fx_table', 'c_marked', { table: OTHER })]);
    fill(s, s.site.homePageId, [inst('n_a', 'm_fixed'), inst('n_b', 'm_fixed'), inst('n_c', 'c_marked'), inst('n_d', 'c_marked')]);
    const text = searchText(s, '/')!;
    expect(count(text, 'Celadon green')).toBe(1);
    expect(count(text, 'Stoneware Tuesday')).toBe(1);
    const md = markdown(s, '/')!;
    expect(count(md, '| Celadon green |')).toBe(2);
    expect(count(md, TABLE_MD)).toBe(2);
  });

  it('reads each language’s page as its own table says it', () => {
    let s = site();
    const home = s.site.homePageId;
    fill(s, home, [inst('n_t', 'c_marked')]);
    const res = applyOperations(s, [{ type: 'page.duplicate', pageId: home, title: 'Accueil' } as EditOperation]);
    s = res.state;
    const fr = (res.results[0] as { pageId: string }).pageId;
    s = run(s, { type: 'page.update', pageId: fr, route: '/fr/', language: 'fr', linkTranslationTo: home } as EditOperation);
    const french: TableValue = { columns: [{ id: 'col_day', label: 'Jour de cuisson' }], rows: [{ id: 'row_1', cells: { col_day: [{ text: 'Mardi grès | four' }] } }] };
    const placed = Object.values(s.pages[fr].nodes).find((n) => n.kind === 'instance' && n.definitionId === 'c_marked') as InstanceNode;
    placed.props.table = french;
    const index = buildSearchIndex(s);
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
    s = run(s, { type: 'node.insert', owner, componentId: 'data.table', props: { heading: 'Kiln rates', caption: 'Per firing', table: TABLE } } as EditOperation);
    const md = markdown(s, '/')!;
    expect(md).toContain(`### Kiln rates\n\n**Per firing**\n\n${TABLE_MD}`);
    expect(count(md, '| Kiln day |')).toBe(1);
    expect(searchText(s, '/')).toContain('Stoneware Tuesday');
  });
});

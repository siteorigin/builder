/**
 * The `published` mark on a table property and the one table content projection (issue #3443): which tables the
 * website shows in full, each by the property that edits it, with its rows and columns by ID and the value shown.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, GraphNode, InstanceNode, OwnerRef, ProjectState, PropSchema, TableValue } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { catalogueComponent } from '@catalogue/index';
import { applyOperations, convertEditedDesign } from '@pipeline/apply';
import { EngineError } from '@engine/tree';
import { normalizePropSchema } from '@engine/schema';
import { publishedProblem } from '@shared/table-cells';
import { shownTable, tableOccurrences, tableOccurrencesIn, type TableOccurrence } from '@generator/table-content';
import { generateProject, nestedOverrideClass } from '@generator/index';

const TABLE: TableValue = {
  columns: [
    { id: 'col_day', label: 'Day' },
    { id: 'col_time', label: 'Start time', align: 'end' }
  ],
  rows: [
    {
      id: 'row_1',
      cells: { col_day: [{ text: 'Monday' }], col_time: [{ text: '10:00', link: { type: 'url', target: 'https://example.com/book' } }] }
    },
    { id: 'row_2', cells: { col_day: [{ text: 'Wednesday', strong: true }], col_time: [] } }
  ]
};
const OTHER: TableValue = { columns: [{ id: 'col_day', label: 'Day' }], rows: [{ id: 'row_1', cells: { col_day: [{ text: 'Friday' }] } }] };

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
  nodes: GraphNode[] = [],
  extra: Partial<ComponentDefinition> = {}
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
      ? { source: '<table></table>' }
      : { tree: { rootIds: [nodes[0].id], nodes: Object.fromEntries(nodes.map((n) => [n.id, n])) } }),
    ...extra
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

/** A business starter whose Home holds only `nodes`, the first `roots` of them at its top level. */
function home(nodes: GraphNode[], roots = nodes.map((n) => n.id)): { s: ProjectState; owner: OwnerRef } {
  const s = createStarterState('business', 'Tables', false);
  const page = s.pages[s.site.homePageId];
  page.nodes = Object.fromEntries(nodes.map((n) => [n.id, n]));
  page.rootIds = roots;
  return { s, owner: { kind: 'page', id: page.id } };
}

const on = (s: ProjectState, owner: OwnerRef) => tableOccurrencesIn(s, owner, s.pages[owner.id]);
/** What each occurrence is edited by: owner, node, property. */
const addresses = (list: TableOccurrence[]) => list.map((o) => [o.owner.kind, o.owner.id, o.nodeId, o.prop]);

describe('the published mark on a table property', () => {
  it('is kept on a table, dropped when false, and refused anywhere else or as anything but true or false', () => {
    const s = createStarterState('business', 'Tables', false);
    expect(normalizePropSchema({ type: 'table', label: 'Prices', published: true }, s, 'prices')).toMatchObject({
      type: 'table',
      published: true
    });
    expect(normalizePropSchema({ type: 'table', label: 'Prices', published: false }, s, 'prices')).not.toHaveProperty('published');
    expect(normalizePropSchema({ type: 'table', label: 'Prices' }, s, 'prices')).not.toHaveProperty('published');
    expect(() => normalizePropSchema({ type: 'table', label: 'Prices', published: 'yes' }, s, 'prices')).toThrow(
      /published must be true or false/
    );
    expect(() => normalizePropSchema({ type: 'string', label: 'Heading', published: true }, s, 'heading')).toThrow(EngineError);
    expect(() => normalizePropSchema({ type: 'string', label: 'Heading', published: true }, s, 'heading')).toThrow(
      /only a table property can be published/
    );
    // A theme's or a package's schema is kept as written: only true, or nothing.
    expect(publishedProblem({ type: 'table', published: false }, true)).toMatch(/true, or left out/);
    expect(publishedProblem({ type: 'table', published: true }, true)).toBeNull();
    expect(publishedProblem({ type: 'list', published: true }, true)).toMatch(/only a table/);
    expect(publishedProblem({ type: 'table', published: 'yes' }, true)).toMatch(/true, or left out/);
    // A list's or an object's field holds no table: never marked, asked for or stored.
    expect(publishedProblem({ type: 'table', published: true }, true, true)).toMatch(/only a table/);
    expect(() =>
      normalizePropSchema(
        { type: 'list', label: 'Rows', itemLabel: 'Row', fields: { day: { type: 'string', label: 'Day', published: true } } },
        s,
        'rows'
      )
    ).toThrow(/only a table property can be published/);
  });

  it('is kept when a component’s property schema is set again, and Foundation’s Data table carries it', () => {
    const s = createStarterState('business', 'Tables', false);
    const created = applyOperations(s, [{ type: 'component.create', name: 'Prices' }]);
    const id = created.results[0].definitionId as string;
    const made = applyOperations(created.state, [
      {
        type: 'component.setPropSchema',
        definitionId: id,
        prop: 'prices',
        schema: { type: 'table', label: 'Prices', published: true }
      } as EditOperation
    ]);
    expect(made.state.components[id].properties.prices).toMatchObject({ type: 'table', published: true });
    const relabelled = applyOperations(made.state, [
      {
        type: 'component.setPropSchema',
        definitionId: id,
        prop: 'prices',
        schema: { ...made.state.components[id].properties.prices, label: 'Price list' }
      } as EditOperation
    ]);
    expect(relabelled.state.components[id].properties.prices).toMatchObject({ label: 'Price list', published: true });
    for (const theme of ['foundation', 'foundation-alt'])
      expect(catalogueComponent(theme, 'data.table')?.properties.table).toMatchObject({ type: 'table', published: true });
  });
});

describe('the table content projection', () => {
  it('lists a marked code component’s table, from its default or the placement’s own, and never an unmarked one', () => {
    const { s, owner } = home([inst('n_marked', 'c_marked'), inst('n_plain', 'c_plain', { table: OTHER })]);
    def(s, 'c_marked', 'code', { table: table(true) });
    def(s, 'c_plain', 'code', { table: table(false) });
    expect(on(s, owner)).toEqual([
      {
        owner,
        nodeId: 'n_marked',
        prop: 'table',
        value: TABLE,
        rendersAt: [{ at: { owner, instancePath: [], nodeId: 'n_marked' }, definitionId: 'c_marked', prop: 'table' }]
      }
    ]);
    (s.pages[owner.id].nodes.n_marked as InstanceNode).props.table = OTHER;
    expect(on(s, owner).map((o) => o.value)).toEqual([OTHER]);
  });

  it('names the placement’s own property for a table a design hands down, however deep, and where it renders', () => {
    const { s, owner } = home([inst('n_outer', 'm_outer', { schedule: OTHER })]);
    def(s, 'c_table', 'code', { table: table(true) });
    def(s, 'm_inner', 'managed', { prices: table(false, 'Prices') }, [
      { id: 'i_root', kind: 'element', tag: 'div', children: ['i_table'] },
      inst('i_table', 'c_table', { table: { $prop: 'prices' } })
    ]);
    def(s, 'm_outer', 'managed', { schedule: table(false, 'Schedule') }, [
      { id: 'o_root', kind: 'element', tag: 'section', children: ['o_inner'] },
      inst('o_inner', 'm_inner', { prices: { $prop: 'schedule' } })
    ]);
    expect(on(s, owner)).toEqual([
      {
        owner,
        nodeId: 'n_outer',
        prop: 'schedule',
        value: OTHER,
        rendersAt: [{ at: { owner, instancePath: ['n_outer', 'o_inner'], nodeId: 'i_table' }, definitionId: 'c_table', prop: 'table' }]
      }
    ]);
  });

  it('names a design’s node for a table the design fixes, one occurrence wherever it shows', () => {
    const { s, owner } = home([inst('n_a', 'm_fixed'), inst('n_b', 'm_fixed'), inst('n_c', 'm_handed', { prices: TABLE })]);
    def(s, 'c_table', 'code', { table: table(true) });
    def(s, 'm_fixed', 'managed', {}, [
      { id: 'f_root', kind: 'element', tag: 'div', children: ['f_table'] },
      inst('f_table', 'c_table', { table: OTHER })
    ]);
    // A design placing another and fixing the table that one hands down: edited on that placement in the design.
    def(s, 'm_inner', 'managed', { prices: table(false, 'Prices') }, [
      { id: 'i_root', kind: 'element', tag: 'div', children: ['i_table'] },
      inst('i_table', 'c_table', { table: { $prop: 'prices' } })
    ]);
    def(s, 'm_handed', 'managed', { prices: table(false, 'Prices') }, [
      { id: 'h_root', kind: 'element', tag: 'div', children: ['h_inner'] },
      inst('h_inner', 'm_inner', { prices: OTHER })
    ]);
    const found = on(s, owner);
    expect(addresses(found)).toEqual([
      ['component', 'm_fixed', 'f_table', 'table'],
      ['component', 'm_handed', 'h_inner', 'prices']
    ]);
    expect(found[0].value).toEqual(OTHER);
    expect(found[0].rendersAt.map((r) => r.at.instancePath)).toEqual([['n_a'], ['n_b']]);
    expect(found[1].value).toEqual(OTHER);
  });

  it('keeps a table the page puts in a design’s slot as the page node’s own, and a slot’s fallback as the design’s', () => {
    const { s, owner } = home(
      [
        inst('n_frame', 'm_frame', {}, { slots: { body: ['n_slotted'] } }),
        inst('n_slotted', 'c_table', { table: OTHER }),
        inst('n_empty', 'm_frame')
      ],
      ['n_frame', 'n_empty']
    );
    def(s, 'c_table', 'code', { table: table(true) });
    def(
      s,
      'm_frame',
      'managed',
      {},
      [
        { id: 'fr_root', kind: 'element', tag: 'div', children: ['fr_slot'] },
        { id: 'fr_slot', kind: 'slot', slot: 'body', children: ['fr_fallback'] },
        inst('fr_fallback', 'c_table')
      ],
      { slots: { body: { label: 'Body' } } }
    );
    const found = on(s, owner);
    expect(addresses(found)).toEqual([
      ['page', owner.id, 'n_slotted', 'table'],
      ['component', 'm_frame', 'fr_fallback', 'table']
    ]);
    expect(found[0].rendersAt).toEqual([{ at: { owner, instancePath: [], nodeId: 'n_slotted' }, definitionId: 'c_table', prop: 'table' }]);
    expect(found[1].rendersAt).toEqual([
      { at: { owner, instancePath: ['n_empty'], nodeId: 'fr_fallback' }, definitionId: 'c_table', prop: 'table' }
    ]);
  });

  it('lists a table repeated in a list once, and none while every item hides it or the list is empty', () => {
    const items = (shows: boolean[]) => shows.map((show, i) => ({ id: `it_${i}`, show }));
    const { s, owner } = home([inst('n_list', 'm_list', { prices: TABLE, items: items([false, true, true]) })]);
    def(s, 'c_table', 'code', { table: table(true) });
    def(
      s,
      'm_list',
      'managed',
      {
        prices: table(false, 'Prices'),
        items: {
          type: 'list',
          label: 'Items',
          itemLabel: 'Item',
          fields: { show: { type: 'boolean', label: 'Show', default: true } },
          default: []
        }
      },
      [
        { id: 'l_root', kind: 'element', tag: 'div', children: ['l_repeat'] },
        { id: 'l_repeat', kind: 'repeat', list: { $prop: 'items' }, children: ['l_table'] },
        inst('l_table', 'c_table', { table: { $prop: 'prices' } }, { when: { $item: 'show' } })
      ]
    );
    const node = s.pages[owner.id].nodes.n_list as InstanceNode;
    expect(on(s, owner).map((o) => [o.nodeId, o.prop, o.rendersAt.length])).toEqual([['n_list', 'prices', 1]]);
    node.props.items = items([true, false]);
    expect(on(s, owner).map((o) => o.nodeId)).toEqual(['n_list']);
    node.props.items = items([false, false]);
    expect(on(s, owner)).toEqual([]);
    node.props.items = [];
    expect(on(s, owner)).toEqual([]);
  });

  it('leaves out a branch a condition hides, and whatever is hidden at every size, but not a tab a visitor can open', () => {
    const { s, owner } = home([
      inst('n_toggle', 'm_toggle', { showTable: false }),
      inst('n_hidden', 'c_table', {}, { styles: { base: { hidden: true } } }),
      inst('n_root_hidden', 'c_table', {}, { overrides: { root: { base: { hidden: true } } } }),
      inst('n_phone', 'c_table', {}, { styles: { phone: { hidden: true } } }),
      inst('n_tabs', 'm_tabs'),
      inst('n_wrapped', 'm_wrapped')
    ]);
    def(s, 'c_table', 'code', { table: table(true) });
    def(s, 'm_toggle', 'managed', { showTable: { type: 'boolean', label: 'Show table', default: true } }, [
      { id: 't_root', kind: 'element', tag: 'div', children: ['t_table'] },
      inst('t_table', 'c_table', {}, { when: { $prop: 'showTable' } })
    ]);
    // A panel that starts closed, which a visitor opens with its button.
    const opener: GraphNode = {
      id: 'p_open',
      kind: 'link',
      link: { type: 'none', target: '' },
      label: 'Show prices',
      appearance: 'primary',
      stateAction: { state: 'open', op: 'toggle' }
    };
    def(
      s,
      'm_tabs',
      'managed',
      {},
      [
        { id: 'p_root', kind: 'element', tag: 'div', children: ['p_open', 'p_table'] },
        opener,
        inst('p_table', 'c_table', {}, { when: { $state: 'open' } })
      ],
      { state: { open: { type: 'boolean', label: 'Open', initial: false } } }
    );
    // Hidden at every size by the design around it.
    def(s, 'm_wrapped', 'managed', {}, [
      { id: 'w_root', kind: 'element', tag: 'div', children: ['w_box'] },
      { id: 'w_box', kind: 'element', tag: 'div', children: ['w_table'], styles: { base: { hidden: true } } },
      inst('w_table', 'c_table')
    ]);
    expect(addresses(on(s, owner))).toEqual([
      ['page', owner.id, 'n_phone', 'table'],
      ['component', 'm_tabs', 'p_table', 'table']
    ]);
    (s.pages[owner.id].nodes.n_toggle as InstanceNode).props.showTable = true;
    expect(addresses(on(s, owner))[0]).toEqual(['component', 'm_toggle', 't_table', 'table']);
  });

  it('tells two tables on one page apart, and two marked tables of one placement, deduplicated by row and column', () => {
    const { s, owner } = home([
      inst('n_one', 'c_table', { table: TABLE }),
      inst('n_two', 'c_table', { table: TABLE }),
      inst('n_both', 'c_pair', { first: TABLE, second: TABLE })
    ]);
    def(s, 'c_table', 'code', { table: table(true) });
    def(s, 'c_pair', 'code', { first: table(true, 'First'), second: table(true, 'Second') });
    const found = on(s, owner);
    expect(addresses(found)).toEqual([
      ['page', owner.id, 'n_one', 'table'],
      ['page', owner.id, 'n_two', 'table'],
      ['page', owner.id, 'n_both', 'first'],
      ['page', owner.id, 'n_both', 'second']
    ]);
    expect(found.every((o) => JSON.stringify(o.value) === JSON.stringify(TABLE))).toBe(true);
    // A damaged value: a row or column listed twice is shown once, by its first entry; one with no ID is not shown.
    const damaged = {
      columns: [...TABLE.columns, { id: 'col_day', label: 'Again' }, { label: 'No ID' }],
      rows: [...TABLE.rows, { id: 'row_1', cells: { col_day: [{ text: 'Again' }] } }, { cells: {} }]
    };
    expect(shownTable(damaged)).toEqual(TABLE);
    expect(shownTable({ columns: [], rows: TABLE.rows })).toBeNull();
  });

  it('lists Foundation’s Data table and a copy made of it for one placement, by the placement’s own table', () => {
    const s0 = createStarterState('business', 'Tables', false);
    const about = Object.values(s0.pages).find((p) => p.route === '/about/')!;
    const owner: OwnerRef = { kind: 'page', id: about.id };
    const placed = applyOperations(s0, [
      { type: 'node.insert', owner, componentId: 'data.table' },
      { type: 'node.insert', owner, componentId: 'data.table' }
    ]);
    const [first, second] = placed.results.map((r) => r.nodeId as string);
    const theme = (placed.state.pages[about.id].nodes[first] as InstanceNode).definitionId;
    const forked = applyOperations(placed.state, [
      { type: 'component.fork', definitionId: theme, placements: [{ owner, nodeId: second }] }
    ]);
    const copy = (forked.state.pages[about.id].nodes[second] as InstanceNode).definitionId;
    expect(copy).not.toBe(theme);
    expect(forked.state.components[copy].properties.table).toMatchObject({ published: true });
    const found = on(forked.state, owner).filter((o) => o.nodeId === first || o.nodeId === second);
    expect(found.map((o) => [o.nodeId, o.prop, o.rendersAt[0].definitionId])).toEqual([
      [first, 'table', theme],
      [second, 'table', copy]
    ]);
    const stored = (forked.state.pages[about.id].nodes[second] as InstanceNode).props.table as TableValue;
    expect(found[1].value).toEqual(shownTable(stored));
    expect(found[1].value.rows.map((r) => r.id)).toEqual(stored.rows.map((r) => r.id));
  });

  it('keeps a design’s table shown in full when the design is made code, and only the table it shows', () => {
    const { s, owner } = home([inst('n_s', 'm_sched', { schedule: OTHER })]);
    def(s, 'c_table', 'code', { table: table(true) });
    def(s, 'c_plain', 'code', { table: table(false) });
    def(s, 'm_inner', 'managed', { prices: table(false, 'Prices') }, [
      { id: 'i_root', kind: 'element', tag: 'div', children: ['i_table'] },
      inst('i_table', 'c_table', { table: { $prop: 'prices' } })
    ]);
    def(s, 'm_mid', 'managed', { rows: table(false, 'Rows') }, [
      { id: 'm_root', kind: 'element', tag: 'div', children: ['m_inner'] },
      inst('m_inner', 'm_inner', { prices: { $prop: 'rows' } })
    ]);
    // A table the design fixes with a link to one of the site's pages, which the copy keeps as a property of its own.
    const linked: TableValue = {
      columns: [{ id: 'col_a', label: 'Day' }],
      rows: [{ id: 'row_1', cells: { col_a: [{ text: 'Book', link: { type: 'page', target: s.site.homePageId } }] } }]
    };
    def(s, 'm_sched', 'managed', { schedule: table(false, 'Schedule'), deep: table(false, 'Deep'), notes: table(false, 'Notes') }, [
      { id: 's_root', kind: 'element', tag: 'div', children: ['s_table', 's_inner', 's_plain', 's_linked'] },
      inst('s_table', 'c_table', { table: { $prop: 'schedule' } }),
      inst('s_inner', 'm_mid', { rows: { $prop: 'deep' } }),
      inst('s_plain', 'c_plain', { table: { $prop: 'notes' } }),
      inst('s_linked', 'm_inner', { prices: linked })
    ]);
    const converted = applyOperations(s, [{ type: 'component.convertToCode', owner, nodeId: 'n_s' }]);
    const code = converted.state.components[converted.results[0].definitionId as string];
    const promoted = Object.keys(code.properties).find((k) => JSON.stringify(code.properties[k].default) === JSON.stringify(linked))!;
    expect(promoted).toBeDefined();
    expect([code.kind, code.properties.schedule, code.properties.deep, code.properties.notes, code.properties[promoted]]).toMatchObject([
      'code',
      { published: true },
      { published: true },
      {},
      { type: 'table', published: true }
    ]);
    expect(code.properties.notes).not.toHaveProperty('published');
    expect(addresses(on(converted.state, owner))).toEqual([
      ['page', owner.id, 'n_s', 'schedule'],
      ['page', owner.id, 'n_s', 'deep'],
      ['page', owner.id, 'n_s', promoted]
    ]);
    // So does the code a design's file becomes when it is edited outside the app.
    const edited = convertEditedDesign(s, 'm_sched', '<div></div>');
    expect(s.components[edited.definitionId].properties).toMatchObject({ schedule: { published: true }, deep: { published: true } });
    expect(s.components[edited.definitionId].properties.notes).not.toHaveProperty('published');
  });
});

describe('Foundation’s Table block in a design (#3451)', () => {
  /** The design's own table, as a new placement starts with it. */
  const RATES: TableValue = {
    columns: [
      { id: 'col_item', label: 'Item' },
      { id: 'col_fee', label: 'Fee', align: 'end' }
    ],
    rows: [{ id: 'row_a', cells: { col_item: [{ text: 'Consultation' }], col_fee: [{ text: '$350' }] } }]
  };

  /**
   * About with a project design of its own: its heading over Foundation's Table block, whose whole table is the design's
   * `rates`, set compact with row headings, its row headings and cells styled through the placement's overrides; and the
   * design placed with a table of its own, linking to Home.
   */
  function placedRates() {
    const s0 = createStarterState('business', 'Tables', false);
    const about = Object.values(s0.pages).find((p) => p.route === '/about/')!;
    const owner: OwnerRef = { kind: 'page', id: about.id };
    const created = applyOperations(s0, [{ type: 'component.create', name: 'Service rates' }]);
    const { definitionId: design, rootNodeId } = created.results[0] as { definitionId: string; rootNodeId: string };
    const comp: OwnerRef = { kind: 'component', id: design };
    const built = applyOperations(created.state, [
      { type: 'component.setPropSchema', definitionId: design, prop: 'rates', schema: { type: 'table', label: 'Rates', default: RATES } },
      { type: 'node.insert', owner: comp, parentId: rootNodeId, primitive: 'heading', text: 'Our rates' },
      {
        type: 'node.insert',
        owner: comp,
        parentId: rootNodeId,
        componentId: 'block.table',
        props: { rowHeaders: true },
        variants: { density: 'compact' }
      }
    ]);
    const tableNode = built.results[2].nodeId as string;
    const placed = applyOperations(built.state, [
      { type: 'node.setBinding', owner: comp, nodeId: tableNode, field: 'prop', prop: 'table', binding: { $prop: 'rates' } },
      { type: 'node.setStyle', owner: comp, nodeId: tableNode, partId: 'rowHead', scope: 'base', property: 'color', value: '#1d4e89' },
      { type: 'node.setStyle', owner: comp, nodeId: tableNode, partId: 'cell', scope: 'base', property: 'paddingBlock', value: '6px' },
      { type: 'node.insert', owner, definitionId: design, props: { rates: PLACED(s0.site.homePageId) } }
    ] as EditOperation[]);
    return { state: placed.state, owner, design, tableNode, nodeId: placed.results[3].nodeId as string };
  }
  const PLACED = (home: string): TableValue => ({
    columns: [
      { id: 'col_day', label: 'Day' },
      { id: 'col_open', label: 'Opens', align: 'end' }
    ],
    rows: [
      { id: 'row_mon', cells: { col_day: [{ text: 'Monday', strong: true }], col_open: [{ text: '9am' }] } },
      { id: 'row_sat', cells: { col_day: [{ text: 'Saturday' }], col_open: [{ text: 'Book', link: { type: 'page', target: home } }] } }
    ]
  });

  it('ships as a block shown in full, in both themes, built on the runtime Table', () => {
    for (const theme of ['foundation', 'foundation-alt']) {
      const block = catalogueComponent(theme, 'block.table')!;
      expect(block, theme).toMatchObject({
        insertAs: 'element',
        kind: 'code',
        properties: {
          table: { type: 'table', published: true, sampleDefault: true },
          caption: { type: 'string', default: '' },
          rowHeaders: { type: 'boolean', default: false }
        }
      });
      expect(Object.keys(block.parts), theme).toEqual(['root', 'table', 'columnHead', 'rowHead', 'cell']);
      expect(Object.keys(block.variantAxes!.density.options), theme).toEqual(['default', 'compact']);
      expect(block.source, theme).toContain("import SoTable from '../runtime/Table.svelte';");
    }
  });

  it('lists the table by the placement’s own property, rendered by the block inside the design', () => {
    const { state, owner, design, tableNode, nodeId } = placedRates();
    const inner = state.components[design].tree!.nodes[tableNode] as InstanceNode;
    expect(inner).toMatchObject({
      definitionId: 'foundation.block.table',
      props: { table: { $prop: 'rates' }, rowHeaders: true },
      variants: { density: 'compact' },
      overrides: { rowHead: { base: { color: '#1d4e89' } }, cell: { base: { paddingBlock: '6px' } } }
    });
    const stored = (state.pages[owner.id].nodes[nodeId] as InstanceNode).props.rates as TableValue;
    const expected: TableOccurrence = {
      owner,
      nodeId,
      prop: 'rates',
      value: shownTable(stored)!,
      rendersAt: [{ at: { owner, instancePath: [nodeId], nodeId: tableNode }, definitionId: 'foundation.block.table', prop: 'table' }]
    };
    expect(on(state, owner).filter((o) => o.nodeId === nodeId)).toEqual([expected]);
    expect(tableOccurrences(state).filter((o) => o.nodeId === nodeId)).toEqual([expected]);
    // Every row and column by its ID, the link kept as stored.
    expect(expected.value).toEqual(PLACED(state.site.homePageId));
    // The design's own table is not the website's while every placement gives its own; the block's sample is never.
    expect(tableOccurrences(state).some((o) => JSON.stringify(o.value) === JSON.stringify(RATES))).toBe(false);
    expect(tableOccurrences(state).some((o) => o.value.columns.some((c) => c.id === 'col_service'))).toBe(false);
  });

  it('gives the design’s part styles to the block’s table cells in the exported site', () => {
    const { state, design, tableNode } = placedRates();
    const files = new Map(generateProject(state, { instrument: false }));
    const def = state.components[design];
    const [rowHead, cell] = [nestedOverrideClass(def, tableNode, 'rowHead'), nestedOverrideClass(def, tableNode, 'cell')];
    const designFile = [...files].find(
      ([path, text]) => path.endsWith('.svelte') && text.includes('from "./foundation-block-table.svelte"') && text.includes(rowHead)
    );
    expect(designFile, 'the design passes the block its part classes').toBeDefined();
    expect(designFile![1]).toContain(cell);
    expect(designFile![1]).toMatch(/variant_density=\{?["']compact["']\}?/);
    const css = [...files.values()].join('\n');
    expect(css).toContain(`.${rowHead}.${rowHead}.${rowHead}`);
    expect(css).toContain(`.${cell}.${cell}.${cell}`);
    // The block hands them to the runtime Table, which puts them on its row headings and cells.
    const block = files.get('src/lib/siteorigin/generated/foundation-block-table.svelte')!;
    expect(block).toContain("import SoTable from '../runtime/Table.svelte';");
    expect(block).toContain('rowHeadClass={so_o?.rowHead}');
    expect(block).toContain('cellClass={so_o?.cell}');
    expect([...files.values()].some((text) => text.includes('so-part--'))).toBe(false);
  });

  it('keeps the table listed, bound and styled when the site moves to the theme’s fixture, the design keeping its block', () => {
    const { state, owner, design, tableNode, nodeId } = placedRates();
    const moved = applyOperations(state, [{ type: 'theme.apply', themeId: 'foundation-alt' }]).state;
    expect(moved.site.themeId).toBe('foundation-alt');
    // A theme switch moves what the site places on its pages, shell and layouts; a project design keeps the blocks it was built with.
    const inner = moved.components[design].tree!.nodes[tableNode] as InstanceNode;
    expect(inner).toMatchObject({
      definitionId: 'foundation.block.table',
      props: { table: { $prop: 'rates' }, rowHeaders: true },
      variants: { density: 'compact' },
      overrides: { rowHead: { base: { color: '#1d4e89' } }, cell: { base: { paddingBlock: '6px' } } }
    });
    const found = on(moved, owner).filter((o) => o.nodeId === nodeId);
    expect(found.map((o) => [o.prop, o.rendersAt.map((r) => [r.at.instancePath, r.at.nodeId, r.definitionId, r.prop])])).toEqual([
      ['rates', [[[nodeId], tableNode, 'foundation.block.table', 'table']]]
    ]);
    expect(found[0].value).toEqual(PLACED(state.site.homePageId));
    // The fixture's own block is the one Insert places from then on, shown in full as well.
    const fresh = applyOperations(moved, [{ type: 'node.insert', owner, componentId: 'block.table' }]);
    const placedNode = fresh.results[0].nodeId as string;
    expect((fresh.state.pages[owner.id].nodes[placedNode] as InstanceNode).definitionId).toBe('foundation-alt.block.table');
    expect(addresses(on(fresh.state, owner).filter((o) => o.nodeId === placedNode))).toEqual([['page', owner.id, placedNode, 'table']]);
  });
});

describe('the tables the published website shows', () => {
  /** A starter with a Services collection whose entries may have a note, and a marked table component. */
  function services(notes: Array<string | undefined>) {
    let s = createStarterState('business', 'Tables', false);
    def(s, 'c_table', 'code', { table: table(true) });
    s = applyOperations(s, [
      {
        type: 'collection.create',
        collectionId: 'services',
        kind: 'structured',
        singularName: 'Service',
        route: '/services/',
        fields: { note: { type: 'string', label: 'Note' } }
      } as unknown as EditOperation,
      ...notes.map(
        (note, i) =>
          ({
            type: 'entry.create',
            collectionId: 'services',
            entryId: `en_${i}`,
            title: `Service ${i}`,
            draft: false,
            values: note ? { note } : {}
          }) as unknown as EditOperation
      )
    ]).state;
    return s;
  }
  const mine = (list: TableOccurrence[]) => list.filter((o) => o.rendersAt.some((r) => r.definitionId === 'c_table'));

  it('leaves out a draft page’s tables', () => {
    const s = services([]);
    const page = Object.values(s.pages).find((p) => p.route === '/about/')!;
    page.nodes.n_t = inst('n_t', 'c_table');
    page.rootIds.push('n_t');
    expect(addresses(mine(tableOccurrences(s)))).toEqual([['page', page.id, 'n_t', 'table']]);
    page.draft = true;
    expect(mine(tableOccurrences(s))).toEqual([]);
  });

  it('reads a page’s list of entries row by row: its table shows while one entry’s row shows it', () => {
    const s = services([undefined, 'Booked weekly']);
    const page = Object.values(s.pages).find((p) => p.route === '/about/')!;
    const owner: OwnerRef = { kind: 'page', id: page.id };
    const loop = applyOperations(s, [
      { type: 'node.insert', owner, parentId: null, primitive: 'repeat', query: { collectionId: 'services' } } as EditOperation
    ]);
    const repeat = loop.results[0].nodeId as string;
    const live = loop.state;
    const tree = live.pages[page.id];
    tree.nodes.n_t = inst('n_t', 'c_table', {}, { when: { $item: 'field.note' } });
    tree.nodes.n_u = inst('n_u', 'c_table', {}, { unless: { $item: 'field.note' } });
    (tree.nodes[repeat] as GraphNode & { children: string[] }).children = ['n_t', 'n_u'];
    // In the website's order: the first entry's row shows only the table its missing note leaves.
    expect(addresses(mine(tableOccurrences(live)))).toEqual([
      ['page', page.id, 'n_u', 'table'],
      ['page', page.id, 'n_t', 'table']
    ]);
    live.collections.services.entries.en_1.values = {};
    expect(addresses(mine(tableOccurrences(live)))).toEqual([['page', page.id, 'n_u', 'table']]);
  });

  for (const wrapper of ['code', 'managed'] as const)
    it(`reads each row of a list in a ${wrapper === 'code' ? 'code component’s' : 'design’s'} slot on its own, through a design’s slot in the row`, () => {
      const s = services([undefined, 'Booked weekly']);
      const page = Object.values(s.pages).find((p) => p.route === '/about/')!;
      const owner: OwnerRef = { kind: 'page', id: page.id };
      const loop = applyOperations(s, [
        { type: 'node.insert', owner, parentId: null, primitive: 'repeat', query: { collectionId: 'services' } } as EditOperation
      ]);
      const repeat = loop.results[0].nodeId as string;
      const live = loop.state;
      const slotted = (id: string): GraphNode[] => [
        { id: `${id}_root`, kind: 'element', tag: 'div', children: [`${id}_slot`] },
        { id: `${id}_slot`, kind: 'slot', slot: 'body', children: [] }
      ];
      def(live, 'c_wrap', 'code', {}, [], { slots: { body: { label: 'Body' } } });
      def(live, 'm_wrap', 'managed', {}, slotted('wr'), { slots: { body: { label: 'Body' } } });
      def(live, 'm_frame', 'managed', {}, slotted('fr'), { slots: { body: { label: 'Body' } } });
      const tree = live.pages[page.id];
      tree.nodes.n_wrap = inst('n_wrap', wrapper === 'code' ? 'c_wrap' : 'm_wrap', {}, { slots: { body: [repeat] } });
      tree.rootIds = [...tree.rootIds.filter((id) => id !== repeat), 'n_wrap'];
      tree.nodes.n_frame = inst('n_frame', 'm_frame', {}, { slots: { body: ['n_t'] } });
      tree.nodes.n_t = inst('n_t', 'c_table', {}, { when: { $item: 'field.note' } });
      (tree.nodes[repeat] as GraphNode & { children: string[] }).children = ['n_frame'];
      // The first entry's row hides the table; the second's shows it.
      expect(addresses(mine(tableOccurrences(live)))).toEqual([['page', page.id, 'n_t', 'table']]);
    });

  it('reads an entry layout as each published entry’s page shows it', () => {
    const s = services([undefined, undefined]);
    const layout = s.collections.services.settings.template;
    layout.nodes.n_t = inst('n_t', 'c_table', {}, { when: { $entry: 'field.note' } } as Partial<InstanceNode>);
    layout.rootIds.push('n_t');
    expect(mine(tableOccurrences(s))).toEqual([]);
    s.collections.services.entries.en_1.values = { note: 'Booked weekly' };
    const found = mine(tableOccurrences(s));
    expect(addresses(found)).toEqual([['template', 'services', 'n_t', 'table']]);
    s.collections.services.entries.en_1.draft = true;
    expect(mine(tableOccurrences(s))).toEqual([]);
  });

  it('reads an entry layout with the entry’s text, which a design placed there may show its table by', () => {
    const s = services([undefined]);
    def(s, 'm_body', 'managed', { text: { type: 'richtext', label: 'Text', default: [] } }, [
      { id: 'b_root', kind: 'element', tag: 'div', children: ['b_table'] },
      inst('b_table', 'c_table', {}, { when: { $prop: 'text' } })
    ]);
    const layout = s.collections.services.settings.template;
    layout.nodes.n_b = inst('n_b', 'm_body', { text: { $entry: 'body' } });
    layout.rootIds.push('n_b');
    expect(mine(tableOccurrences(s))).toEqual([]);
    s.collections.services.entries.en_0.body = [{ type: 'p', spans: [{ text: 'Booked weekly.' }] }];
    expect(addresses(mine(tableOccurrences(s)))).toEqual([['component', 'm_body', 'b_table', 'table']]);
  });
});

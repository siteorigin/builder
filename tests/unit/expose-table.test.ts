/**
 * Exposing a placed Table block's table as a property of its design (#3455): the table the placement holds becomes the
 * design's own table property, its default the placement's table, the placement bound to it, in one Undo. Afterwards
 * an edit to the table goes to the owning property's default.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ComponentDefinition, InstanceNode, OwnerRef, ProjectState, TableProp, TableValue } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { EngineError } from '@engine/tree';
import { blocksSaving, validateState } from '@pipeline/validate';
import { tableOccurrences } from '@generator/table-content';
import { ProjectSession } from '../../src/main/project/session';
import { exposableTable, exposeTableProperty, suggestedTableLabel } from '../../src/renderer/src/lib/component-contract';
import { tableDefaultOp } from '../../src/renderer/src/lib/default-table';

const RATES: TableValue = {
  columns: [
    { id: 'col_item', label: 'Item' },
    { id: 'col_fee', label: 'Fee', align: 'end' }
  ],
  rows: [{ id: 'row_a', cells: { col_item: [{ text: 'Consultation' }], col_fee: [{ text: '$350' }] } }]
};

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const errors = (s: ProjectState) => validateState(s).filter(blocksSaving);

/**
 * A project design with Foundation's Table block placed in it, holding `table` itself (or the block's own default),
 * and the design placed twice on the home page.
 */
function designWithTable(table?: TableValue) {
  const s0 = createStarterState('business', 'Tables', false);
  const created = applyOperations(s0, [{ type: 'component.create', name: 'Service rates' }]);
  const { definitionId: design, rootNodeId } = created.results[0] as { definitionId: string; rootNodeId: string };
  const comp: OwnerRef = { kind: 'component', id: design };
  const built = applyOperations(created.state, [
    {
      type: 'node.insert',
      owner: comp,
      parentId: rootNodeId,
      componentId: 'block.table',
      props: { rowHeaders: true, ...(table ? { table } : {}) }
    }
  ] as EditOperation[]);
  const tableNode = built.results[0].nodeId as string;
  const home: OwnerRef = { kind: 'page', id: s0.site.homePageId };
  const s = apply(built.state, [
    { type: 'node.insert', owner: home, definitionId: design },
    { type: 'node.insert', owner: home, definitionId: design }
  ] as EditOperation[]);
  const def = (st: ProjectState): ComponentDefinition => st.components[design];
  const node = (st: ProjectState) => def(st).tree!.nodes[tableNode] as InstanceNode;
  return { s, design, tableNode, home, def, node };
}

describe('Expose a placed table as a property (#3455)', () => {
  it('makes the placement’s table the design’s own property, with the placement bound to it', () => {
    const h = designWithTable(RATES);
    expect(h.node(h.s).props.table).toEqual(RATES);
    const plan = exposeTableProperty(h.s, h.def(h.s), h.node(h.s), 'table', 'Rates')!;
    expect(plan.prop).toBe('rates');
    // The default is a copy of the placement's table, never the same object.
    const planned = (plan.operations[0] as unknown as { schema: { default: TableValue } }).schema.default;
    expect(planned).toEqual(RATES);
    expect(planned).not.toBe(h.node(h.s).props.table);
    expect(planned.rows[0]).not.toBe((h.node(h.s).props.table as TableValue).rows[0]);
    const s = apply(h.s, plan.operations);
    expect(errors(s)).toEqual([]);
    expect(h.def(s).properties.rates).toEqual({ type: 'table', label: 'Rates', default: RATES, published: true });
    expect(h.node(s).props.table).toEqual({ $prop: 'rates' });
    expect(h.node(s).props.rowHeaders).toBe(true);
    // Every placement shows what it showed before, now through the design's own property: none has a table of its own.
    for (const p of Object.values(s.pages[h.home.id].nodes))
      if (p.kind === 'instance' && p.definitionId === h.design) expect(Object.hasOwn(p.props, 'rates')).toBe(false);
    expect(
      tableOccurrences(s)
        .filter((o) => o.owner.kind === 'page')
        .map((o) => [o.prop, o.value])
    ).toEqual([
      ['rates', RATES],
      ['rates', RATES]
    ]);
    // It cannot be exposed twice.
    expect(exposableTable(s, h.def(s), h.node(s), 'table')).toBeNull();
    expect(exposeTableProperty(s, h.def(s), h.node(s), 'table', 'Rates')).toBeNull();
  });

  it('then edits the table through the owning property, never the bound placement', () => {
    const h = designWithTable(RATES);
    const s = apply(h.s, exposeTableProperty(h.s, h.def(h.s), h.node(h.s), 'table', 'Rates')!.operations);
    // An edit sent to the bound child is refused, as before.
    const bound = () =>
      applyOperations(s, [
        {
          type: 'instance.editTable',
          owner: { kind: 'component', id: h.design },
          nodeId: h.tableNode,
          prop: 'table',
          action: 'setCell',
          rowId: 'row_a',
          columnId: 'col_fee',
          value: [{ text: '$400' }]
        } as EditOperation
      ]);
    expect(bound).toThrow(EngineError);
    expect(bound).toThrow(/enclosing component.s "Rates" property/);
    // Studio's editor for a bound table edits the owning property's default by row and column ID.
    const t = apply(s, [
      tableDefaultOp(h.design, 'rates', { action: 'setCell', rowId: 'row_a', columnId: 'col_fee', value: [{ text: '$400' }] })
    ]);
    expect((h.def(t).properties.rates.default as TableValue).rows[0].cells.col_fee).toEqual([{ text: '$400' }]);
    expect(h.node(t).props.table).toEqual({ $prop: 'rates' });
    expect(
      tableOccurrences(t)
        .filter((o) => o.owner.kind === 'page')
        .map((o) => o.value.rows[0].cells.col_fee)
    ).toEqual([[{ text: '$400' }], [{ text: '$400' }]]);
  });

  it('keeps the block’s sample table marked as sample content while the placement still shows it', () => {
    const h = designWithTable();
    const block = h.s.components[h.node(h.s).definitionId].properties.table;
    expect(block.sampleDefault).toBe(true);
    // A new placement holds a copy of the block's sample table.
    expect(h.node(h.s).props.table).toEqual(block.default);
    const plan = exposeTableProperty(h.s, h.def(h.s), h.node(h.s), 'table', '')!;
    const s = apply(h.s, plan.operations);
    expect(errors(s)).toEqual([]);
    expect(h.def(s).properties[plan.prop]).toMatchObject({ type: 'table', published: true, sampleDefault: true, default: block.default });
    expect(h.node(s).props.table).toEqual({ $prop: plan.prop });
    // A placement that holds no table of its own shows the block's sample too.
    const reset = apply(h.s, [
      { type: 'instance.resetProp', owner: { kind: 'component', id: h.design }, nodeId: h.tableNode, prop: 'table' }
    ]);
    expect(Object.hasOwn(h.node(reset).props, 'table')).toBe(false);
    const fromReset = exposeTableProperty(reset, h.def(reset), h.node(reset), 'table', '')!;
    expect(h.def(apply(reset, fromReset.operations)).properties[fromReset.prop]).toMatchObject({
      sampleDefault: true,
      default: block.default
    });
  });

  it('marks nothing as sample content once the placement’s table is the author’s own, or the block’s is not sample', () => {
    const h = designWithTable(RATES);
    const edited = h.def(apply(h.s, exposeTableProperty(h.s, h.def(h.s), h.node(h.s), 'table', 'Rates')!.operations)).properties.rates;
    expect('sampleDefault' in edited).toBe(false);
    // One cell of the block's sample rewritten, its column names kept: the author's own table now.
    const sampled = designWithTable();
    const one = structuredClone(sampled.s);
    const t = sampled.node(one).props.table as TableValue;
    const col = t.columns[0].id;
    t.rows[0].cells[col] = [{ text: 'Our own words' }];
    const cellEdited = exposeTableProperty(one, sampled.def(one), sampled.node(one), 'table', 'Rates')!;
    expect('sampleDefault' in sampled.def(apply(one, cellEdited.operations)).properties.rates).toBe(false);
    // An unmarked table, shown as the block's default, stays unmarked; one not shown in full stays unpublished.
    const plain = designWithTable();
    const blockId = plain.node(plain.s).definitionId;
    const unmarked = structuredClone(plain.s);
    const { sampleDefault: _s, published: _p, ...rest } = unmarked.components[blockId].properties.table as TableProp;
    unmarked.components[blockId].properties.table = rest as TableProp;
    const plan = exposeTableProperty(unmarked, plain.def(unmarked), plain.node(unmarked), 'table', 'Rates')!;
    const schema = plain.def(apply(unmarked, plan.operations)).properties.rates;
    expect('sampleDefault' in schema).toBe(false);
    expect('published' in schema).toBe(false);
  });

  it('keeps a table the placed component requires required, so the binding holds', () => {
    const h = designWithTable(RATES);
    const blockId = h.node(h.s).definitionId;
    const required = structuredClone(h.s);
    required.components[blockId].properties.table = {
      ...required.components[blockId].properties.table,
      required: true
    } as (typeof required.components)[string]['properties'][string];
    const plan = exposeTableProperty(required, h.def(required), h.node(required), 'table', 'Rates')!;
    const s = apply(required, plan.operations);
    expect(h.def(s).properties.rates).toMatchObject({ type: 'table', required: true, default: RATES });
    expect(h.node(s).props.table).toEqual({ $prop: 'rates' });
    // A required table the placement leaves empty is not offered: no required property can start from it.
    const empty = structuredClone(required);
    (h.node(empty).props.table as TableValue).rows = [];
    expect(exposableTable(empty, h.def(empty), h.node(empty), 'table')).toBeNull();
    expect(exposeTableProperty(empty, h.def(empty), h.node(empty), 'table', 'Rates')).toBeNull();
  });

  it('names the new property after the placement, never taking a name the design has', () => {
    const h = designWithTable(RATES);
    const def = h.def(h.s);
    const schema = exposableTable(h.s, def, h.node(h.s), 'table')!;
    expect(suggestedTableLabel(def, h.node(h.s), schema)).toBe('Table');
    const named = apply(h.s, [
      { type: 'component.setPropSchema', definitionId: h.design, prop: 'table', schema: { type: 'string', label: 'Table', default: '' } },
      { type: 'node.rename', owner: { kind: 'component', id: h.design }, nodeId: h.tableNode, name: 'Prices' }
    ] as EditOperation[]);
    expect(suggestedTableLabel(h.def(named), h.node(named), schema)).toBe('Prices');
    const plan = exposeTableProperty(named, h.def(named), { ...h.node(named), name: undefined }, 'table', '')!;
    expect(plan.prop).toBe('table2');
    expect(h.def(apply(named, plan.operations)).properties.table2.label).toBe('Table 2');
    // A name the design already has under another label is never taken over.
    const taken = apply(h.s, [
      { type: 'component.setPropSchema', definitionId: h.design, prop: 'rates', schema: { type: 'string', label: 'Fee note', default: '' } }
    ]);
    const again = exposeTableProperty(taken, h.def(taken), h.node(taken), 'table', 'Rates')!;
    expect(again.prop).toBe('rates2');
    const after = apply(taken, again.operations);
    expect(h.def(after).properties.rates).toEqual(h.def(taken).properties.rates);
    expect(h.node(after).props.table).toEqual({ $prop: 'rates2' });
  });

  it('offers only a whole table of a placed component, and adds none once the design is full', () => {
    const h = designWithTable(RATES);
    const def = h.def(h.s);
    expect(exposableTable(h.s, def, h.node(h.s), 'rowHeaders')).toBeNull();
    expect(exposableTable(h.s, def, def.tree!.nodes[def.tree!.rootIds[0]], 'table')).toBeNull();
    const room = structuredClone(h.s);
    for (let i = Object.keys(h.def(room).properties).length; i < 59; i++)
      room.components[h.design].properties[`extra${i}`] = { type: 'string', label: `Extra ${i}`, default: '' };
    expect(Object.keys(h.def(room).properties)).toHaveLength(59);
    expect(errors(apply(room, exposeTableProperty(room, h.def(room), h.node(room), 'table', 'Rates')!.operations))).toEqual([]);
    const full = structuredClone(h.s);
    for (let i = 0; i < 60; i++) full.components[h.design].properties[`extra${i}`] = { type: 'string', label: `Extra ${i}`, default: '' };
    expect(exposableTable(full, h.def(full), h.node(full), 'table')).not.toBeNull();
    expect(exposeTableProperty(full, h.def(full), h.node(full), 'table', 'Rates')).toBeNull();
  });

  it('is one undo step', async () => {
    const h = designWithTable(RATES);
    const dir = mkdtempSync(join(tmpdir(), 'so-expose-table-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, h.s);
    try {
      const plan = exposeTableProperty(session.state, h.def(session.state), h.node(session.state), 'table', 'Rates')!;
      const res = await session.apply({ operations: plan.operations }, { label: 'Fill in the table on each placement', source: 'user' });
      expect(res.ok).toBe(true);
      expect(h.node(session.state).props.table).toEqual({ $prop: 'rates' });
      const exposed = structuredClone(h.def(session.state).properties.rates);
      await session.undo();
      expect(h.def(session.state).properties.rates).toBeUndefined();
      expect(h.node(session.state).props.table).toEqual(RATES);
      await session.redo();
      expect(h.node(session.state).props.table).toEqual({ $prop: 'rates' });
      expect(h.def(session.state).properties.rates).toEqual(exposed);
    } finally {
      await session.close();
    }
  });
});

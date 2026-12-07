/**
 * A design's default table (#3452): edited in Component Studio one step at a time by row and column ID
 * (`component.setPropDefault` with `tableEdit`), a new table property's starter grid, the table's marks, and what a
 * code component is told it receives.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, InstanceNode, ProjectState, TableValue } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { normalizePropSchema } from '@engine/schema';
import { cellWords } from '@shared/table-cells';
import { toolDefinitions } from '@agent/tools';
import { fieldKey, readField, savedRowName, shownField, tableRowNameEdit, tableStep, typedText } from '@shared/held';
import { tableDefaultKey, tableDefaultOp, tableMarkOp, tableSnippet } from '../../src/renderer/src/lib/default-table';
import { retype } from '../../src/renderer/src/lib/prop-schema';

const home = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });

/** A project component with a table property (given `schema`), placed twice on the home page. */
function placed(schema: Record<string, unknown> = { type: 'table', label: 'Prices' }) {
  const s0 = createStarterState('blank', 'Tables', false);
  const made = applyOperations(s0, [{ type: 'component.create', name: 'Card' }]);
  const { definitionId } = made.results[0] as { definitionId: string };
  let s = applyOperations(made.state, [{ type: 'component.setPropSchema', definitionId, prop: 'prices', schema }]).state;
  const nodes: string[] = [];
  for (let i = 0; i < 2; i++) {
    const put = applyOperations(s, [{ type: 'node.insert', owner: home(s), parentId: null, definitionId }]);
    s = put.state;
    nodes.push(put.results[0].nodeId as string);
  }
  return { state: s, definitionId, nodes };
}

const tableOf = (s: ProjectState, definitionId: string) => s.components[definitionId].properties.prices.default as TableValue;
const words = (t: TableValue) => [t.columns.map((c) => c.label), ...t.rows.map((r) => t.columns.map((c) => cellWords(r.cells[c.id])))];
const step = (definitionId: string, tableEdit: Record<string, unknown>) =>
  ({ type: 'component.setPropDefault', definitionId, prop: 'prices', tableEdit }) as EditOperation;

describe('a new table property', () => {
  const state = createStarterState('blank', 'Tables', false);
  it('starts from a starter grid marked as sample content', () => {
    const schema = normalizePropSchema({ type: 'table', label: 'Prices' }, state, 'prices');
    expect(schema.sampleDefault).toBe(true);
    const t = schema.default as TableValue;
    expect(words(t)).toEqual([
      ['Item', 'Details'],
      ['First item', 'What it includes'],
      ['Second item', 'What it includes'],
      ['Third item', 'What it includes']
    ]);
    // Every column and row has its ID from the start, so the editor's steps can name them.
    for (const x of [...t.columns, ...t.rows]) expect(x.id).toMatch(/^(col|row)_[a-z0-9]+$/);
    expect(new Set([...t.columns, ...t.rows].map((x) => x.id)).size).toBe(5);
  });
  it('keeps a default it is given, and the author’s word on the mark', () => {
    const given = normalizePropSchema({ type: 'table', label: 'Hours', default: { columns: ['Day'], rows: [] } }, state, 'hours');
    expect(given.sampleDefault).toBeUndefined();
    expect((given.default as TableValue).rows).toEqual([]);
    expect(normalizePropSchema({ type: 'table', label: 'Prices', sampleDefault: false }, state, 'prices').sampleDefault).toBeUndefined();
    // The code component's property editor shows a new table's starting rows as sample content, as they are saved,
    // and an author who unticks it saves an explicit false, which the starter grid keeps unmarked.
    const row = retype({ key: 'k', name: 'hours', schema: { type: 'string', label: 'Hours' } }, 'table');
    expect(row.schema.sampleDefault).toBe(true);
    expect(normalizePropSchema(row.schema, state, 'hours').sampleDefault).toBe(true);
    expect(normalizePropSchema({ ...row.schema, sampleDefault: false }, state, 'hours').sampleDefault).toBeUndefined();
    // A required table starts with rows, so it can be added without one.
    expect(
      (normalizePropSchema({ type: 'table', label: 'Prices', required: true }, state, 'prices').default as TableValue).rows
    ).toHaveLength(3);
  });
});

describe('editing a design’s default table by step', () => {
  it('changes the default every placement without its own table shows, one cell at a time', () => {
    const { state, definitionId, nodes } = placed();
    const t = tableOf(state, definitionId);
    const r = applyOperations(state, [
      step(definitionId, { action: 'setCell', rowId: t.rows[0].id, columnId: t.columns[0].id, value: 'Tea' })
    ]);
    expect(words(tableOf(r.state, definitionId))).toEqual([
      ['Item', 'Details'],
      ['Tea', 'What it includes'],
      ['Second item', 'What it includes'],
      ['Third item', 'What it includes']
    ]);
    // The IDs stay, so the next step still names the same row and column.
    expect(tableOf(r.state, definitionId).rows.map((x) => x.id)).toEqual(t.rows.map((x) => x.id));
    for (const n of nodes)
      expect(Object.hasOwn((r.state.pages[r.state.site.homePageId].nodes[n] as InstanceNode).props, 'prices')).toBe(false);
  });

  it('keeps a typed cell when a structural step lands after it, and returns new IDs', () => {
    const { state, definitionId } = placed();
    const t = tableOf(state, definitionId);
    let s = applyOperations(state, [
      step(definitionId, { action: 'setCell', rowId: t.rows[1].id, columnId: t.columns[1].id, value: '**Two** cups' })
    ]).state;
    const added = applyOperations(s, [step(definitionId, { action: 'insertRow', cells: ['Fourth item', 'More'] })]);
    expect(added.results[0].rowId).toMatch(/^row_/);
    s = added.state;
    const col = applyOperations(s, [step(definitionId, { action: 'insertColumn', value: 'Price' })]);
    expect(col.results[0].columnId).toMatch(/^col_/);
    s = applyOperations(col.state, [step(definitionId, { action: 'moveRow', rowId: added.results[0].rowId as string, index: 0 })]).state;
    expect(words(tableOf(s, definitionId))).toEqual([
      ['Item', 'Details', 'Price'],
      ['Fourth item', 'More', ''],
      ['First item', 'What it includes', ''],
      ['Second item', 'Two cups', ''],
      ['Third item', 'What it includes', '']
    ]);
    // The cell keeps its formatting, not only its words.
    const done = tableOf(s, definitionId);
    expect(done.rows.find((x) => x.id === t.rows[1].id)!.cells[t.columns[1].id]).toEqual([
      { text: 'Two', strong: true },
      { text: ' cups' }
    ]);
  });

  it('leaves a placement with its own table as it is', () => {
    const { state, definitionId, nodes } = placed();
    const t = tableOf(state, definitionId);
    const own = applyOperations(state, [
      {
        type: 'instance.editTable',
        owner: home(state),
        nodeId: nodes[0],
        prop: 'prices',
        action: 'setCell',
        rowId: t.rows[0].id,
        columnId: t.columns[0].id,
        value: 'Mine'
      }
    ]).state;
    const s = applyOperations(own, [step(definitionId, { action: 'removeRow', rowId: t.rows[0].id })]).state;
    expect(tableOf(s, definitionId).rows).toHaveLength(2);
    const kept = (s.pages[s.site.homePageId].nodes[nodes[0]] as InstanceNode).props.prices as TableValue;
    expect(words(kept).slice(1)).toEqual([
      ['Mine', 'What it includes'],
      ['Second item', 'What it includes'],
      ['Third item', 'What it includes']
    ]);
  });

  it('refuses a step on a row or column that has gone, a step beside a whole value, and a step on another type', () => {
    const { state, definitionId } = placed();
    const t = tableOf(state, definitionId);
    const gone = applyOperations(state, [step(definitionId, { action: 'removeRow', rowId: t.rows[0].id })]).state;
    expect(() =>
      applyOperations(gone, [step(definitionId, { action: 'setCell', rowId: t.rows[0].id, columnId: t.columns[0].id, value: 'Late' })])
    ).toThrow(/row/);
    expect(() =>
      applyOperations(state, [
        {
          type: 'component.setPropDefault',
          definitionId,
          prop: 'prices',
          value: { columns: ['A'], rows: [] },
          tableEdit: { action: 'insertRow' }
        } as EditOperation
      ])
    ).toThrow(/not both/);
    expect(() =>
      applyOperations(state, [step(definitionId, { action: 'setCell', rowId: t.rows[1].id, columnId: 'col_gone', value: 'Late' })])
    ).toThrow(/column/);
    const text = applyOperations(state, [
      { type: 'component.setPropSchema', definitionId, prop: 'title', schema: { type: 'string', label: 'Title', default: 'Hi' } }
    ]).state;
    expect(() =>
      applyOperations(text, [
        { type: 'component.setPropDefault', definitionId, prop: 'title', tableEdit: { action: 'insertRow' } } as EditOperation
      ])
    ).toThrow(/not a table property/);
  });

  it('keeps the last row of a required default table', () => {
    const { state, definitionId } = placed({
      type: 'table',
      label: 'Prices',
      required: true,
      default: { columns: ['Item'], rows: [['Tea']] }
    });
    const row = tableOf(state, definitionId).rows[0].id;
    expect(() => applyOperations(state, [step(definitionId, { action: 'removeRow', rowId: row })])).toThrow(/required/);
  });

  it('is an operation the editor sends, never one offered to a model', () => {
    const { state, definitionId } = placed();
    const t = tableOf(state, definitionId);
    expect(
      validateOperation(
        tableDefaultOp(definitionId, 'prices', { action: 'setCell', rowId: t.rows[0].id, columnId: t.columns[0].id, value: 'Tea' })
      )
    ).toEqual({ ok: true, op: expect.anything() });
    expect(validateOperation(step(definitionId, { action: 'setCell', bogus: 1 })).ok).toBe(false);
    const sent = applyOperations(state, [
      tableDefaultOp(definitionId, 'prices', { action: 'renameColumn', columnId: t.columns[0].id, value: 'Plan' })
    ]).state;
    expect(tableOf(sent, definitionId).columns[0].label).toBe('Plan');
    const apply = toolDefinitions().find((d) => d.name === 'apply_operations')!;
    expect(JSON.stringify(apply.parameters)).toContain('component.setPropDefault');
    expect(JSON.stringify(apply.parameters)).not.toContain('tableEdit');
    // A model still sends the new default whole, every time.
    expect(validateOperation({ type: 'component.setPropDefault', definitionId, prop: 'prices' }).ok).toBe(true);
    expect(() => applyOperations(state, [{ type: 'component.setPropDefault', definitionId, prop: 'prices' } as EditOperation])).toThrow(
      /needs the new default/
    );
    const found: Array<{ required?: string[] }> = [];
    const walk = (v: unknown) => {
      if (!v || typeof v !== 'object') return;
      const o = v as { properties?: { type?: { const?: string } }; required?: string[] };
      if (o.properties?.type?.const === 'component.setPropDefault') found.push(o);
      for (const x of Object.values(v)) walk(x);
    };
    walk(apply.parameters);
    expect(found).toHaveLength(1);
    expect(found[0].required).toContain('value');
  });
});

describe('a default table cell as a typed field', () => {
  it('reads the cell or column a step types in, and holds no structural step', () => {
    const { state, definitionId } = placed();
    const t = tableOf(state, definitionId);
    const cell = step(definitionId, { action: 'setCell', rowId: t.rows[0].id, columnId: t.columns[1].id, value: 'Typed' });
    const name = step(definitionId, { action: 'renameColumn', columnId: t.columns[1].id, value: 'Notes' });
    expect(readField(state, cell)).toMatchObject({
      found: true,
      value: { value: [{ text: 'What it includes' }], nameColumnId: t.columns[0].id }
    });
    expect(readField(state, name)).toMatchObject({ found: true, value: { value: 'Details' } });
    expect(shownField(cell, (readField(state, cell) as { value: unknown }).value)).toBe('What it includes');
    expect(typedText(cell)).toBe('Typed');
    expect(tableStep(cell)).toMatchObject({ action: 'setCell' });
    expect(readField(state, step(definitionId, { action: 'insertRow' }))).toBeNull();
    // Each cell is its own field; typing more in the same cell is the same field.
    const other = step(definitionId, { action: 'setCell', rowId: t.rows[1].id, columnId: t.columns[1].id, value: 'Typed' });
    expect(fieldKey([cell])).not.toBe(fieldKey([other]));
    expect(fieldKey([cell])).not.toBe(
      fieldKey([step(definitionId, { action: 'setCell', rowId: t.rows[0].id, columnId: t.columns[0].id, value: 'Typed' })])
    );
    expect(fieldKey([cell])).toBe(
      fieldKey([step(definitionId, { action: 'setCell', rowId: t.rows[0].id, columnId: t.columns[1].id, value: 'More' })])
    );
    // A row removed meanwhile is gone, not another row's cell.
    const without = applyOperations(state, [step(definitionId, { action: 'removeRow', rowId: t.rows[0].id })]).state;
    expect(readField(without, cell)).toEqual({ found: false, what: 'table row' });
  });

  it('knows its row by its first cell, as a placement’s cell does', () => {
    const { state, definitionId } = placed();
    const t = tableOf(state, definitionId);
    const cell = step(definitionId, { action: 'setCell', rowId: t.rows[0].id, columnId: t.columns[1].id, value: 'Typed' });
    const before = [(readField(state, cell) as { value: unknown }).value];
    const renamed = applyOperations(state, [
      step(definitionId, { action: 'setCell', rowId: t.rows[0].id, columnId: t.columns[0].id, value: 'Tea' })
    ]).state;
    const after = [(readField(renamed, cell) as { value: unknown }).value];
    const rowName = tableRowNameEdit([cell], before, after);
    expect(rowName && tableStep(rowName)).toMatchObject({ action: 'setCell', rowId: t.rows[0].id, columnId: t.columns[0].id });
    expect(savedRowName('Tea', rowName!, renamed)).toBe(true);
    expect(savedRowName('Coffee', rowName!, renamed)).toBe(false);
  });
});

describe('the default table’s controls', () => {
  it('joins typing in one cell into one undo step, and keeps structural steps apart', () => {
    expect(tableDefaultKey('d', 'p', { action: 'setCell', rowId: 'row_a', columnId: 'col_b' })).toBe('d:default:p:row_a:col_b');
    expect(tableDefaultKey('d', 'p', { action: 'renameColumn', columnId: 'col_b' })).toBe('d:default:p:column:col_b');
    expect(tableDefaultKey('d', 'p', { action: 'insertRow' })).toBeUndefined();
  });

  it('switches the sample and published marks on the schema, and only on a table', () => {
    const { state, definitionId } = placed();
    const def = state.components[definitionId] as ComponentDefinition;
    expect(tableMarkOp(def, 'prices', 'sampleDefault', true)).toBeNull();
    const off = tableMarkOp(def, 'prices', 'sampleDefault', false)!;
    let s = applyOperations(state, [off]).state;
    expect(s.components[definitionId].properties.prices.sampleDefault).toBeUndefined();
    // The default stays as it was: only the mark changes.
    expect(tableOf(s, definitionId)).toEqual(tableOf(state, definitionId));
    s = applyOperations(s, [tableMarkOp(s.components[definitionId], 'prices', 'published', true)!]).state;
    expect(s.components[definitionId].properties.prices).toMatchObject({ published: true });
    s = applyOperations(s, [tableMarkOp(s.components[definitionId], 'prices', 'published', false)!]).state;
    expect(s.components[definitionId].properties.prices).not.toHaveProperty('published');
    expect(tableMarkOp(def, 'missing', 'published', true)).toBeNull();
  });

  it('gives a code component a snippet that shows the property with the runtime Table', () => {
    expect(tableSnippet('hours')).toBe(
      "<script>\n  import Table from '../runtime/Table.svelte';\n\n  let { hours } = $props();\n</script>\n\n<Table table={hours} />\n"
    );
    // Names that would not compile, or would shadow the import, give the generic one.
    for (const bad of ['default', 'Table', 'class', '2col', 'prototype']) expect(tableSnippet(bad)).toContain('<Table table={table} />');
    // A name that is not yet a valid one still gives code that compiles.
    expect(tableSnippet('')).toContain('<Table table={table} />');
  });
});

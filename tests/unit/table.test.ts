/**
 * The data table (issue #179): its stored value, the one-step edits the inspector and the AI make by row and column
 * ID, the Foundation section that shows it, and what the agent and the held-edit check read of it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ComponentDefinition, InstanceNode, ProjectState, RichSpan, TableValue } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { catalogueComponent, getTheme, searchCatalogue } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { EngineError } from '@engine/tree';
import { normalizePropSchema } from '@engine/schema';
import { TABLE_LIMITS, editTable, normalizeTable as normalizeWith, tableSeen, type TableEdit } from '@engine/table';
import { tableCell } from '@engine/values';
import { cellWords } from '@shared/table-cells';
import { validateState } from '@pipeline/validate';
import { isSampleFinding, samplePlace } from '@pipeline/sample-content';
import { generateProject, resolveTable, RUNTIME_DIR } from '@generator/index';
import { tableMarkdown } from '@generator/markdown';
import { shownTable } from '@generator/table-content';
import { pageCopySlots } from '@engine/editorial-pages';
import { defFile } from '@shared/component-paths';
import { TABLE_FILE } from '@generator/table';
import { compactPropsSchema, hasOpenSchema, propJsonSchema } from '@agent/propschema';
import { findForbiddenShapes, toStrictSchema } from '@agent/strict-schema';
import { selectionTools } from '@agent/selection';
import { agentProps, compactNode, catalogueIndex } from '@agent/context';
import { OP_REACH } from '@agent/scope';
import { describeOps } from '@agent/report';
import { checkHeld, fieldKey, readField, savedRowName, shownField, tableRowNameEdit, typedText } from '@shared/held';
import {
  ALIGN_OPTIONS,
  addColumnNote,
  addRowNote,
  cellSource,
  cellText,
  columnAlignment,
  focusAfterRemove,
  readTable,
  removeColumnNote,
  rowTitle,
  tableCount,
  tableMoveAnnouncement,
  tableMoveFocus
} from '@shared/table-editor';
import { checkSvelteSource } from '../../src/main/codecheck';
import { ProjectSession } from '../../src/main/project/session';

/** A cell as stored: its words as one plain span, nothing at all when it has none. */
const cell = (text: string) => (text ? [{ text }] : []);
/** A row's cells as stored, from their words (a cell already stored is kept). */
const spanned = (cells: Record<string, string | RichSpan[]>): Record<string, RichSpan[]> =>
  Object.fromEntries(Object.entries(cells).map(([k, v]) => [k, typeof v === 'string' ? cell(v) : v]));
/** Each cell's words, keyed as stored. */
const words = (cells: Record<string, unknown>) => Object.fromEntries(Object.entries(cells).map(([k, v]) => [k, cellWords(v)]));
const PROJECT = createStarterState('business', 'Cells', false);
/** A table normalized as the engine does, its cells' links checked against a starter project. */
const normalizeTable = (v: unknown, label: string) => normalizeWith(v, label, tableCell(PROJECT));
const editStep = (v: unknown, step: TableEdit, label: string) => editTable(v, step, label, tableCell(PROJECT));

const TIMETABLE = {
  columns: [
    { id: 'col_day', label: 'Day' },
    { id: 'col_workshop', label: 'Workshop' },
    { id: 'col_time', label: 'Start time' }
  ],
  rows: [
    { id: 'row_1', cells: spanned({ col_day: 'Monday', col_workshop: 'Wheel throwing', col_time: '10:00' }) },
    { id: 'row_2', cells: spanned({ col_day: 'Wednesday', col_workshop: 'Hand building', col_time: '18:30' }) },
    { id: 'row_3', cells: spanned({ col_day: 'Saturday', col_workshop: 'Glazing', col_time: '09:30' }) }
  ]
} satisfies TableValue;

const refused = (run: () => unknown) => {
  try {
    run();
  } catch (e) {
    expect(e).toBeInstanceOf(EngineError);
    return (e as Error).message;
  }
  throw new Error('Expected the engine to refuse this');
};

/** A business starter with a Data table placed on the About page, through the same operation Insert uses. */
function withTable(): { s: ProjectState; owner: { kind: 'page'; id: string }; nodeId: string } {
  const s0 = createStarterState('business', 'Clay Studio', false);
  const about = Object.values(s0.pages).find((p) => p.route === '/about/')!;
  const owner = { kind: 'page' as const, id: about.id };
  const r = applyOperations(s0, [{ type: 'node.insert', owner, componentId: 'data.table' }]);
  return { s: r.state, owner, nodeId: r.results[0].nodeId as string };
}

const tableOf = (s: ProjectState, owner: { id: string }, nodeId: string) =>
  (s.pages[owner.id].nodes[nodeId] as InstanceNode).props.table as TableValue;
const edit = (
  nodeId: string,
  owner: { kind: 'page'; id: string },
  step: Omit<Extract<EditOperation, { type: 'instance.editTable' }>, 'type' | 'owner' | 'nodeId' | 'prop'>
): EditOperation => ({
  type: 'instance.editTable',
  owner,
  nodeId,
  prop: 'table',
  ...step
});

describe('table values', () => {
  it('stores the short form models write with an ID for every column and row, and cells keyed by column', () => {
    const t = normalizeTable({ columns: ['Day', 'Workshop'], rows: [['Monday', 'Clay'], ['Friday']] }, 'Table');
    expect(t.columns.map((c) => c.label)).toEqual(['Day', 'Workshop']);
    expect(t.columns.every((c) => /^col_[a-z0-9]+$/.test(c.id))).toBe(true);
    expect(t.rows.every((r) => /^row_[a-z0-9]+$/.test(r.id))).toBe(true);
    expect(new Set(t.columns.map((c) => c.id)).size).toBe(2);
    expect(new Set(t.rows.map((r) => r.id)).size).toBe(2);
    const [day, workshop] = t.columns.map((c) => c.id);
    expect(t.rows.map((r) => words(r.cells))).toEqual([
      { [day]: 'Monday', [workshop]: 'Clay' },
      { [day]: 'Friday', [workshop]: '' }
    ]);
    expect(t.rows[1].cells[workshop]).toEqual([]);
  });

  it('keeps the IDs it is given, and is unchanged when normalized again', () => {
    expect(normalizeTable(TIMETABLE, 'Table')).toEqual(TIMETABLE);
    expect(normalizeTable(normalizeTable(TIMETABLE, 'Table'), 'Table')).toEqual(TIMETABLE);
  });

  it('turns numbers into text and line breaks into spaces', () => {
    const t = normalizeTable({ columns: ['Size'], rows: [[12], ['two\nlines']] }, 'Table');
    expect(t.rows.map((r) => Object.values(r.cells)[0])).toEqual([cell('12'), cell('two lines')]);
  });

  it.each([
    ['no columns', { columns: [], rows: [] }, 'at least one column'],
    ['a column with no name', { columns: ['Day', '  '], rows: [] }, 'every column needs a name'],
    ['a row with more cells than columns', { columns: ['Day'], rows: [['Monday', 'extra']] }, 'has 2 cells, but the table has 1 column'],
    [
      'a cell under a column the table does not have',
      { columns: [{ id: 'col_a', label: 'A' }], rows: [{ id: 'row_1', cells: spanned({ col_b: 'lost' }) }] },
      'no column has the ID "col_b"'
    ],
    [
      'a column ID used twice',
      {
        columns: [
          { id: 'col_a', label: 'A' },
          { id: 'col_a', label: 'B' }
        ],
        rows: []
      },
      'used twice'
    ],
    [
      'a row ID used twice',
      {
        columns: ['A'],
        rows: [
          { id: 'row_1', cells: spanned({}) },
          { id: 'row_1', cells: spanned({}) }
        ]
      },
      'used twice'
    ],
    ['an ID in the wrong form', { columns: [{ id: 'assetId', label: 'A' }], rows: [] }, 'is not a valid ID'],
    [
      'too many columns',
      { columns: Array.from({ length: TABLE_LIMITS.columns + 1 }, (_, i) => `C${i}`), rows: [] },
      `at most ${TABLE_LIMITS.columns} columns`
    ],
    [
      'far too many columns',
      { columns: Array.from({ length: TABLE_LIMITS.columns + 5 }, (_, i) => `C${i}`), rows: [] },
      `at most ${TABLE_LIMITS.columns} columns`
    ],
    ['a cell that is not text', { columns: ['A'], rows: [[{ text: 'x' }]] }, 'expected text'],
    ['a row object with keys a row does not have', { columns: ['Day'], rows: [{ Day: 'Friday' }] }, '"Day" is not part of a row'],
    [
      'a column object with keys a column does not have',
      { columns: [{ label: 'Day', width: 2 }], rows: [] },
      '"width" is not part of a column'
    ],
    ['a table with keys a table does not have', { columns: ['Day'], rows: [], caption: 'x' }, '"caption" is not part of a table'],
    [
      'a shortened view written back as the whole table',
      {
        columns: [{ id: 'col_a', label: 'A' }],
        rows: [{ id: 'row_1', cells: ['x…'] }],
        cellsClipped: true,
        note: 'Long cells are shortened'
      },
      'shortened view'
    ],
    [
      'too many rows',
      { columns: ['A'], rows: Array.from({ length: TABLE_LIMITS.rows + 1 }, () => ['x']) },
      `at most ${TABLE_LIMITS.rows} rows`
    ],
    ['a cell that is too long', { columns: ['A'], rows: [['x'.repeat(TABLE_LIMITS.cell + 1)]] }, `longer than ${TABLE_LIMITS.cell}`],
    ['something that is not a table', ['Day', 'Workshop'], 'expected a table']
  ])('refuses %s, losing nothing silently', (_name, value, message) => {
    expect(refused(() => normalizeTable(value, 'Table'))).toContain(message);
  });
});

describe('table edits by ID', () => {
  it('builds the timetable from Insert, then adds, renames, reorders and removes while every other cell stays put', () => {
    const { s: s0, owner, nodeId } = withTable();
    expect(tableOf(s0, owner, nodeId)).toEqual(TIMETABLE);
    const added = applyOperations(s0, [edit(nodeId, owner, { action: 'insertRow', cells: ['Friday', 'Raku', '17:00'] })]);
    const rowId = added.results[0].rowId as string;
    expect(rowId).toMatch(/^row_/);
    let s = added.state;
    expect(tableOf(s, owner, nodeId).rows.at(-1)).toEqual({
      id: rowId,
      cells: spanned({ col_day: 'Friday', col_workshop: 'Raku', col_time: '17:00' })
    });
    s = applyOperations(s, [edit(nodeId, owner, { action: 'renameColumn', columnId: 'col_time', value: 'Starts' })]).state;
    s = applyOperations(s, [edit(nodeId, owner, { action: 'moveColumn', columnId: 'col_time', index: 0 })]).state;
    s = applyOperations(s, [edit(nodeId, owner, { action: 'moveRow', rowId, index: 0 })]).state;
    s = applyOperations(s, [edit(nodeId, owner, { action: 'removeColumn', columnId: 'col_workshop' })]).state;
    const t = tableOf(s, owner, nodeId);
    expect(t.columns).toEqual([
      { id: 'col_time', label: 'Starts' },
      { id: 'col_day', label: 'Day' }
    ]);
    expect(t.rows).toEqual([
      { id: rowId, cells: spanned({ col_day: 'Friday', col_time: '17:00' }) },
      { id: 'row_1', cells: spanned({ col_day: 'Monday', col_time: '10:00' }) },
      { id: 'row_2', cells: spanned({ col_day: 'Wednesday', col_time: '18:30' }) },
      { id: 'row_3', cells: spanned({ col_day: 'Saturday', col_time: '09:30' }) }
    ]);
    const withColumn = applyOperations(s, [edit(nodeId, owner, { action: 'insertColumn', index: 1 })]);
    const columnId = withColumn.results[0].columnId as string;
    expect(columnId).toMatch(/^col_/);
    const grown = tableOf(withColumn.state, owner, nodeId);
    expect(grown.columns.map((c) => c.label)).toEqual(['Starts', 'Column 3', 'Day']);
    expect(grown.rows.every((r) => r.cells[columnId].length === 0 && r.cells.col_day.length && r.cells.col_time.length)).toBe(true);
    const removed = applyOperations(withColumn.state, [edit(nodeId, owner, { action: 'removeRow', rowId: 'row_2' })]).state;
    expect(tableOf(removed, owner, nodeId).rows.map((r) => r.id)).toEqual([rowId, 'row_1', 'row_3']);
    // The starter's sections still waiting for their pictures aside, and the Business starter's own sample text (#1640),
    // the edits leave no problem. The edited table is no longer its design's sample; the heading and caption, left as
    // Foundation marks them (#1641), still are.
    expect(validateState(removed).filter((d) => d.severity !== 'info' && d.code !== 'IMAGE_UNFILLED' && !isSampleFinding(d))).toEqual([]);
    const named = validateState(removed).filter((d) => isSampleFinding(d) && d.nodeId === nodeId);
    expect(named.map((d) => (samplePlace(d) as { prop: string }).prop).sort()).toEqual(['caption', 'heading']);
  });

  it('keeps a cell typed just before its column was moved: each step names its cell, never the whole table', () => {
    const { s: s0, owner, nodeId } = withTable();
    // The inspector sends the blur's cell edit, then the click's move, each built from the same older view.
    const s = applyOperations(s0, [edit(nodeId, owner, { action: 'setCell', rowId: 'row_2', columnId: 'col_time', value: '19:00' })]).state;
    const after = applyOperations(s, [edit(nodeId, owner, { action: 'moveColumn', columnId: 'col_time', index: 0 })]).state;
    const t = tableOf(after, owner, nodeId);
    expect(t.columns[0].id).toBe('col_time');
    expect(words(t.rows[1].cells)).toEqual({ col_day: 'Wednesday', col_workshop: 'Hand building', col_time: '19:00' });
    expect(t.rows[0].cells).toEqual(TIMETABLE.rows[0].cells);
  });

  it('refuses a step whose row or column has gone, instead of bringing it back', () => {
    const { s: s0, owner, nodeId } = withTable();
    const s = applyOperations(s0, [edit(nodeId, owner, { action: 'removeColumn', columnId: 'col_time' })]).state;
    expect(
      refused(() => applyOperations(s, [edit(nodeId, owner, { action: 'setCell', rowId: 'row_1', columnId: 'col_time', value: '11:00' })]))
    ).toContain('no column has the ID "col_time"');
    expect(refused(() => applyOperations(s, [edit(nodeId, owner, { action: 'removeRow', rowId: 'row_9' })]))).toContain(
      'no row has the ID "row_9"'
    );
    expect(tableOf(s, owner, nodeId).columns.map((c) => c.id)).toEqual(['col_day', 'col_workshop']);
  });

  it('keeps one column, the size limits and named columns', () => {
    const { s: s0, owner, nodeId } = withTable();
    let s = applyOperations(s0, [
      edit(nodeId, owner, { action: 'removeColumn', columnId: 'col_time' }),
      edit(nodeId, owner, { action: 'removeColumn', columnId: 'col_workshop' })
    ]).state;
    expect(refused(() => applyOperations(s, [edit(nodeId, owner, { action: 'removeColumn', columnId: 'col_day' })]))).toContain(
      'at least one column'
    );
    expect(refused(() => applyOperations(s, [edit(nodeId, owner, { action: 'renameColumn', columnId: 'col_day', value: '' })]))).toContain(
      'needs a name'
    );
    const wide = { columns: Array.from({ length: TABLE_LIMITS.columns }, (_, i) => `C${i}`), rows: [] };
    const sWide = applyOperations(s, [{ type: 'instance.setProp', owner, nodeId, prop: 'table', value: wide }]).state;
    expect(refused(() => applyOperations(sWide, [edit(nodeId, owner, { action: 'insertColumn' })]))).toContain(
      `at most ${TABLE_LIMITS.columns} columns`
    );
    const full = { columns: ['A'], rows: Array.from({ length: TABLE_LIMITS.rows }, () => ['x']) };
    s = applyOperations(s, [{ type: 'instance.setProp', owner, nodeId, prop: 'table', value: full }]).state;
    expect(refused(() => applyOperations(s, [edit(nodeId, owner, { action: 'insertRow' })]))).toContain(
      `at most ${TABLE_LIMITS.rows} rows`
    );
  });

  it('edits the definition’s table for a placement that has none of its own', () => {
    const { s: s0, owner, nodeId } = withTable();
    delete (s0.pages[owner.id].nodes[nodeId] as InstanceNode).props.table;
    const s = applyOperations(s0, [
      edit(nodeId, owner, { action: 'setCell', rowId: 'row_3', columnId: 'col_workshop', value: 'Raku' })
    ]).state;
    expect(tableOf(s, owner, nodeId).rows.map((r) => cellWords(r.cells.col_workshop))).toEqual(['Wheel throwing', 'Hand building', 'Raku']);
    // The definition's own table, which other placements show, is unchanged.
    const def = s.components[(s.pages[owner.id].nodes[nodeId] as InstanceNode).definitionId];
    expect(def.properties.table.default).toEqual(TIMETABLE);
  });

  it('needs the text it writes: a missing value never clears a cell, and "" does', () => {
    const { s, owner, nodeId } = withTable();
    expect(refused(() => applyOperations(s, [edit(nodeId, owner, { action: 'setCell', rowId: 'row_2', columnId: 'col_time' })]))).toContain(
      'setCell needs a value'
    );
    expect(refused(() => applyOperations(s, [edit(nodeId, owner, { action: 'renameColumn', columnId: 'col_time' })]))).toContain(
      'renameColumn needs a value'
    );
    const cleared = applyOperations(s, [edit(nodeId, owner, { action: 'setCell', rowId: 'row_2', columnId: 'col_time', value: '' })]).state;
    expect(tableOf(cleared, owner, nodeId).rows[1].cells.col_time).toEqual([]);
  });

  it('reports a damaged saved table, and editing it keeps what can be read', () => {
    const { s: s0, owner, nodeId } = withTable();
    const node = s0.pages[owner.id].nodes[nodeId] as InstanceNode;
    node.props.table = {
      ...TIMETABLE,
      columns: [...TIMETABLE.columns, null],
      rows: [TIMETABLE.rows[0], null, { ...TIMETABLE.rows[1], cells: spanned({ ...TIMETABLE.rows[1].cells, col_gone: 'x' }) }]
    };
    expect(
      validateState(s0)
        .filter((d) => d.code === 'TABLE_DAMAGED')
        .map((d) => d.nodeId)
    ).toEqual([nodeId]);
    const s = applyOperations(s0, [edit(nodeId, owner, { action: 'setCell', rowId: 'row_2', columnId: 'col_time', value: '19:00' })]).state;
    expect(tableOf(s, owner, nodeId)).toEqual({
      columns: TIMETABLE.columns,
      rows: [TIMETABLE.rows[0], { ...TIMETABLE.rows[1], cells: spanned({ ...TIMETABLE.rows[1].cells, col_time: '19:00' }) }]
    });
    expect(validateState(s).filter((d) => d.code === 'TABLE_DAMAGED')).toEqual([]);
    // Cells saved in column order follow their own column past a damaged one, and a bare row of texts is kept.
    node.props.table = {
      columns: [TIMETABLE.columns[0], null, TIMETABLE.columns[2]],
      rows: [{ id: 'row_1', cells: ['Monday', 'orphan', '10:00'] }, ['Friday', 'lost', '17:00']]
    };
    const realigned = tableOf(
      applyOperations(s0, [edit(nodeId, owner, { action: 'renameColumn', columnId: 'col_time', value: 'Starts' })]).state,
      owner,
      nodeId
    );
    expect(realigned.rows.map((r) => words(r.cells))).toEqual([
      { col_day: 'Monday', col_time: '10:00' },
      { col_day: 'Friday', col_time: '17:00' }
    ]);
    // A saved cell that is not text reads as empty, in a bare row or under a column ID, so the rest stays editable.
    node.props.table = {
      columns: TIMETABLE.columns,
      rows: [['Monday', {}, '10:00'], { id: 'row_2', cells: spanned({ col_day: 'Friday', col_workshop: [], col_time: '17:00' }) }]
    };
    const blanked = tableOf(
      applyOperations(s0, [edit(nodeId, owner, { action: 'setCell', rowId: 'row_2', columnId: 'col_workshop', value: 'Raku' })]).state,
      owner,
      nodeId
    );
    expect(blanked.rows.map((r) => Object.values(r.cells).map(cellWords))).toEqual([
      ['Monday', '', '10:00'],
      ['Friday', 'Raku', '17:00']
    ]);
    // A row saved with its cells in column order keeps them when another step is applied, and is reported until then.
    node.props.table = { columns: TIMETABLE.columns, rows: [{ id: 'row_1', cells: ['Monday', 'Clay', '10:00'] }] };
    expect(validateState(s0).filter((d) => d.code === 'TABLE_DAMAGED')).toHaveLength(1);
    const renamed = applyOperations(s0, [edit(nodeId, owner, { action: 'renameColumn', columnId: 'col_time', value: 'Starts' })]).state;
    expect(tableOf(renamed, owner, nodeId).rows).toEqual([
      { id: 'row_1', cells: spanned({ col_day: 'Monday', col_workshop: 'Clay', col_time: '10:00' }) }
    ]);
  });

  it('opens a project whose saved table holds a value that cannot even be named', () => {
    const { s: s0, owner, nodeId } = withTable();
    const node = s0.pages[owner.id].nodes[nodeId] as InstanceNode;
    node.props.table = { columns: [{ id: { toString: null }, label: 'Day' }], rows: [] };
    expect(() => validateState(s0)).not.toThrow();
    expect(validateState(s0).find((d) => d.code === 'TABLE_DAMAGED')?.message).toContain('"an object" is not a valid ID');
  });

  it('refuses a table step on a property that is not a table', () => {
    const { s, owner, nodeId } = withTable();
    expect(
      refused(() => applyOperations(s, [{ ...edit(nodeId, owner, { action: 'insertRow' }), prop: 'caption' } as EditOperation]))
    ).toContain('not a table property');
  });

  it('applies the same pure step the engine uses', () => {
    const r = editStep(TIMETABLE, { action: 'moveRow', rowId: 'row_3', index: 0 }, 'Table');
    expect(r.value.rows.map((x) => x.id)).toEqual(['row_3', 'row_1', 'row_2']);
    expect(editStep(TIMETABLE, { action: 'moveRow', rowId: 'row_1', index: 1 }, 'Table').value.rows.map((x) => x.id)).toEqual([
      'row_2',
      'row_1',
      'row_3'
    ]);
    expect(editStep(TIMETABLE, { action: 'moveColumn', columnId: 'col_day', index: 9 }, 'Table').value.columns.map((x) => x.id)).toEqual([
      'col_workshop',
      'col_time',
      'col_day'
    ]);
    expect(TIMETABLE.rows.map((x) => x.id)).toEqual(['row_1', 'row_2', 'row_3']);
  });

  it('is an operation the run authority treats as a change to one element', () => {
    expect(OP_REACH['instance.editTable']).toBe('node');
    expect(
      validateOperation({ type: 'instance.editTable', owner: { kind: 'page', id: 'p' }, nodeId: 'n', prop: 'table', action: 'explode' }).ok
    ).toBe(false);
    expect(
      validateOperation({
        type: 'instance.editTable',
        owner: { kind: 'page', id: 'p' },
        nodeId: 'n',
        prop: 'table',
        action: 'insertRow',
        cells: ['a']
      }).ok
    ).toBe(true);
    expect(
      validateOperation({
        type: 'instance.editTable',
        owner: { kind: 'page', id: 'p' },
        nodeId: 'n',
        prop: 'table',
        action: 'moveRow',
        rowId: 'row_1',
        index: -1
      }).ok
    ).toBe(false);
  });
});

describe('duplicating and importing rows', () => {
  const step = (e: TableEdit, from: TableValue = TIMETABLE) => editStep(from, e, 'Table').value;
  const grid = (t: TableValue) => t.rows.map((r) => t.columns.map((c) => cellWords(r.cells[c.id])));
  const names = (t: TableValue) => t.columns.map((c) => c.label);

  it('copies a row right after itself, with its own ID and the same cells', () => {
    const linked: TableValue = {
      ...TIMETABLE,
      rows: [{ id: 'row_1', cells: { ...TIMETABLE.rows[0].cells, col_workshop: [{ text: 'Wheel', strong: true }] } }, TIMETABLE.rows[1]]
    };
    const r = editStep(linked, { action: 'duplicateRow', rowId: 'row_1' }, 'Table');
    expect(r.value.rows.map((x) => x.id)).toEqual(['row_1', r.rowId, 'row_2']);
    expect(r.rowId).not.toBe('row_1');
    expect(r.value.rows[1].cells).toEqual(r.value.rows[0].cells);
    const middle = editStep(TIMETABLE, { action: 'duplicateRow', rowId: 'row_2' }, 'Table');
    expect(middle.value.rows.map((x) => x.id)).toEqual(['row_1', 'row_2', middle.rowId, 'row_3']);
    const full = {
      ...TIMETABLE,
      rows: Array.from({ length: TABLE_LIMITS.rows }, (_, i) => ({ id: `row_${i}`, cells: spanned({ col_day: 'x' }) }))
    };
    expect(refused(() => step({ action: 'duplicateRow', rowId: 'row_0' }, full))).toContain(`at most ${TABLE_LIMITS.rows} rows`);
    expect(refused(() => step({ action: 'duplicateRow', rowId: 'row_gone' }))).toContain('no row has the ID');
  });

  it('adds rows after its own as plain words, padding short ones and dropping blank cells past the last column', () => {
    const r = editStep(
      TIMETABLE,
      {
        action: 'importRows',
        rows: [
          ['Friday', '*Subject to change'],
          ['*optional*', '[Menu](/missing/)', '5* hotel', '', '']
        ]
      },
      'Table'
    );
    expect(r.value.rows.slice(0, 3)).toEqual(TIMETABLE.rows);
    expect(grid(r.value).slice(3)).toEqual([
      ['Friday', '*Subject to change', ''],
      ['*optional*', '[Menu](/missing/)', '5* hotel']
    ]);
    expect(r.value.rows[4].cells.col_day).toEqual([{ text: '*optional*' }]);
    expect(r.rowId).toBe(r.value.rows[3].id);
    expect(new Set(r.value.rows.map((x) => x.id)).size).toBe(5);
  });

  it('adds under headers only when they name the columns in order', () => {
    const rows = [['Friday', 'Raku', '17:00']];
    expect(grid(step({ action: 'importRows', rows, headers: ['day', ' Workshop ', 'Start time', ''] }))).toHaveLength(4);
    expect(refused(() => step({ action: 'importRows', rows, headers: ['Workshop', 'Day', 'Start time'] }))).toContain('choose Replace');
    expect(refused(() => step({ action: 'importRows', rows: [['a', 'b', 'c', 'd']] }))).toContain(
      'has 4 cells, but the table has 3 columns'
    );
  });

  it('replaces the rows, keeping the columns unless headers name new ones', () => {
    const kept = step({ action: 'importRows', mode: 'replace', rows: [['Friday', 'Raku']] });
    expect(kept.columns).toEqual(TIMETABLE.columns);
    expect(grid(kept)).toEqual([['Friday', 'Raku', '']]);
    const aligned: TableValue = {
      ...TIMETABLE,
      columns: TIMETABLE.columns.map((c) => (c.id === 'col_time' ? { ...c, align: 'end' as const } : c))
    };
    const named = step({ action: 'importRows', mode: 'replace', headers: ['start time', 'Price'], rows: [['17:00', '£20']] }, aligned);
    expect(named.columns[0]).toEqual({ id: 'col_time', label: 'start time', align: 'end' });
    expect(named.columns[1]).toMatchObject({ label: 'Price' });
    expect(Object.keys(named.rows[0].cells)).toEqual(named.columns.map((c) => c.id));
    expect(grid(named)).toEqual([['17:00', '£20']]);
    expect(names(step({ action: 'importRows', mode: 'replace', headers: ['A', 'B', 'C', 'D'], rows: [['1']] }))).toEqual([
      'A',
      'B',
      'C',
      'D'
    ]);
    expect(refused(() => step({ action: 'importRows', mode: 'replace', headers: ['Day', '', 'Price'], rows: [['1']] }))).toContain(
      'every column needs a name'
    );
  });

  it('takes nothing when the rows break a limit', () => {
    const many = (n: number) => Array.from({ length: n }, () => ['x']);
    expect(refused(() => step({ action: 'importRows', rows: many(TABLE_LIMITS.rows - 2) }))).toContain(
      `room for ${TABLE_LIMITS.rows - 3} more rows`
    );
    expect(step({ action: 'importRows', mode: 'replace', rows: many(TABLE_LIMITS.rows) }).rows).toHaveLength(TABLE_LIMITS.rows);
    expect(refused(() => step({ action: 'importRows', mode: 'replace', rows: many(TABLE_LIMITS.rows + 1) }))).toContain(
      `at most ${TABLE_LIMITS.rows} rows`
    );
    expect(
      refused(() => step({ action: 'importRows', mode: 'replace', headers: Array.from({ length: 13 }, (_, i) => `c${i}`), rows: many(1) }))
    ).toContain('at most 12 columns');
    expect(refused(() => step({ action: 'importRows', rows: [['ok'], ['x'.repeat(TABLE_LIMITS.cell + 1)]] }))).toContain(
      'imported row 2 → Day'
    );
    expect(refused(() => step({ action: 'importRows', rows: [] }))).toContain('no rows to import');
  });

  it('reads a header with a long run of space without stalling', () => {
    const started = Date.now();
    expect(refused(() => step({ action: 'importRows', mode: 'replace', headers: [`a${' '.repeat(100_000)}b`], rows: [['x']] }))).toContain(
      'longer than'
    );
    expect(Date.now() - started).toBeLessThan(2000);
  });

  /** A paste as the editor sends it: lined up with the table it showed. */
  const paste = (e: Omit<TableEdit, 'action' | 'seen'>, from: TableValue = TIMETABLE) =>
    step({ action: 'pasteCells', ...e, seen: tableSeen(from, 'replace') }, from);

  it('pastes a block of cells from one cell rightwards and downwards, overwriting what it lands on (#4127)', () => {
    const t = paste({
      rowId: 'row_2',
      columnId: 'col_day',
      rows: [
        ['', 'Raku', '17:00'],
        ['Sunday', '*optional*', '']
      ]
    });
    expect(t.columns).toEqual(TIMETABLE.columns);
    expect(t.rows.map((r) => r.id)).toEqual(['row_1', 'row_2', 'row_3']);
    expect(grid(t)).toEqual([
      ['Monday', 'Wheel throwing', '10:00'],
      // An empty pasted cell clears the one it lands on, wherever it is in its row; words that look like formatting
      // stay words.
      ['', 'Raku', '17:00'],
      ['Sunday', '*optional*', '']
    ]);
    expect(t.rows[2].cells.col_workshop).toEqual([{ text: '*optional*' }]);
  });

  it('adds the rows and columns a pasted block reaches past the table, leaving cells past a short row as they are', () => {
    const t = paste({
      rowId: 'row_2',
      columnId: 'col_time',
      rows: [['11:00', '£20'], ['12:00'], ['13:00', '£30', 'Bring an apron'], ['14:00']]
    });
    expect(names(t)).toEqual(['Day', 'Workshop', 'Start time', 'Column 4', 'Column 5']);
    expect(t.rows).toHaveLength(5);
    expect(t.rows.slice(0, 3).map((r) => r.id)).toEqual(['row_1', 'row_2', 'row_3']);
    expect(grid(t)).toEqual([
      ['Monday', 'Wheel throwing', '10:00', '', ''],
      ['Wednesday', 'Hand building', '11:00', '£20', ''],
      ['Saturday', 'Glazing', '12:00', '', ''],
      ['', '', '13:00', '£30', 'Bring an apron'],
      ['', '', '14:00', '', '']
    ]);
    expect(new Set(t.rows.map((r) => r.id)).size).toBe(5);
  });

  it('takes no pasted cells when the block would break a limit or names a cell that is gone', () => {
    const at = { rowId: 'row_3', columnId: 'col_day' };
    const tall = Array.from({ length: TABLE_LIMITS.rows - 1 }, () => ['x']);
    expect(refused(() => paste({ ...at, rows: tall }))).toContain(`at most ${TABLE_LIMITS.rows} rows`);
    expect(paste({ ...at, rows: tall.slice(1) }).rows).toHaveLength(TABLE_LIMITS.rows);
    const wide = (n: number) => [Array.from({ length: n }, () => 'x')];
    expect(refused(() => paste({ ...at, rows: wide(TABLE_LIMITS.columns + 1) }))).toContain(`at most ${TABLE_LIMITS.columns} columns`);
    expect(paste({ ...at, rows: wide(TABLE_LIMITS.columns) }).columns).toHaveLength(TABLE_LIMITS.columns);
    expect(refused(() => paste({ ...at, rows: [['ok', 'x'.repeat(TABLE_LIMITS.cell + 1)]] }))).toContain('row 3 → Workshop');
    expect(refused(() => paste({ ...at, rows: [] }))).toContain('no cells to paste');
    expect(refused(() => paste({ ...at, rowId: 'row_gone', rows: [['x']] }))).toContain('no row has the ID');
    expect(refused(() => paste({ ...at, columnId: 'col_gone', rows: [['x']] }))).toContain('no column has the ID');
    // Only the editor's paste, lined up with the table it showed, spreads cells.
    expect(refused(() => step({ action: 'pasteCells', ...at, rows: [['x']] }))).toContain("comes from the editor's paste");
  });

  it('refuses pasted cells lined up with a table that has since changed', () => {
    const seen = tableSeen(TIMETABLE, 'replace');
    const paste = { action: 'pasteCells' as const, rowId: 'row_1', columnId: 'col_day', rows: [['Friday', 'Raku']], seen };
    expect(grid(step(paste))[0]).toEqual(['Friday', 'Raku', '10:00']);
    const edited = step({ action: 'setCell', rowId: 'row_1', columnId: 'col_workshop', value: 'Coiling' });
    expect(refused(() => step(paste, edited))).toContain('the table changed');
    const renamed = step({ action: 'renameColumn', columnId: 'col_time', value: 'Starts' });
    expect(refused(() => step(paste, renamed))).toContain('the table changed');
  });

  it('pastes cells as one undoable operation on a placed table', () => {
    const { s, owner, nodeId } = withTable();
    const before = tableOf(s, owner, nodeId);
    const op = edit(nodeId, owner, {
      action: 'pasteCells',
      rowId: before.rows[0].id,
      columnId: before.columns[0].id,
      rows: [
        ['A1', 'B1'],
        ['A2', 'B2']
      ],
      seen: tableSeen(before, 'replace')
    });
    expect(validateOperation(op).ok).toBe(true);
    const r = applyOperations(s, [op]);
    const after = tableOf(r.state, owner, nodeId);
    expect(after.rows.slice(0, 2).map((row) => after.columns.slice(0, 2).map((c) => cellWords(row.cells[c.id])))).toEqual([
      ['A1', 'B1'],
      ['A2', 'B2']
    ]);
    expect(describeOps([op], s, r.state, r.results)[0].label).toContain('Pasted cells into the');
  });

  it('refuses rows lined up with a table that has since changed', () => {
    const rows = [['Friday']];
    const append = tableSeen(TIMETABLE, 'append');
    const replace = tableSeen(TIMETABLE, 'replace');
    const renamed = step({ action: 'renameColumn', columnId: 'col_day', value: 'Date' });
    const grown = step({ action: 'insertRow', cells: ['Sunday'] });
    expect(refused(() => step({ action: 'importRows', rows, seen: append }, renamed))).toContain('the table changed');
    // A row added since is no matter when adding, but replacing would take away a row nobody saw.
    expect(step({ action: 'importRows', rows, seen: append }, grown).rows).toHaveLength(5);
    expect(refused(() => step({ action: 'importRows', mode: 'replace', rows, seen: replace }, grown))).toContain('the table changed');
    expect(step({ action: 'importRows', mode: 'replace', rows, seen: replace }).rows).toHaveLength(1);
    // A mark added without changing a word is a change too, which replacing would take away.
    const bolded = step({ action: 'setCell', rowId: 'row_1', columnId: 'col_day', value: '**Monday**' });
    expect(refused(() => step({ action: 'importRows', mode: 'replace', rows, seen: replace }, bolded))).toContain('the table changed');
    // A damaged row the editor does not show never stands in the way of replacing.
    const damaged = { ...TIMETABLE, rows: [...TIMETABLE.rows, { cells: {} }] } as unknown as TableValue;
    expect(
      step({ action: 'importRows', mode: 'replace', rows, seen: tableSeen(readTable(damaged, TIMETABLE), 'replace') }, damaged).rows
    ).toHaveLength(1);
  });

  it('is one operation on the placement, accepted by the schema and told apart in a report', () => {
    const { s, owner, nodeId } = withTable();
    const columns = (
      s.components[(s.pages[owner.id].nodes[nodeId] as InstanceNode).definitionId].properties.table as { default: TableValue }
    ).default.columns;
    const op = edit(nodeId, owner, { action: 'importRows', mode: 'replace', rows: [columns.map(() => 'a'), columns.map(() => 'b')] });
    expect(validateOperation(op).ok).toBe(true);
    expect(validateOperation(edit(nodeId, owner, { action: 'duplicateRow', rowId: 'row_1' })).ok).toBe(true);
    const r = applyOperations(s, [op]);
    expect(tableOf(r.state, owner, nodeId).rows).toHaveLength(2);
    expect(tableOf(r.state, owner, nodeId).columns).toEqual(columns);
    const append = edit(nodeId, owner, { action: 'importRows', rows: [columns.map(() => 'c')] });
    const both = applyOperations(r.state, [append, op]);
    const said = describeOps([append, op], r.state, both.state, both.results).map((c) => c.label);
    expect(said.some((t) => t.startsWith('Added rows to the'))).toBe(true);
    expect(said.some((t) => t.startsWith('Replaced the rows of the'))).toBe(true);
    const copy = edit(nodeId, owner, { action: 'duplicateRow', rowId: tableOf(r.state, owner, nodeId).rows[0].id });
    const copied = applyOperations(r.state, [copy]);
    expect(describeOps([copy], r.state, copied.state, copied.results)[0].label).toContain('Duplicated a row in the');
  });

  it('is offered to a selection run as duplicating, not importing', () => {
    const { s, owner, nodeId } = withTable();
    const tool = selectionTools(s, { owner, nodeId })!.find((t) => t.name === 'edit_selected_table')!;
    const actions = (tool.parameters as { properties: { action: { enum: string[] } } }).properties.action.enum;
    expect(actions).toContain('duplicateRow');
    expect(actions).not.toContain('importRows');
  });
});

describe('group headings (#5043)', () => {
  const step = (e: TableEdit, from: unknown = REGIONS) => editStep(from, e, 'Table');
  /** Opening hours by region: a heading row for each region, then its studios. */
  const REGIONS = {
    columns: [
      { id: 'col_studio', label: 'Studio' },
      { id: 'col_hours', label: 'Hours' }
    ],
    rows: [
      { id: 'row_n', cells: spanned({ col_studio: 'North', col_hours: '' }), groupColumnId: 'col_studio' },
      { id: 'row_n1', cells: spanned({ col_studio: 'Harbour', col_hours: '9 to 5' }) },
      { id: 'row_s', cells: spanned({ col_studio: 'South', col_hours: '' }), groupColumnId: 'col_studio' },
      { id: 'row_s1', cells: spanned({ col_studio: 'Old town', col_hours: '10 to 6' }) }
    ]
  } satisfies TableValue;

  it('stores a heading from the short form, under the first column, and keeps a stored one as it is', () => {
    const t = normalizeTable({ columns: ['Studio', 'Hours'], rows: [{ heading: 'North' }, ['Harbour', '9 to 5']] }, 'Table');
    const [studio, hours] = t.columns.map((c) => c.id);
    expect(t.rows[0]).toEqual({ id: t.rows[0].id, cells: { [studio]: cell('North'), [hours]: [] }, groupColumnId: studio });
    expect(t.rows[1].groupColumnId).toBeUndefined();
    expect(normalizeTable(REGIONS, 'Table')).toEqual(REGIONS);
    // A heading's words may be bold or linked, as any cell's.
    const bold = normalizeTable({ columns: ['Studio'], rows: [{ heading: [{ text: 'North', strong: true }] }] }, 'Table');
    expect(Object.values(bold.rows[0].cells)[0]).toEqual([{ text: 'North', strong: true }]);
  });

  it.each([
    [
      'words in another cell',
      { ...REGIONS.rows[0], cells: spanned({ col_studio: 'North', col_hours: 'all day' }) },
      'Hours cell has words too'
    ],
    ['a column the table does not have', { ...REGIONS.rows[0], groupColumnId: 'col_gone' }, 'is not one of the table'],
    ['a heading beside cells', { id: 'row_n', heading: 'North', cells: [] }, 'without cells']
  ])('refuses a heading with %s', (_what, row, message) => {
    expect(refused(() => normalizeTable({ ...REGIONS, rows: [row] }, 'Table'))).toContain(message);
  });

  it('marks a row with words in one cell as a heading, keeping them, and makes it an ordinary row again', () => {
    // An ordinary row made one again is as it was.
    expect(step({ action: 'setRowKind', rowId: 'row_n1', value: 'row' }).value).toEqual(REGIONS);
    const plain = step({ action: 'setRowKind', rowId: 'row_n', value: 'row' }).value;
    expect(plain.rows[0]).toEqual({ id: 'row_n', cells: REGIONS.rows[0].cells });
    // Back again: the one filled cell is the heading, whichever column it is in.
    const moved = { ...plain, rows: [{ id: 'row_n', cells: spanned({ col_studio: '', col_hours: 'East' }) }] };
    expect(step({ action: 'setRowKind', rowId: 'row_n', value: 'heading' }, moved).value.rows[0].groupColumnId).toBe('col_hours');
    // A blank row heads with its first column, or the column named.
    // Marking keeps every cell as it was.
    expect(step({ action: 'setRowKind', rowId: 'row_n', value: 'heading' }, plain).value.rows[0].cells).toEqual(REGIONS.rows[0].cells);
    const blank = { ...plain, rows: [{ id: 'row_b', cells: {} }] };
    // A blank heading made one again keeps its cell, so a step typed into it still lands.
    const onHours = step({ action: 'setRowKind', rowId: 'row_b', value: 'heading', columnId: 'col_hours' }, blank).value;
    expect(step({ action: 'setRowKind', rowId: 'row_b', value: 'heading' }, onHours).value.rows[0].groupColumnId).toBe('col_hours');
    expect(step({ action: 'setRowKind', rowId: 'row_b', value: 'heading' }, blank).value.rows[0].groupColumnId).toBe('col_studio');
    expect(step({ action: 'setRowKind', rowId: 'row_b', value: 'heading', columnId: 'col_hours' }, blank).value.rows[0].groupColumnId).toBe(
      'col_hours'
    );
    expect(refused(() => step({ action: 'setRowKind', rowId: 'row_n1', value: 'heading' }))).toContain(
      'has words in 2 cells (Studio, Hours)'
    );
    expect(refused(() => step({ action: 'setRowKind', rowId: 'row_n', value: 'heading', columnId: 'col_hours' }, plain))).toContain(
      'its words are in its Studio cell'
    );
    expect(refused(() => step({ action: 'setRowKind', rowId: 'row_n', value: 'group' }))).toContain('setRowKind makes a row');
  });

  it('edits a heading’s words, and refuses words in its other cells', () => {
    const r = step({ action: 'setCell', rowId: 'row_n', columnId: 'col_studio', value: '**North** coast' }).value;
    expect(r.rows[0]).toEqual({
      ...REGIONS.rows[0],
      cells: { ...REGIONS.rows[0].cells, col_studio: [{ text: 'North', strong: true }, { text: ' coast' }] }
    });
    expect(refused(() => step({ action: 'setCell', rowId: 'row_n', columnId: 'col_hours', value: 'all day' }))).toContain(
      'is a group heading'
    );
    // Clearing a cell that is empty anyway is no change, and is allowed.
    expect(step({ action: 'setCell', rowId: 'row_n', columnId: 'col_hours', value: '' }).value).toEqual(REGIONS);
  });

  it('keeps a heading through column moves, inserts and removal, and copies it with its row', () => {
    const moved = step({ action: 'moveColumn', columnId: 'col_studio', index: 1 }).value;
    expect(moved.rows[0]).toEqual(REGIONS.rows[0]);
    const inserted = step({ action: 'insertColumn', index: 0, value: 'Phone' });
    expect(inserted.value.rows[0]).toEqual({ ...REGIONS.rows[0], cells: { ...REGIONS.rows[0].cells, [inserted.columnId!]: [] } });
    // Its column removed, its words move to the first column left.
    const removed = step({ action: 'removeColumn', columnId: 'col_studio' }).value;
    expect(removed.rows[0]).toEqual({ id: 'row_n', cells: { col_hours: cell('North') }, groupColumnId: 'col_hours' });
    expect(removed.rows[1]).toEqual({ id: 'row_n1', cells: { col_hours: cell('9 to 5') } });
    // With columns either side, to the first one left.
    const phone = inserted.columnId!;
    const middle = step({ action: 'removeColumn', columnId: 'col_studio' }, inserted.value).value;
    expect(middle.columns.map((c) => c.id)).toEqual([phone, 'col_hours']);
    expect(middle.rows[0]).toEqual({ id: 'row_n', cells: { [phone]: cell('North'), col_hours: [] }, groupColumnId: phone });
    const copy = step({ action: 'duplicateRow', rowId: 'row_s' });
    expect(copy.value.rows[3]).toEqual({ ...REGIONS.rows[2], id: copy.rowId });
    expect(rowTitle(REGIONS, REGIONS.rows[0], 0)).toBe('North');
    expect(rowTitle(REGIONS, { ...REGIONS.rows[0], cells: {} }, 0)).toBe('Row 1');
  });

  it('pastes over a heading’s own cell and below it, but never into its other cells', () => {
    const seen = tableSeen(REGIONS, 'replace');
    const down = step({ action: 'pasteCells', rowId: 'row_n', columnId: 'col_studio', rows: [['North coast'], ['Pier']], seen }).value;
    expect(down.rows.slice(0, 2).map((r) => cellWords(r.cells.col_studio))).toEqual(['North coast', 'Pier']);
    expect(down.rows[0].groupColumnId).toBe('col_studio');
    expect(
      refused(() => step({ action: 'pasteCells', rowId: 'row_n1', columnId: 'col_hours', rows: [['8 to 4'], ['all day']], seen }))
    ).toContain('is a group heading');
    // An empty value landing there leaves it as it is.
    expect(step({ action: 'pasteCells', rowId: 'row_n', columnId: 'col_studio', rows: [['North', '']], seen }).value).toEqual(REGIONS);
  });

  it('refuses rows or cells lined up with the table before a row became a heading, or stopped being one', () => {
    const plain = step({ action: 'setRowKind', rowId: 'row_s', value: 'row' }).value;
    for (const mode of ['append', 'replace'] as const) expect(tableSeen(plain, mode)).not.toBe(tableSeen(REGIONS, mode));
    const paste = {
      action: 'pasteCells' as const,
      rowId: 'row_s1',
      columnId: 'col_hours',
      rows: [['11 to 7']],
      seen: tableSeen(plain, 'replace')
    };
    expect(refused(() => step(paste))).toContain('the table changed');
    const rows = [['Pier', '8 to 4']];
    expect(refused(() => step({ action: 'importRows', rows, seen: tableSeen(plain, 'append') }))).toContain('the table changed');
    // Nor once the group they would join has been renamed.
    const renamed = step({ action: 'setCell', rowId: 'row_s', columnId: 'col_studio', value: 'South coast' }).value;
    expect(refused(() => step({ action: 'importRows', rows, seen: tableSeen(REGIONS, 'append') }, renamed))).toContain('the table changed');
    // Appended rows join the last group.
    const added = step({ action: 'importRows', rows, seen: tableSeen(REGIONS, 'append') }).value;
    expect(added.rows.at(-1)!.groupColumnId).toBeUndefined();
  });

  it('hands a heading on to the site, the content projection and the Markdown copy, and drops one whose column is gone', () => {
    const lost = {
      ...REGIONS,
      rows: [
        ...REGIONS.rows,
        { id: 'row_x', cells: spanned({ col_studio: 'West' }), groupColumnId: 'col_gone' },
        // Damaged too: words in another cell, which an ordinary row shows.
        { id: 'row_y', cells: spanned({ col_studio: 'East', col_hours: 'By appointment' }), groupColumnId: 'col_studio' }
      ]
    };
    const marks = ['col_studio', undefined, 'col_studio', undefined, undefined, undefined];
    expect(resolveTable(lost, { state: PROJECT }).rows.map((r) => r.groupColumnId)).toEqual(marks);
    expect(shownTable(lost)!.rows.map((r) => r.groupColumnId)).toEqual(marks);
    expect(shownTable(lost)!.rows[0].cells).toEqual(REGIONS.rows[0].cells);
    expect(cellWords(shownTable(lost)!.rows[5].cells.col_hours)).toBe('By appointment');
    // A pipe table has no heading across it: the words go first, whichever column holds them.
    const east = {
      ...REGIONS,
      rows: [{ id: 'row_e', cells: spanned({ col_studio: '', col_hours: 'East' }), groupColumnId: 'col_hours' }, REGIONS.rows[1]]
    };
    const ctx = { state: PROJECT, route: '/', listedPage: () => true, listedEntry: () => true, href: (p: string) => p };
    expect(tableMarkdown(ctx, east).split('\n')).toEqual(['| Studio | Hours |', '| --- | --- |', '| East |   |', '| Harbour | 9 to 5 |']);
  });

  it('reads a damaged heading as an ordinary row rather than losing words or blocking the next step', () => {
    const damaged = {
      ...REGIONS,
      rows: [
        { ...REGIONS.rows[0], cells: spanned({ col_studio: 'North', col_hours: 'stray' }) },
        { ...REGIONS.rows[2], groupColumnId: 'col_gone' },
        REGIONS.rows[3]
      ]
    };
    const r = step({ action: 'setCell', rowId: 'row_s1', columnId: 'col_hours', value: '10 to 7' }, damaged).value;
    expect(r.rows.map((x) => x.groupColumnId)).toEqual([undefined, undefined, undefined]);
    expect(r.rows.map((x) => cellWords(x.cells.col_hours))).toEqual(['stray', '', '10 to 7']);
  });

  it('is one operation on a placed table, told apart in a report and offered to a selection run', () => {
    const { s, owner, nodeId } = withTable();
    const t = tableOf(s, owner, nodeId);
    const rowId = t.rows[0].id;
    const blanked = applyOperations(
      s,
      t.columns.slice(1).map((c) => edit(nodeId, owner, { action: 'setCell', rowId, columnId: c.id, value: '' }))
    ).state;
    const op = edit(nodeId, owner, { action: 'setRowKind', rowId, value: 'heading' });
    expect(validateOperation(op).ok).toBe(true);
    const r = applyOperations(blanked, [op]);
    const after = r.state;
    expect(tableOf(after, owner, nodeId).rows[0].groupColumnId).toBe(t.columns[0].id);
    expect(validateState(after).filter((d) => d.code === 'TABLE_DAMAGED')).toEqual([]);
    expect(describeOps([op], blanked, after, r.results)[0].label).toContain('group heading');
    const tool = selectionTools(after, { owner, nodeId })!.find((x) => x.name === 'edit_selected_table')!;
    const actions = (tool.parameters as { properties: { action: { enum: string[] } } }).properties.action.enum;
    expect(actions).toContain('setRowKind');
    // A Copy Editor's worksheet offers the heading's one cell, named as a heading, and none of its empty ones (the
    // table granted to Copy Editors, as a managed design's can be).
    const placed = (s.pages[owner.id].nodes[nodeId] as InstanceNode).definitionId;
    const granted = (definitionId: string, prop: string) => definitionId === placed && prop === 'table';
    const cells = (st: ProjectState) =>
      pageCopySlots(st, owner.id, granted).flatMap((x) =>
        x.locator.at === 'table-cell' && x.locator.rowId === rowId ? [[x.locator.columnId, x.label]] : []
      );
    expect(cells(blanked)).toHaveLength(t.columns.length);
    expect(cells(after)).toEqual([[t.columns[0].id, expect.stringContaining('row 1, group heading')]]);
  });
});

describe('the Data table section', () => {
  it('is found in Insert search by "table", "timetable" and "comparison"', () => {
    for (const q of ['table', 'timetable']) expect(searchCatalogue('foundation', q)[0]?.componentId, q).toBe('data.table');
    // Named for it, the Pricing comparison comes first; the Data table is next.
    expect(
      searchCatalogue('foundation', 'comparison')
        .slice(0, 2)
        .map((e) => e.componentId)
    ).toEqual(['pricing.compare', 'data.table']);
  });

  it('has the same contract in every theme', () => {
    const a = catalogueComponent('foundation', 'data.table')!;
    const b = catalogueComponent('foundation-alt', 'data.table')!;
    expect(b.properties).toEqual(a.properties);
    expect(
      Object.keys(getTheme('foundation-alt').components.find((c) => c.componentId === 'data.table')!.variantAxes!.tone.options)
    ).toEqual(['default', 'muted', 'inverse']);
  });

  it('ships source the code check accepts', async () => {
    const def = catalogueComponent('foundation', 'data.table')!;
    expect((await checkSvelteSource(def.source!)).filter((p) => p.severity === 'error')).toEqual([]);
  });

  it('exports the table value into the page, the same bytes every time, with no editor attributes', () => {
    const { s: s0, owner, nodeId } = withTable();
    const s = applyOperations(s0, [
      edit(nodeId, owner, { action: 'setCell', rowId: 'row_1', columnId: 'col_workshop', value: 'Raku firing' })
    ]).state;
    const files = generateProject(s);
    const def = s.components[(s.pages[owner.id].nodes[nodeId] as InstanceNode).definitionId];
    // The section draws its table with the site's runtime Table (#3454), which heads each column for screen readers.
    expect(files.get(defFile(def))).toMatch(/<SoTable\s[^>]*\{table\}/);
    expect(files.get(`${RUNTIME_DIR}/${TABLE_FILE}`)).toMatch(/<th [^>]*scope="col"/);
    const page = files.get('src/routes/about/+page.svelte')!;
    expect(page).toContain('"col_workshop"');
    expect(page).toContain('Raku firing');
    expect(page).not.toContain('Wheel throwing');
    expect(page).not.toContain('data-so-');
    expect([...generateProject(structuredClone(s)).entries()]).toEqual([...files.entries()]);
  });

  it('keeps the table, IDs and all, when the theme is switched', () => {
    const { s: s0, owner, nodeId } = withTable();
    const edited = applyOperations(s0, [edit(nodeId, owner, { action: 'insertRow', cells: ['Friday', 'Raku', '17:00'] })]);
    const before = tableOf(edited.state, owner, nodeId);
    const s = applyOperations(edited.state, [{ type: 'theme.apply', themeId: 'foundation-alt' }]).state;
    const node = s.pages[owner.id].nodes[nodeId] as InstanceNode;
    expect(s.components[node.definitionId].provenance?.pack).toBe('foundation-alt');
    expect(s.components[node.definitionId].parts.root).toEqual(catalogueComponent('foundation', 'data.table')!.parts.root);
    expect(node.props.table).toEqual(before);
    expect(before.rows).toHaveLength(4);
  });
});

describe('table properties in component schemas', () => {
  const state = createStarterState('business', 'Test', false);
  it('allows a table property with a valid default, and keeps one it is given', () => {
    const schema = normalizePropSchema({ type: 'table', label: 'Prices' }, state, 'prices');
    expect(schema.type).toBe('table');
    // Given no default, it starts from the starter grid (#3452), marked as sample content.
    expect((schema.default as TableValue).columns.map((c) => c.label)).toEqual(['Item', 'Details']);
    expect((schema.default as TableValue).rows).toHaveLength(3);
    expect(schema.sampleDefault).toBe(true);
    expect(normalizePropSchema({ type: 'table', label: 'Hours', default: TIMETABLE }, state, 'hours').default).toEqual(TIMETABLE);
  });
  it('refuses a table inside a list item', () => {
    expect(refused(() => normalizePropSchema({ type: 'list', fields: { grid: { type: 'table' } } }, state, 'items'))).toContain(
      'needs a type of'
    );
  });
});

describe('the AI’s view of a table', () => {
  it('writes a whole table through a closed, strict schema in both forms', () => {
    const def = catalogueComponent('foundation', 'data.table')!;
    const full = propJsonSchema(def.properties.table);
    expect(full).toMatchObject({ type: 'object', required: ['columns', 'rows'], additionalProperties: false });
    expect((full.properties as Record<string, { items: unknown }>).rows.items).toMatchObject({
      anyOf: [
        { type: 'array', items: { type: 'string' } },
        { type: 'object', required: ['heading'], additionalProperties: false }
      ]
    });
    const compact = compactPropsSchema(def);
    expect((compact.properties as Record<string, unknown>).table).toMatchObject({ type: 'object', additionalProperties: false });
    expect(hasOpenSchema(full)).toBe(false);
    expect(hasOpenSchema(compact)).toBe(false);
  });

  it('offers a focused tool for one cell, row or column of a selected table', () => {
    const { s, owner, nodeId } = withTable();
    const tools = selectionTools(s, { owner, nodeId })!;
    const tool = tools.find((t) => t.name === 'edit_selected_table')!;
    expect((tool.parameters.properties as Record<string, { enum?: string[] }>).prop.enum).toEqual(['table']);
    for (const t of tools) {
      expect(hasOpenSchema(t.parameters), t.name).toBe(false);
      expect(findForbiddenShapes(toStrictSchema(t.parameters)), t.name).toEqual([]);
    }
  });

  it('describes the type in the catalogue index', () => {
    const entry = catalogueIndex('foundation').find((e) => e.componentId === 'data.table')!;
    expect(entry.props.table).toContain('table{columns:string[], rows:(string[]|{heading:string})[]}');
  });

  it('shows every row and column ID, and says when it shortens cells, even for the largest table', () => {
    const { s: s0, owner, nodeId } = withTable();
    type Summary = {
      columns: Array<{ id: string; label: string }>;
      rows: Array<{ id: string; cells: string[] }>;
      cellsClipped?: boolean;
      note?: string;
    };
    const columns = Array.from({ length: TABLE_LIMITS.columns }, (_, i) => `Column ${i + 1}`);
    const rows = Array.from({ length: TABLE_LIMITS.rows }, (_, r) => columns.map((_, c) => `${r + 1}.${c + 1} ${'x'.repeat(200)}`));
    const s = applyOperations(s0, [{ type: 'instance.setProp', owner, nodeId, prop: 'table', value: { columns, rows } }]).state;
    const stored = tableOf(s, owner, nodeId);
    const props = compactNode(s, s.pages[owner.id], nodeId).props as { table: Summary };
    expect(props.table.columns.map((c) => c.id)).toEqual(stored.columns.map((c) => c.id));
    expect(props.table.rows.map((r) => r.id)).toEqual(stored.rows.map((r) => r.id));
    expect(props.table.rows[59].cells[11]).toMatch(/^60\.12 x+…$/);
    expect(props.table.cellsClipped).toBe(true);
    expect(props.table.note).toContain('instance.editTable');
    expect(JSON.stringify(props).length).toBeLessThan(20000);
    // Full props (inspect_element) shorten only a table too large to show whole, and it can never be written back.
    const full = agentProps(
      s.components[(s.pages[owner.id].nodes[nodeId] as InstanceNode).definitionId],
      (s.pages[owner.id].nodes[nodeId] as InstanceNode).props,
      s.pages,
      true
    );
    expect((full.table as Summary).rows).toHaveLength(TABLE_LIMITS.rows);
    expect(refused(() => applyOperations(s, [{ type: 'instance.setProp', owner, nodeId, prop: 'table', value: full.table }]))).toContain(
      'shortened view'
    );
    // Full props keep a table whole while it fits in a tool result.
    const node0 = s0.pages[owner.id].nodes[nodeId] as InstanceNode;
    const longCells = applyOperations(s0, [
      {
        type: 'instance.setProp',
        owner,
        nodeId,
        prop: 'table',
        value: { columns: ['Notes'], rows: Array.from({ length: TABLE_LIMITS.rows }, (_, i) => [`${i} ${'y'.repeat(230)}`]) }
      }
    ]).state;
    const longNode = longCells.pages[owner.id].nodes[nodeId] as InstanceNode;
    expect(agentProps(longCells.components[longNode.definitionId], longNode.props, longCells.pages, true).table).toEqual(
      longNode.props.table
    );
    expect(agentProps(s0.components[node0.definitionId], node0.props, s0.pages, true).table).toEqual(TIMETABLE);
    // A table shown whole reads back as exactly the stored table.
    const small = compactNode(s0, s0.pages[owner.id], nodeId).props as { table: Summary };
    expect(small.table).not.toHaveProperty('note');
    expect(normalizeTable(small.table, 'Table')).toEqual(TIMETABLE);
  });

  it('keeps every row ID within a tool result, with escaped text and two large tables in one placement', () => {
    const big = {
      columns: Array.from({ length: TABLE_LIMITS.columns }, (_, i) => ({
        id: `col_${'c'.repeat(28)}${String(i).padStart(2, '0')}`,
        label: `"Column" \\ ${i}`
      })),
      rows: [] as TableValue['rows']
    };
    big.rows = Array.from({ length: TABLE_LIMITS.rows }, (_, r) => ({
      id: `row_${'r'.repeat(28)}${String(r).padStart(2, '0')}`,
      cells: Object.fromEntries(big.columns.map((c) => [c.id, cell('\\'.repeat(15) + '"'.repeat(200))]))
    }));
    const schema = { type: 'table', label: 'T', default: TIMETABLE } as const;
    const def = { properties: { first: schema, second: schema } } as unknown as ComponentDefinition;
    const { s } = withTable();
    for (const full of [false, true]) {
      const props = agentProps(def, { first: big, second: big }, s.pages, full) as Record<string, { rows: Array<{ id: string }> }>;
      expect(JSON.stringify(props).length).toBeLessThan(24000);
      for (const k of ['first', 'second']) expect(props[k].rows.map((r) => r.id)).toEqual(big.rows.map((r) => r.id));
    }
    // Two tables that each fit share the room: the second is shortened rather than overflowing the result.
    const mid = {
      columns: [{ id: 'col_a', label: 'Notes' }],
      rows: Array.from({ length: 60 }, (_, i) => ({ id: `row_${i}`, cells: spanned({ col_a: 'z'.repeat(200) }) }))
    };
    const both = agentProps(def, { first: mid, second: mid }, s.pages, true) as Record<string, unknown>;
    expect(both.first).toEqual(mid);
    expect(both.second).toHaveProperty('cellsClipped', true);
  });

  it('shows a table a placement takes from its definition, and never mistakes other props for one', () => {
    const { s, owner, nodeId } = withTable();
    const node = s.pages[owner.id].nodes[nodeId] as InstanceNode;
    delete node.props.table;
    expect(
      (compactNode(s, s.pages[owner.id], nodeId).props as { table: { rows: Array<{ id: string }> } }).table.rows.map((r) => r.id)
    ).toEqual(['row_1', 'row_2', 'row_3']);
    const lists = {
      properties: {
        columns: {
          type: 'list',
          label: 'Columns',
          itemLabel: 'Column',
          fields: { title: { type: 'string', label: 'Title', default: '' } },
          default: []
        },
        rows: {
          type: 'list',
          label: 'Rows',
          itemLabel: 'Row',
          fields: { title: { type: 'string', label: 'Title', default: '' } },
          default: []
        }
      }
    } as unknown as ComponentDefinition;
    const props = { columns: [{ id: 'i_1', title: 'Plans' }], rows: [{ id: 'i_2', title: 'Monthly' }] };
    expect(agentProps(lists, props, s.pages)).toEqual(props);
  });
});

describe('typed table edits held while the AI works', () => {
  it('reads a cell and a column name as fields, and leaves gestures to be refused', () => {
    const { s, owner, nodeId } = withTable();
    const cell = edit(nodeId, owner, { action: 'setCell', rowId: 'row_2', columnId: 'col_time', value: '19:00' });
    const name = edit(nodeId, owner, { action: 'renameColumn', columnId: 'col_day', value: 'When' });
    expect(readField(s, cell)).toMatchObject({ found: true, value: { value: [{ text: '18:30' }] } });
    expect(readField(s, name)).toMatchObject({ found: true, value: { value: 'Day' } });
    expect(shownField(cell, (readField(s, cell) as { value: unknown }).value)).toBe('18:30');
    expect(typedText(cell)).toBe('19:00');
    expect(readField(s, edit(nodeId, owner, { action: 'insertRow' }))).toBeNull();
    // Two cells are two fields; the same cell typed again is the same field.
    const other = edit(nodeId, owner, { action: 'setCell', rowId: 'row_1', columnId: 'col_time', value: '19:00' });
    const sameRow = edit(nodeId, owner, { action: 'setCell', rowId: 'row_2', columnId: 'col_day', value: '19:00' });
    expect(fieldKey([cell])).not.toBe(fieldKey([other]));
    expect(fieldKey([cell])).not.toBe(fieldKey([sameRow]));
    expect(fieldKey([cell])).toBe(fieldKey([{ ...cell, value: '20:00' } as EditOperation]));
  });

  it('applies two held edits to cells of the same row, one after the other', () => {
    const { s: s0, owner, nodeId } = withTable();
    const time = edit(nodeId, owner, { action: 'setCell', rowId: 'row_1', columnId: 'col_time', value: '11:00' });
    const day = edit(nodeId, owner, { action: 'setCell', rowId: 'row_1', columnId: 'col_day', value: 'Tuesday' });
    const base = [time, day].map((op) => [(readField(s0, op) as { value: unknown }).value]);
    const s = applyOperations(s0, [time]).state;
    expect(checkHeld(s, [day], base[1]).kind).toBe('apply');
    expect(checkHeld(s, [time], base[0]).kind).toBe('changed');
  });

  it('notices a row given other content under the same ID, even when the edited cell reads the same', () => {
    const { s, owner, nodeId } = withTable();
    const cell = edit(nodeId, owner, { action: 'setCell', rowId: 'row_1', columnId: 'col_time', value: '11:00' });
    const base = [(readField(s, cell) as { value: unknown }).value];
    const replaced = {
      ...TIMETABLE,
      rows: [{ id: 'row_1', cells: spanned({ col_day: 'Sunday', col_workshop: 'Raku', col_time: '10:00' }) }, ...TIMETABLE.rows.slice(1)]
    };
    const after = applyOperations(s, [{ type: 'instance.setProp', owner, nodeId, prop: 'table', value: replaced }]).state;
    expect(checkHeld(after, [cell], base).kind).toBe('changed');
  });

  it('notices a row made a group heading while a cell of it was being typed (#5043)', () => {
    const { s, owner, nodeId } = withTable();
    const t = tableOf(s, owner, nodeId);
    const rowId = t.rows[0].id;
    const first = t.columns[0].id;
    const blank = applyOperations(
      s,
      t.columns.slice(1).map((c) => edit(nodeId, owner, { action: 'setCell', rowId, columnId: c.id, value: '' }))
    ).state;
    const typed = edit(nodeId, owner, { action: 'setCell', rowId, columnId: first, value: 'North' });
    const base = [(readField(blank, typed) as { value: unknown }).value];
    const headed = applyOperations(blank, [edit(nodeId, owner, { action: 'setRowKind', rowId, value: 'heading' })]).state;
    expect(checkHeld(headed, [typed], base).kind).toBe('changed');
    expect(checkHeld(blank, [typed], base).kind).toBe('apply');
  });

  it('identifies a row-name edit separately from changes to the cell being typed', () => {
    const { s, owner, nodeId } = withTable();
    const time = edit(nodeId, owner, { action: 'setCell', rowId: 'row_1', columnId: 'col_time', value: '11:00' });
    const day = edit(nodeId, owner, { action: 'setCell', rowId: 'row_1', columnId: 'col_day', value: 'Tuesday' });
    const base = [(readField(s, time) as { value: unknown }).value];
    const renamed = applyOperations(s, [day]).state;
    const edited = applyOperations(renamed, [time]).state;
    expect(tableRowNameEdit([time], base, [(readField(renamed, time) as { value: unknown }).value])).toEqual({
      ...day,
      value: [{ text: 'Tuesday' }]
    });
    expect(tableRowNameEdit([time], base, [(readField(edited, time) as { value: unknown }).value])).toBeNull();
    // The author's own save of that first cell is what is there now: typed as text, read back as its spans (issue #1901).
    const rowName = tableRowNameEdit([time], base, [(readField(renamed, time) as { value: unknown }).value])!;
    expect(savedRowName('Tuesday', rowName, renamed)).toBe(true);
    expect(savedRowName('  Tuesday ', rowName, renamed)).toBe(true);
    expect(savedRowName('Thursday', rowName, renamed)).toBe(false);
    expect(savedRowName(null, rowName, renamed)).toBe(false);
    const linked = applyOperations(s, [{ ...day, value: '[**Tue**](/about/)' } as EditOperation]).state;
    const linkedName = tableRowNameEdit([time], base, [(readField(linked, time) as { value: unknown }).value])!;
    expect(savedRowName('[**Tue**](/about/)', linkedName, linked)).toBe(true);
    // Typed as the author wrote it, which the project reads to the same page.
    expect(savedRowName('[**Tue**](/about)', linkedName, linked)).toBe(true);
    expect(savedRowName('Tue', linkedName, linked)).toBe(false);
  });

  it('reports a removed row or column as gone', () => {
    const { s: s0, owner, nodeId } = withTable();
    const s = applyOperations(s0, [edit(nodeId, owner, { action: 'removeRow', rowId: 'row_2' })]).state;
    expect(readField(s, edit(nodeId, owner, { action: 'setCell', rowId: 'row_2', columnId: 'col_time', value: 'x' }))).toEqual({
      found: false,
      what: 'table row'
    });
    expect(readField(s, edit(nodeId, owner, { action: 'renameColumn', columnId: 'col_nope', value: 'x' }))).toEqual({
      found: false,
      what: 'table column'
    });
  });
});

describe('the table editor’s wording and focus', () => {
  it('names rows by their first cells, and counts the table', () => {
    expect(rowTitle(TIMETABLE, TIMETABLE.rows[0], 0)).toBe('Monday, Wheel throwing');
    expect(rowTitle(TIMETABLE, { id: 'row_x', cells: spanned({ col_day: '', col_workshop: 'Raku', col_time: '17:00' }) }, 0)).toBe(
      'Raku, 17:00'
    );
    expect(rowTitle(TIMETABLE, { id: 'row_x', cells: spanned({}) }, 3)).toBe('Row 4');
    expect(tableCount(TIMETABLE)).toBe('3 columns, 3 rows');
    expect(tableCount({ columns: [TIMETABLE.columns[0]], rows: [TIMETABLE.rows[0]] })).toBe('1 column, 1 row');
  });

  it('shows a cell’s words in the grid and its text form in its field, and each column’s alignment (issue #1901)', () => {
    const pages = { pg_visit: { id: 'pg_visit', route: '/visit/' } };
    const row = {
      id: 'row_1',
      cells: { col_a: [{ text: 'Book', strong: true, link: { type: 'page' as const, target: 'pg_visit' } }, { text: ' or *call*' }] }
    };
    expect(cellText(row, 'col_a')).toBe('Book or *call*');
    expect(cellSource(row, 'col_a', pages)).toBe('[**Book**](/visit/) or \\*call\\*');
    expect(cellSource(row, 'col_missing', pages)).toBe('');
    expect(ALIGN_OPTIONS.map((o) => o.value)).toEqual(['start', 'center', 'end']);
    expect(TIMETABLE.columns.map(columnAlignment)).toEqual(['start', 'start', 'start']);
    expect(columnAlignment({ id: 'col_p', label: 'Price', align: 'end' })).toBe('end');
    // A row is named by its cells' words, never their marks or destinations.
    expect(rowTitle({ columns: [{ id: 'col_a', label: 'A' }], rows: [row] }, row, 0)).toBe('Book or *call*');
  });

  it('reads an odd value without failing', () => {
    expect(readTable({ columns: [null, { id: 'col_a', label: 'A' }], rows: 'x' }, TIMETABLE)).toEqual({
      columns: [{ id: 'col_a', label: 'A' }],
      rows: []
    });
    expect(readTable(undefined, TIMETABLE)).toEqual(TIMETABLE);
  });

  it('says why Add or Remove does nothing at a limit', () => {
    expect(addRowNote(TABLE_LIMITS.rows - 1)).toBeNull();
    expect(addRowNote(TABLE_LIMITS.rows)).toContain(`at most ${TABLE_LIMITS.rows} rows`);
    expect(addColumnNote(TABLE_LIMITS.columns)).toContain(`at most ${TABLE_LIMITS.columns} columns`);
    expect(addColumnNote(TABLE_LIMITS.columns - 1)).toBeNull();
    expect(removeColumnNote(1)).toContain('at least one column');
    expect(removeColumnNote(2)).toBeNull();
  });

  it('moves focus to the next entry still there, then the previous, then Add, judged when the removal lands', () => {
    expect(focusAfterRemove(['a', 'b', 'c'], 'b', new Set(['a', 'c']))).toBe('c');
    expect(focusAfterRemove(['a', 'b', 'c'], 'a', new Set(['b', 'c']))).toBe('b');
    expect(focusAfterRemove(['a', 'b', 'c'], 'c', new Set(['a', 'b']))).toBe('b');
    expect(focusAfterRemove(['a'], 'a', new Set())).toBeNull();
    // Two quick removals: B, then A (whose next was B) once B has gone too.
    expect(focusAfterRemove(['a', 'b', 'c'], 'a', new Set(['c']))).toBe('c');
  });

  it('keeps focus on a move button while it still works, and announces the new place', () => {
    expect(tableMoveFocus('left', 1, 3)).toBe('left');
    expect(tableMoveFocus('left', 0, 3)).toBe('head');
    expect(tableMoveFocus('down', 1, 3)).toBe('down');
    expect(tableMoveFocus('right', 2, 3)).toBe('head');
    expect(tableMoveAnnouncement('column', 'Start time', 0, 3)).toBe('Column Start time moved to position 1 of 3');
    expect(tableMoveAnnouncement('row', 'Monday, Clay', 2, 4)).toBe('Row Monday, Clay moved to position 3 of 4');
  });
});

describe('a table in a saved project (issue #179)', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('adds a fourth workshop, undoes it, and reopens with the same table and IDs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-table-'));
    dirs.push(dir);
    const { s: start, owner, nodeId } = withTable();
    const s = await ProjectSession.create(dir, start);
    const added = await s.apply({ operations: [edit(nodeId, owner, { action: 'insertRow' })] }, { label: 'Edit Table' });
    const rowId = added.results![0].rowId as string;
    // Typing in one cell is one step, however many times it is saved; another cell is another step.
    const cell = (columnId: string, value: string) =>
      s.apply(
        { operations: [edit(nodeId, owner, { action: 'setCell', rowId, columnId, value })] },
        { label: 'Edit Table', coalesceKey: `${nodeId}:table:${rowId}:${columnId}` }
      );
    await cell('col_day', 'Fri');
    await cell('col_day', 'Friday');
    await cell('col_workshop', 'Raku');
    expect(words(tableOf(s.state, owner, nodeId).rows.at(-1)!.cells)).toEqual({ col_day: 'Friday', col_workshop: 'Raku', col_time: '' });
    await s.undo();
    expect(words(tableOf(s.state, owner, nodeId).rows.at(-1)!.cells)).toEqual({ col_day: 'Friday', col_workshop: '', col_time: '' });
    await s.undo();
    expect(tableOf(s.state, owner, nodeId).rows.at(-1)!.cells.col_day).toEqual([]);
    await s.undo();
    expect(tableOf(s.state, owner, nodeId)).toEqual(TIMETABLE);
    await s.redo();
    await s.close();
    const again = await ProjectSession.open(dir, 'test');
    const t = tableOf(again.state, owner, nodeId);
    expect(t.rows.map((r) => r.id)).toEqual(['row_1', 'row_2', 'row_3', rowId]);
    expect(t.columns).toEqual(TIMETABLE.columns);
    expect(again.historyInfo().canUndo).toBe(true);
    await again.undo();
    expect(tableOf(again.state, owner, nodeId)).toEqual(TIMETABLE);
    await again.close();
  });
});

describe('column alignment and rich cells (issue #1901)', () => {
  it('aligns a column from the short form or a step, storing only center and end, and keeps it through every other step', () => {
    const t = normalizeTable(
      { columns: ['Dish', { label: 'Price', align: 'end' }, { label: 'Spice', align: 'start' }], rows: [['Soup', '8.50', 'Mild']] },
      'Menu'
    );
    expect(t.columns.map((c) => c.align)).toEqual([undefined, 'end', undefined]);
    expect(t.columns[2]).not.toHaveProperty('align');
    expect(refused(() => normalizeTable({ columns: [{ label: 'Price', align: 'right' }], rows: [] }, 'Menu'))).toContain(
      '"right" is not an alignment'
    );
    const { s: s0, owner, nodeId } = withTable();
    let s = applyOperations(s0, [
      edit(nodeId, owner, { action: 'alignColumn', columnId: 'col_time', value: 'end' }),
      edit(nodeId, owner, { action: 'alignColumn', columnId: 'col_day', value: 'center' })
    ]).state;
    s = applyOperations(s, [
      edit(nodeId, owner, { action: 'moveColumn', columnId: 'col_time', index: 0 }),
      edit(nodeId, owner, { action: 'renameColumn', columnId: 'col_time', value: 'Starts' }),
      edit(nodeId, owner, { action: 'insertRow', cells: ['Friday', 'Raku', '17:00'] }),
      edit(nodeId, owner, { action: 'setCell', rowId: 'row_1', columnId: 'col_time', value: '10:30' })
    ]).state;
    expect(tableOf(s, owner, nodeId).columns).toEqual([
      { id: 'col_time', label: 'Starts', align: 'end' },
      { id: 'col_day', label: 'Day', align: 'center' },
      { id: 'col_workshop', label: 'Workshop' }
    ]);
    // Back to the start, the alignment is gone from the stored column.
    s = applyOperations(s, [edit(nodeId, owner, { action: 'alignColumn', columnId: 'col_day', value: 'start' })]).state;
    expect(tableOf(s, owner, nodeId).columns[1]).toEqual({ id: 'col_day', label: 'Day' });
    expect(
      refused(() => applyOperations(s, [edit(nodeId, owner, { action: 'alignColumn', columnId: 'col_day', value: 'middle' })]))
    ).toContain('is not an alignment');
    expect(refused(() => applyOperations(s, [edit(nodeId, owner, { action: 'alignColumn', columnId: 'col_day' })]))).toContain(
      'alignColumn needs a value'
    );
    expect(validateState(s).filter((d) => d.code === 'TABLE_DAMAGED')).toEqual([]);
  });

  it('reads a cell’s text form into spans, a page link by its ID, and a line marker as words', () => {
    const { s: s0, owner, nodeId } = withTable();
    const about = owner.id;
    const set = (value: string) =>
      tableOf(
        applyOperations(s0, [edit(nodeId, owner, { action: 'setCell', rowId: 'row_1', columnId: 'col_workshop', value })]).state,
        owner,
        nodeId
      ).rows[0].cells.col_workshop;
    expect(set('[**Book**](/about/) today, *or* call')).toEqual([
      { text: 'Book', strong: true, link: { type: 'page', target: about } },
      { text: ' today, ' },
      { text: 'or', em: true },
      { text: ' call' }
    ]);
    expect(set('- 10% off')).toEqual([{ text: '- 10% off' }]);
    expect(set('1. Arrive early')).toEqual([{ text: '1. Arrive early' }]);
    expect(set('[Menu (PDF)](https://example.com/menu.pdf "new tab")')).toEqual([
      { text: 'Menu (PDF)', link: { type: 'url', target: 'https://example.com/menu.pdf', newTab: true } }
    ]);
    expect(set('5 * 3 = 15')).toEqual([{ text: '5 * 3 = 15' }]);
    // The limit is on the words a visitor reads, not on where a link goes.
    expect(set(`[${'x'.repeat(TABLE_LIMITS.cell - 5)}](https://example.com/${'p'.repeat(400)})`)[0].text).toHaveLength(
      TABLE_LIMITS.cell - 5
    );
    expect(refused(() => set('x'.repeat(TABLE_LIMITS.cell + 1)))).toContain(`longer than ${TABLE_LIMITS.cell}`);
    expect(refused(() => set('[Visit](/no-such-page/)'))).toContain('no page or entry has the route');
    expect(refused(() => set('[Guide](document:a_guide)'))).toContain('document "a_guide" is not in the library');
    // Spans are taken as they are, their links checked.
    const spans = [{ text: 'Book', strong: true, link: { type: 'page', target: about } }];
    expect(
      tableOf(
        applyOperations(s0, [edit(nodeId, owner, { action: 'setCell', rowId: 'row_1', columnId: 'col_day', value: spans })]).state,
        owner,
        nodeId
      ).rows[0].cells.col_day
    ).toEqual(spans);
    expect(
      refused(() =>
        applyOperations(s0, [
          edit(nodeId, owner, {
            action: 'setCell',
            rowId: 'row_1',
            columnId: 'col_day',
            value: [{ text: 'x', link: { type: 'page', target: 'pg_gone' } }]
          })
        ])
      )
    ).toBeTruthy();
  });

  it('follows a linked page to its new address, and leaves the words when it can no longer go there', () => {
    const { s: s0, owner, nodeId } = withTable();
    let s = applyOperations(s0, [
      edit(nodeId, owner, { action: 'setCell', rowId: 'row_1', columnId: 'col_workshop', value: '[Book](/about/)' })
    ]).state;
    s = applyOperations(s, [{ type: 'page.update', pageId: owner.id, route: '/our-story/' } as EditOperation]).state;
    expect(generateProject(s).get('src/routes/our-story/+page.svelte')).toMatch(/"link":\{"href":"\/our-story\/"\}/);
    // Saved in the stored form, it opens with no damage reported.
    expect(validateState(s).filter((d) => d.code === 'TABLE_DAMAGED' || d.code === 'LINK_BROKEN')).toEqual([]);
  });

  it('keeps every other cell when a saved cell’s link no longer checks out, keeping that cell’s words', () => {
    const { s: s0, owner, nodeId } = withTable();
    const node = s0.pages[owner.id].nodes[nodeId] as InstanceNode;
    const good = { type: 'page' as const, target: owner.id };
    node.props.table = {
      ...TIMETABLE,
      rows: [
        {
          ...TIMETABLE.rows[0],
          cells: {
            ...TIMETABLE.rows[0].cells,
            col_workshop: [
              { text: 'Raku', strong: true, link: { type: 'url', target: 'javascript:alert(1)' } },
              { text: ' or ' },
              { text: 'about us', link: good },
              { words: 'not a span' } as never
            ]
          }
        },
        ...TIMETABLE.rows.slice(1)
      ]
    };
    expect(validateState(s0).filter((d) => d.code === 'TABLE_DAMAGED')).toHaveLength(1);
    const s = applyOperations(s0, [edit(nodeId, owner, { action: 'moveRow', rowId: 'row_3', index: 0 })]).state;
    const t = tableOf(s, owner, nodeId);
    expect(t.rows.map((r) => r.id)).toEqual(['row_3', 'row_1', 'row_2']);
    // Only the link that no longer checks out goes: its words and marks stay, and so does the cell's other link.
    expect(t.rows[1].cells.col_workshop).toEqual([{ text: 'Raku', strong: true }, { text: ' or ' }, { text: 'about us', link: good }]);
    expect(t.rows[2].cells).toEqual(TIMETABLE.rows[1].cells);
  });

  it('shows the AI each cell in the text form it writes back, and each column’s alignment', () => {
    const { s: s0, owner, nodeId } = withTable();
    const s = applyOperations(s0, [
      edit(nodeId, owner, { action: 'setCell', rowId: 'row_1', columnId: 'col_workshop', value: '[**Wheel** throwing](/about/)' }),
      edit(nodeId, owner, { action: 'alignColumn', columnId: 'col_time', value: 'end' })
    ]).state;
    const shown = compactNode(s, s.pages[owner.id], nodeId).props as {
      table: { columns: Array<{ id: string; align?: string }>; rows: Array<{ cells: string[] }> };
    };
    expect(shown.table.rows[0].cells[1]).toBe('[**Wheel**](/about/) [throwing](/about/)');
    expect(shown.table.columns.map((c) => c.align)).toEqual([undefined, undefined, 'end']);
    // Written back whole, it is the same table.
    expect(normalizeWith(shown.table, 'Table', tableCell(s))).toEqual(tableOf(s, owner, nodeId));
    expect(catalogueIndex('foundation').find((e) => e.componentId === 'data.table')!.props.table).toContain('[label](/route/)');
  });
});

describe('a cell that downloads a library document (issue #1901)', () => {
  it('links a cell to a library PDF, keeps it through its text form, and downloads it from the site', () => {
    const { s: s0, owner, nodeId } = withTable();
    s0.assets.assets.as_menu = {
      id: 'as_menu',
      kind: 'document',
      name: 'Lunch menu',
      originalName: 'Lunch menu.pdf',
      file: 'static/documents/lunch-menu-1a2b3c4d.pdf',
      mime: 'application/pdf',
      bytes: 1,
      hash: 'h',
      createdAt: ''
    } as never;
    const s = applyOperations(s0, [
      edit(nodeId, owner, { action: 'setCell', rowId: 'row_1', columnId: 'col_workshop', value: '[Menu (PDF)](document:as_menu)' })
    ]).state;
    const row = tableOf(s, owner, nodeId).rows[0];
    expect(row.cells.col_workshop).toEqual([{ text: 'Menu (PDF)', link: { type: 'document', target: 'as_menu' } }]);
    // Its field shows the same text form, which saves back unchanged.
    expect(cellSource(row, 'col_workshop', s.pages)).toBe('[Menu (PDF)](document:as_menu)');
    const again = applyOperations(s, [
      edit(nodeId, owner, { action: 'setCell', rowId: 'row_1', columnId: 'col_workshop', value: cellSource(row, 'col_workshop', s.pages) })
    ]).state;
    expect(tableOf(again, owner, nodeId).rows[0].cells.col_workshop).toEqual(row.cells.col_workshop);
    expect(generateProject(s).get('src/routes/about/+page.svelte')).toContain(
      '"link":{"href":"/documents/lunch-menu-1a2b3c4d.pdf","download":"Lunch menu.pdf"}'
    );
    expect(
      refused(() =>
        applyOperations(s0, [
          edit(nodeId, owner, { action: 'setCell', rowId: 'row_1', columnId: 'col_day', value: '[Menu](document:as_gone)' })
        ])
      )
    ).toContain('is not in the library');
  });
});

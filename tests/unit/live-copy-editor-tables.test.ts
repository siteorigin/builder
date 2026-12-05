/**
 * A live session's Copy Editor and tables (#3457): the host may grant a design's table, passed whole to Foundation's
 * Table block, to Copy Editors. They reword its cells and rename its columns; its rows, columns, alignment, imports
 * and links stay the host's, checked against each operation and against every cell the batch leaves.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ComponentDefinition, InstanceNode, OwnerRef, ProjectState, TableValue } from '@shared/types';
import { copyEditorOperationProblem } from '@shared/live/copy-editor';
import { checkEditBatch } from '@shared/live/capabilities';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { copyEditableLookup, copyEditableProps, copyEditorBatchProblem } from '@engine/copy-editor';
import { copyBatchProblem, copyEditablePropsOf } from '../../src/renderer/src/lib/copy-only';

const BLOCK = 'foundation.block.table';
const BOOK = { type: 'url', target: 'https://example.com/book' } as const;

/** The design's own table, as a new placement starts with it. */
const RATES: TableValue = { columns: [{ id: 'col_item', label: 'Item' }, { id: 'col_fee', label: 'Fee', align: 'end' }], rows: [{ id: 'row_a', cells: { col_item: [{ text: 'Consultation' }], col_fee: [{ text: '$350' }] } }] };

/** The placement's own table: Monday's hours in bold, and Saturday's booking link. */
const PLACED: TableValue = {
  columns: [{ id: 'col_day', label: 'Day' }, { id: 'col_open', label: 'Opens', align: 'end' }],
  rows: [
    { id: 'row_mon', cells: { col_day: [{ text: 'Monday', strong: true }], col_open: [{ text: '9am' }] } },
    { id: 'row_sat', cells: { col_day: [{ text: 'Saturday' }], col_open: [{ text: 'Call to ' }, { text: 'book', link: BOOK }] } }
  ]
};

/**
 * A blank Foundation site whose home page places "Rates": a design of the project's own that passes its table, marked
 * for Copy Editors (unless `copyEditable` is false), whole to Foundation's Table block. Placed once with a table of its
 * own (`placed`) and once with none, showing the design's (`bare`).
 */
function rates({ copyEditable = true }: { copyEditable?: boolean } = {}) {
  let state = createStarterState('blank', 'Tables', false);
  const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
  const step = (ops: EditOperation[]) => {
    const r = applyOperations(state, ops);
    state = r.state;
    return r.results;
  };
  const { definitionId: design, rootNodeId } = step([{ type: 'component.create', name: 'Rates' }])[0] as { definitionId: string; rootNodeId: string };
  const comp: OwnerRef = { kind: 'component', id: design };
  const block = step([
    { type: 'component.setPropSchema', definitionId: design, prop: 'rates', schema: { type: 'table', label: 'Rates', default: RATES, ...(copyEditable ? { copyEditable: true } : {}) } },
    { type: 'node.insert', owner: comp, parentId: rootNodeId, componentId: 'block.table', props: { rowHeaders: true } }
  ])[1].nodeId as string;
  step([{ type: 'node.setBinding', owner: comp, nodeId: block, field: 'prop', prop: 'table', binding: { $prop: 'rates' } }]);
  const placed = step([{ type: 'node.insert', owner, parentId: null, definitionId: design, props: { rates: PLACED } }])[0].nodeId as string;
  const bare = step([{ type: 'node.insert', owner, parentId: null, definitionId: design }])[0].nodeId as string;
  expect((state.components[design].tree!.nodes[block] as InstanceNode).definitionId).toBe(BLOCK);
  expect(Object.hasOwn((state.pages[owner.id].nodes[bare] as InstanceNode).props, 'rates')).toBe(false);
  return { state, owner, design, block, placed, bare, step };
}

/** Why a copy editor's batch is refused, applied to the project as it is; null when it is allowed. */
function copyEdit(state: ProjectState, ops: EditOperation[]) {
  const r = applyOperations(state, ops);
  return { problem: copyEditorBatchProblem(state, r.state, ops), after: r.state };
}

const tableOf = (state: ProjectState, owner: OwnerRef, nodeId: string) => (state.pages[owner.id].nodes[nodeId] as InstanceNode).props.rates as TableValue;

const setCell = (owner: OwnerRef, nodeId: string, rowId: string, columnId: string, value: unknown): EditOperation => ({ type: 'instance.editTable', owner, nodeId, prop: 'rates', action: 'setCell', rowId, columnId, value }) as EditOperation;
const renameColumn = (owner: OwnerRef, nodeId: string, columnId: string, value: string): EditOperation => ({ type: 'instance.editTable', owner, nodeId, prop: 'rates', action: 'renameColumn', columnId, value });

describe('a table a design passes to Foundation’s Table block (#3457)', () => {
  it('is granted to Copy Editors when the design marks it', () => {
    const { state, design } = rates();
    expect(copyEditableLookup(state)(design, 'rates')).toBe(true);
    expect(copyEditableProps(state)[design]).toEqual(['rates']);
    // Unmarked, it stays the host's.
    const unmarked = rates({ copyEditable: false });
    expect(copyEditableLookup(unmarked.state)(unmarked.design, 'rates')).toBe(false);
    expect(copyEditableProps(unmarked.state)[unmarked.design]).toBeUndefined();
    const { problem } = copyEdit(unmarked.state, [setCell(unmarked.owner, unmarked.placed, 'row_mon', 'col_open', '10am')]);
    expect(problem).toEqual({ operationIndex: 0, message: 'Only the host can change “Rates”.' });
  });

  it('lets a Copy Editor reword cells and rename columns, keeping their marks or changing them', () => {
    const { state, owner, placed, bare } = rates();
    const ops = [
      setCell(owner, placed, 'row_mon', 'col_open', '10am'),
      setCell(owner, placed, 'row_mon', 'col_day', 'Mondays'),
      renameColumn(owner, placed, 'col_open', 'Doors open'),
      // A cell the design shows, on a placement with no table of its own.
      setCell(owner, bare, 'row_a', 'col_fee', '$375')
    ];
    const { problem, after } = copyEdit(state, ops);
    expect(problem).toBeNull();
    const table = tableOf(after, owner, placed);
    expect(table.columns).toEqual([{ id: 'col_day', label: 'Day' }, { id: 'col_open', label: 'Doors open', align: 'end' }]);
    expect(table.rows.map((r) => r.id)).toEqual(['row_mon', 'row_sat']);
    expect(table.rows[0].cells).toEqual({ col_day: [{ text: 'Mondays' }], col_open: [{ text: '10am' }] });
    expect(tableOf(after, owner, bare).rows[0].cells.col_fee).toEqual([{ text: '$375' }]);
    // A cell's words and emphasis may be cleared or filled: a table's rows stay as they are.
    expect(copyEdit(state, [setCell(owner, placed, 'row_mon', 'col_open', '')]).problem).toBeNull();
    expect(copyEdit(state, [setCell(owner, placed, 'row_mon', 'col_day', '**Monday** *to Friday*')]).problem).toBeNull();
  });

  it('rewords a linked cell’s words, but never adds, removes or retargets its link', () => {
    const { state, owner, placed } = rates();
    // The same link, by its spans or written as text, with other words around and inside it.
    expect(copyEdit(state, [setCell(owner, placed, 'row_sat', 'col_open', [{ text: 'Please ' }, { text: 'book online', link: BOOK }])]).problem).toBeNull();
    expect(copyEdit(state, [setCell(owner, placed, 'row_sat', 'col_open', `Phone or [book here](${BOOK.target})`)]).problem).toBeNull();
    const linkKept = /does not add, remove or change its links/;
    for (const value of [
      // Retargeted, by spans or through the cell's text form.
      [{ text: 'book', link: { type: 'url', target: 'https://example.net/book' } }],
      '[book](https://example.net/book)',
      // Removed.
      'Call to book',
      [{ text: 'Call to book' }],
      // Another added beside it.
      `[book](${BOOK.target}) or [ask](https://example.com/ask)`
    ]) {
      const { problem } = copyEdit(state, [setCell(owner, placed, 'row_sat', 'col_open', value)]);
      expect(problem, JSON.stringify(value)).toMatchObject({ message: expect.stringMatching(linkKept) });
    }
    // Nor does a cell with none gain one.
    expect(copyEdit(state, [setCell(owner, placed, 'row_mon', 'col_open', '[9am](https://example.com/hours)')]).problem).toMatchObject({ message: expect.stringMatching(linkKept) });
    // Nor does a link move to another cell, the table's links all kept.
    const moved = [setCell(owner, placed, 'row_sat', 'col_open', 'Call to book'), setCell(owner, placed, 'row_sat', 'col_day', `[Saturday](${BOOK.target})`)];
    expect(copyEdit(state, moved).problem).toMatchObject({ message: expect.stringMatching(linkKept) });
  });

  it('leaves the table’s rows, columns, alignment and imports to the host', () => {
    const { state, owner, placed } = rates();
    const edit = (step: Record<string, unknown>) => ({ type: 'instance.editTable', owner, nodeId: placed, prop: 'rates', ...step }) as EditOperation;
    const structure = [
      edit({ action: 'insertRow' }),
      edit({ action: 'duplicateRow', rowId: 'row_mon' }),
      edit({ action: 'removeRow', rowId: 'row_sat' }),
      edit({ action: 'moveRow', rowId: 'row_sat', index: 0 }),
      edit({ action: 'insertColumn', value: 'Closes' }),
      edit({ action: 'removeColumn', columnId: 'col_open' }),
      edit({ action: 'moveColumn', columnId: 'col_open', index: 0 }),
      edit({ action: 'alignColumn', columnId: 'col_open', value: 'center' }),
      edit({ action: 'importRows', rows: [['Sunday', 'Closed']] })
    ];
    for (const op of structure) {
      expect(copyEditorOperationProblem(op), JSON.stringify(op)).toMatch(/Only the host/);
      // Each one would apply for the host; the copy editor's batch is refused at that operation.
      const r = applyOperations(state, [op]);
      expect(copyEditorBatchProblem(state, r.state, [setCell(owner, placed, 'row_mon', 'col_open', '10am'), op]), JSON.stringify(op)).toMatchObject({ operationIndex: 1 });
    }
    // Replacing the whole table is the host's too, after a cell step of the copy editor's own as much as alone.
    const replace: EditOperation = { type: 'instance.setProp', owner, nodeId: placed, prop: 'rates', value: RATES };
    expect(copyEdit(state, [replace]).problem).toEqual({ operationIndex: 0, message: 'Only the host can change “Rates”.' });
    expect(copyEdit(state, [setCell(owner, placed, 'row_mon', 'col_open', '10am'), replace]).problem).toEqual({ operationIndex: 1, message: 'Only the host can change “Rates”.' });
    // A renamed column always has a name: the engine refuses none, and the host refuses a project left with one.
    expect(() => copyEdit(state, [renameColumn(owner, placed, 'col_open', '   ')])).toThrow(/every column needs a name/);
    const unnamed = structuredClone(applyOperations(state, [renameColumn(owner, placed, 'col_open', 'Doors open')]).state);
    ((unnamed.pages[owner.id].nodes[placed] as InstanceNode).props.rates as TableValue).columns[1].label = '  ';
    expect(copyEditorBatchProblem(state, unnamed, [renameColumn(owner, placed, 'col_open', 'Doors open')])).toMatchObject({ message: expect.stringMatching(/without a name/) });
  });

  it('refuses a forged operation, and a project changed beyond the cells and names its operations name', () => {
    const { state, owner, placed, bare } = rates();
    // A cell step carrying a structural step's fields, a binding, or no row.
    for (const forged of [
      { ...setCell(owner, placed, 'row_mon', 'col_open', '10am'), index: 0 },
      { ...setCell(owner, placed, 'row_mon', 'col_open', '10am'), cells: ['a', 'b'] },
      { ...setCell(owner, placed, 'row_mon', 'col_open', '10am'), mode: 'replace', rows: [['a']] },
      { ...renameColumn(owner, placed, 'col_open', 'Opens'), rowId: 'row_mon' },
      setCell(owner, placed, 'row_mon', 'col_open', [{ text: 'x', link: { $prop: 'rates' } }]),
      { type: 'instance.editTable', owner, nodeId: placed, prop: 'rates', action: 'setCell', columnId: 'col_open', value: 'x' },
      { type: 'instance.editTable', owner, nodeId: placed, prop: 'rates', action: 'renameColumn', columnId: 'col_open' }
    ] as EditOperation[])
      expect(copyEditorOperationProblem(forged), JSON.stringify(forged)).not.toBeNull();
    // Outside the site's pages.
    expect(copyEditorOperationProblem({ ...setCell({ kind: 'component', id: 'x' }, placed, 'row_mon', 'col_open', '10am') })).not.toBeNull();

    // The operation rewords one cell; the project it leaves has another reworded, a column realigned, or a row moved.
    const op = setCell(owner, placed, 'row_mon', 'col_open', '10am');
    const after = applyOperations(state, [op]).state;
    const forge = (change: (t: TableValue) => void) => {
      const s = structuredClone(after);
      change((s.pages[owner.id].nodes[placed] as InstanceNode).props.rates as TableValue);
      return copyEditorBatchProblem(state, s, [op]);
    };
    expect(forge(() => undefined)).toBeNull();
    expect(forge((t) => (t.rows[0].cells.col_day = [{ text: 'Sunday' }]))).not.toBeNull();
    expect(forge((t) => (t.rows[1].cells.col_open = [{ text: 'book', link: { type: 'url', target: 'https://example.net/' } }]))).not.toBeNull();
    expect(forge((t) => (t.columns[0].label = 'Weekday'))).not.toBeNull();
    expect(forge((t) => (t.columns[1].align = 'center'))).not.toBeNull();
    expect(forge((t) => delete t.columns[1].align)).not.toBeNull();
    expect(forge((t) => t.rows.reverse())).not.toBeNull();
    expect(forge((t) => t.rows.push({ id: 'row_sun', cells: { col_day: [{ text: 'Sunday' }], col_open: [] } }))).not.toBeNull();
    expect(forge((t) => (t.rows[0].cells.col_open = [{ text: '10am', link: BOOK }]))).not.toBeNull();
    // A column rename that leaves a cell changed too.
    const rename = renameColumn(owner, placed, 'col_open', 'Doors open');
    const renamed = structuredClone(applyOperations(state, [rename]).state);
    ((renamed.pages[owner.id].nodes[placed] as InstanceNode).props.rates as TableValue).rows[0].cells.col_open = [{ text: '11am' }];
    expect(copyEditorBatchProblem(state, renamed, [rename])).not.toBeNull();
    // A cell named on one placement, changed on the other.
    const other = structuredClone(after);
    (other.pages[owner.id].nodes[bare] as InstanceNode).props.rates = { ...RATES, rows: [{ id: 'row_a', cells: { col_item: [{ text: 'Consultation' }], col_fee: [{ text: '$1' }] } }] };
    expect(copyEditorBatchProblem(state, other, [op])).not.toBeNull();
  });

  it('grants nothing on a code component’s table, however it is marked, nor on the Table block placed by itself', () => {
    const { state, owner } = rates();
    // A code component of the project's own, its table marked for Copy Editors.
    const code: ComponentDefinition = { ...structuredClone(state.components[BLOCK]), id: 'project.prices', name: 'Prices', owner: 'project', provenance: { createdBy: 'user' } };
    (code.properties.table as { copyEditable?: true }).copyEditable = true;
    let s: ProjectState = { ...state, components: { ...state.components, [code.id]: code } };
    const placedCode = applyOperations(s, [{ type: 'node.insert', owner, parentId: null, definitionId: code.id }]);
    s = placedCode.state;
    const codeNode = placedCode.results[0].nodeId as string;
    expect(copyEditableLookup(s)(code.id, 'table')).toBe(false);
    expect(copyEditableProps(s)[code.id]).toBeUndefined();
    const cell = (nodeId: string, at: ProjectState): EditOperation => {
      const t = (at.pages[owner.id].nodes[nodeId] as InstanceNode).props.table as TableValue | undefined;
      const table = t ?? (at.components[(at.pages[owner.id].nodes[nodeId] as InstanceNode).definitionId].properties.table.default as TableValue);
      return { type: 'instance.editTable', owner, nodeId, prop: 'table', action: 'setCell', rowId: table.rows[0].id, columnId: table.columns[0].id, value: 'Changed' } as EditOperation;
    };
    expect(copyEdit(s, [cell(codeNode, s)]).problem).toMatchObject({ operationIndex: 0, message: expect.stringMatching(/^Only the host can change/) });
    // Foundation's own Table block, placed on the page by itself: its code decides what it shows.
    const inserted = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, componentId: 'block.table' }]);
    const after = inserted.state;
    const blockNode = inserted.results[0].nodeId as string;
    expect((after.pages[owner.id].nodes[blockNode] as InstanceNode).definitionId).toBe(BLOCK);
    expect(copyEditableLookup(after)(BLOCK, 'table')).toBe(false);
    expect(copyEdit(after, [cell(blockNode, after)]).problem).toMatchObject({ operationIndex: 0, message: expect.stringMatching(/^Only the host can change/) });
  });

  it('grants nothing when the design’s block is not exactly the one Foundation ships, or the table is used for anything else', () => {
    const { state, design, block } = rates();
    const withDef = (def: ComponentDefinition) => ({ ...state, components: { ...state.components, [def.id]: def } });
    // The block's code changed in the project.
    const changed = { ...state.components[BLOCK], source: `${state.components[BLOCK].source}\n<p>{table}</p>` } as ComponentDefinition;
    expect(copyEditableLookup(withDef(changed))(design, 'rates')).toBe(false);
    // The design passes its table to the block and also tests whether it is set.
    const comp: OwnerRef = { kind: 'component', id: design };
    const tested = applyOperations(state, [{ type: 'node.setBinding', owner: comp, nodeId: block, field: 'when', binding: { $prop: 'rates' } }] as EditOperation[]);
    expect(copyEditableLookup(tested.state)(design, 'rates')).toBe(false);
    // The design marks a table it never shows.
    const unused = applyOperations(state, [{ type: 'node.setBinding', owner: comp, nodeId: block, field: 'prop', prop: 'table', binding: null }] as EditOperation[]);
    expect(copyEditableLookup(unused.state)(design, 'rates')).toBe(false);
  });
});

describe('a Copy Editor’s editor and a granted table (#3457)', () => {
  it('sends the host table steps only once its editor offers them (#3458)', () => {
    const { state, owner, design, placed } = rates();
    const grant = { props: copyEditableProps(state), paused: false };
    expect(grant.props[design]).toEqual(['rates']);
    // The table is not offered as a whole value to replace.
    expect(copyEditablePropsOf(state, grant, { owner, instancePath: [], nodeId: placed })).toEqual([]);
    expect(copyBatchProblem(state, grant, [setCell(owner, placed, 'row_mon', 'col_open', '10am')])).toEqual({ operationIndex: 0, message: 'Only the host can change that.' });
    // The role lets a copy editor send a cell step; the host's check against the project decides.
    expect(checkEditBatch('copy-editor', { operations: [setCell(owner, placed, 'row_mon', 'col_open', '10am')] }).ok).toBe(true);
    expect(checkEditBatch('copy-editor', { operations: [{ type: 'instance.editTable', owner, nodeId: placed, prop: 'rates', action: 'removeRow', rowId: 'row_mon' }] }).ok).toBe(false);
  });
});

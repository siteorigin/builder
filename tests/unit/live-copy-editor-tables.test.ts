/**
 * A live session's Copy Editor and tables (#3457): the host may grant a design's table, passed whole to Foundation's
 * Table block, to Copy Editors. They reword its cells and rename its columns; its rows, columns, alignment, imports
 * and links stay the host's, checked against each operation and against every cell the batch leaves.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ComponentDefinition, InstanceNode, OwnerRef, ProjectState, TableValue } from '@shared/types';
import { COPY_EDITOR_CELL_SOURCE, copyEditorOperationProblem } from '@shared/live/copy-editor';
import { TABLE_LIMITS } from '@engine/table';
import { extractPageCopyBrief, pageBriefHolds } from '@engine/editorial-pages';
import { newId } from '@shared/editorial/bytes';
import { checkEditBatch } from '@shared/live/capabilities';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { copyEditableLookup, copyEditableProps, copyEditorBatchProblem } from '@engine/copy-editor';
import { copyBatchProblem, copyEditablePropsOf, copyEditableTablesOf } from '../../src/renderer/src/lib/copy-only';
import { checkHeld, readFields } from '@shared/held';
import { contentTarget, findContent, planReplace } from '@shared/find-content';
import { COPY_LINKS, HOST_ONLY, guestBatchProblem, guestMatches } from '../../src/renderer/src/lib/find-guest';

const BLOCK = 'foundation.block.table';
const BOOK = { type: 'url', target: 'https://example.com/book' } as const;

/** The design's own table, as a new placement starts with it. */
const RATES: TableValue = {
  columns: [
    { id: 'col_item', label: 'Item' },
    { id: 'col_fee', label: 'Fee', align: 'end' }
  ],
  rows: [{ id: 'row_a', cells: { col_item: [{ text: 'Consultation' }], col_fee: [{ text: '$350' }] } }]
};

/** The placement's own table: Monday's hours in bold, and Saturday's booking link. */
const PLACED: TableValue = {
  columns: [
    { id: 'col_day', label: 'Day' },
    { id: 'col_open', label: 'Opens', align: 'end' }
  ],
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
function rates({ copyEditable = true, published = false }: { copyEditable?: boolean; published?: boolean } = {}) {
  let state = createStarterState('blank', 'Tables', false);
  const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
  const step = (ops: EditOperation[]) => {
    const r = applyOperations(state, ops);
    state = r.state;
    return r.results;
  };
  const { definitionId: design, rootNodeId } = step([{ type: 'component.create', name: 'Rates' }])[0] as {
    definitionId: string;
    rootNodeId: string;
  };
  const comp: OwnerRef = { kind: 'component', id: design };
  const block = step([
    {
      type: 'component.setPropSchema',
      definitionId: design,
      prop: 'rates',
      schema: {
        type: 'table',
        label: 'Rates',
        default: RATES,
        ...(copyEditable ? { copyEditable: true } : {}),
        ...(published ? { published: true } : {})
      }
    },
    { type: 'node.insert', owner: comp, parentId: rootNodeId, componentId: 'block.table', props: { rowHeaders: true } }
  ])[1].nodeId as string;
  // Its heading, marked copy too: a granted property that is not a table.
  const heading = step([
    {
      type: 'component.setPropSchema',
      definitionId: design,
      prop: 'title',
      schema: { type: 'string', label: 'Title', default: 'Rates', copyEditable: true }
    },
    { type: 'node.insert', owner: comp, parentId: rootNodeId, index: 0, primitive: 'heading', text: 'Rates' }
  ])[1].nodeId as string;
  step([
    { type: 'node.setBinding', owner: comp, nodeId: heading, field: 'text', binding: { $prop: 'title' } },
    { type: 'node.setBinding', owner: comp, nodeId: block, field: 'prop', prop: 'table', binding: { $prop: 'rates' } }
  ]);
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

const tableOf = (state: ProjectState, owner: OwnerRef, nodeId: string) =>
  (state.pages[owner.id].nodes[nodeId] as InstanceNode).props.rates as TableValue;

const setCell = (owner: OwnerRef, nodeId: string, rowId: string, columnId: string, value: unknown): EditOperation =>
  ({ type: 'instance.editTable', owner, nodeId, prop: 'rates', action: 'setCell', rowId, columnId, value }) as EditOperation;
const renameColumn = (owner: OwnerRef, nodeId: string, columnId: string, value: string): EditOperation => ({
  type: 'instance.editTable',
  owner,
  nodeId,
  prop: 'rates',
  action: 'renameColumn',
  columnId,
  value
});

describe('a group heading in a Copy Editor’s worksheet (#5043)', () => {
  it('holds an unattended worksheet back once a cell it offers becomes a group heading, its words unchanged', async () => {
    const { state, owner, placed } = rates();
    // Its one column named as a heading is, so only how its label is spelled tells the two apart.
    const one: TableValue = {
      columns: [{ id: 'col_day', label: 'group heading' }],
      rows: [{ id: 'row_n', cells: { col_day: [{ text: 'North' }] } }]
    };
    const s1 = applyOperations(state, [{ type: 'instance.setProp', owner, nodeId: placed, prop: 'rates', value: one }]).state;
    const brief = await extractPageCopyBrief(s1, { assignmentId: newId(), pageId: owner.id, title: 'Rates' });
    expect(await pageBriefHolds(s1, brief)).toBe(true);
    const s2 = applyOperations(s1, [
      { type: 'instance.editTable', owner, nodeId: placed, prop: 'rates', action: 'setRowKind', rowId: 'row_n', value: 'heading' }
    ]).state;
    expect(await pageBriefHolds(s2, brief)).toBe(false);
  });
});

describe('a table a design passes to Foundation’s Table block (#3457)', () => {
  it('is granted to Copy Editors when the design marks it', () => {
    const { state, design } = rates();
    expect(copyEditableLookup(state)(design, 'rates')).toBe(true);
    expect(copyEditableProps(state)[design]).toEqual(['rates', 'title']);
    // Unmarked, it stays the host's.
    const unmarked = rates({ copyEditable: false });
    expect(copyEditableLookup(unmarked.state)(unmarked.design, 'rates')).toBe(false);
    expect(copyEditableProps(unmarked.state)[unmarked.design]).toEqual(['title']);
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
    expect(table.columns).toEqual([
      { id: 'col_day', label: 'Day' },
      { id: 'col_open', label: 'Doors open', align: 'end' }
    ]);
    expect(table.rows.map((r) => r.id)).toEqual(['row_mon', 'row_sat']);
    expect(table.rows[0].cells).toEqual({ col_day: [{ text: 'Mondays' }], col_open: [{ text: '10am' }] });
    expect(tableOf(after, owner, bare).rows[0].cells.col_fee).toEqual([{ text: '$375' }]);
    // A cell's words and emphasis may be cleared or filled: a table's rows stay as they are.
    const cleared = copyEdit(state, [setCell(owner, placed, 'row_mon', 'col_open', '')]);
    expect(cleared.problem).toBeNull();
    expect(tableOf(cleared.after, owner, placed).rows[0].cells.col_open).toEqual([]);
    const marked = copyEdit(state, [setCell(owner, placed, 'row_mon', 'col_day', '**Monday** *to Friday*')]);
    expect(marked.problem).toBeNull();
    expect(tableOf(marked.after, owner, placed).rows[0].cells.col_day).toEqual([
      { text: 'Monday', strong: true },
      { text: ' ' },
      { text: 'to Friday', em: true }
    ]);
    // A cell nobody named, stored in the short form, is written again as spans: it still shows the same.
    const short = structuredClone(state);
    ((short.pages[owner.id].nodes[placed] as InstanceNode).props.rates as TableValue).rows[1].cells.col_day = 'Saturday' as never;
    const rewritten = copyEdit(short, [setCell(owner, placed, 'row_mon', 'col_open', '10am')]);
    expect(tableOf(rewritten.after, owner, placed).rows[1].cells.col_day).toEqual([{ text: 'Saturday' }]);
    expect(rewritten.problem).toBeNull();
  });

  it('rewords a linked cell’s words, but never adds, removes or retargets its link', () => {
    const { state, owner, placed } = rates();
    // The same link, by its spans or written as text, with other words around and inside it.
    expect(
      copyEdit(state, [setCell(owner, placed, 'row_sat', 'col_open', [{ text: 'Please ' }, { text: 'book online', link: BOOK }])]).problem
    ).toBeNull();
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
    expect(copyEdit(state, [setCell(owner, placed, 'row_mon', 'col_open', '[9am](https://example.com/hours)')]).problem).toMatchObject({
      message: expect.stringMatching(linkKept)
    });
    // Nor do two links swap places in a cell, or one open in a new tab.
    const ASK = { type: 'url', target: 'https://example.com/ask' } as const;
    // The host's two links in one cell.
    const two = applyOperations(state, [
      setCell(owner, placed, 'row_sat', 'col_open', [{ text: 'book', link: BOOK }, { text: ' or ' }, { text: 'ask', link: ASK }])
    ]).state;
    expect(
      copyEdit(two, [
        setCell(owner, placed, 'row_sat', 'col_open', [{ text: 'Book', link: BOOK }, { text: ', or ' }, { text: 'ask us', link: ASK }])
      ]).problem
    ).toBeNull();
    expect(
      copyEdit(two, [
        setCell(owner, placed, 'row_sat', 'col_open', [{ text: 'book', link: ASK }, { text: ' or ' }, { text: 'ask', link: BOOK }])
      ]).problem
    ).toMatchObject({ message: expect.stringMatching(linkKept) });
    expect(
      copyEdit(state, [setCell(owner, placed, 'row_sat', 'col_open', [{ text: 'book', link: { ...BOOK, newTab: true } }])]).problem
    ).toMatchObject({ message: expect.stringMatching(linkKept) });
    // Nor does a link move to another cell, the table's links all kept.
    const moved = [
      setCell(owner, placed, 'row_sat', 'col_open', 'Call to book'),
      setCell(owner, placed, 'row_sat', 'col_day', `[Saturday](${BOOK.target})`)
    ];
    expect(copyEdit(state, moved).problem).toMatchObject({ message: expect.stringMatching(linkKept) });
  });

  it('leaves the table’s rows, columns, alignment and imports to the host', () => {
    const { state, owner, placed } = rates();
    const edit = (step: Record<string, unknown>) =>
      ({ type: 'instance.editTable', owner, nodeId: placed, prop: 'rates', ...step }) as EditOperation;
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
      expect(copyEditorOperationProblem(op), JSON.stringify(op)).toBe(
        'Only the host can change a table’s rows, columns, alignment or imports.'
      );
      // Each one would apply for the host; the copy editor's batch is refused at that operation.
      const batch = [setCell(owner, placed, 'row_mon', 'col_open', '10am'), op];
      expect(copyEdit(state, batch).problem, JSON.stringify(op)).toEqual({
        operationIndex: 1,
        message: 'Only the host can change a table’s rows, columns, alignment or imports.'
      });
      expect(checkEditBatch('copy-editor', { operations: batch }), JSON.stringify(op)).toMatchObject({
        ok: false,
        error: { code: 'PERMISSION_DENIED' }
      });
    }
    // Replacing the whole table is the host's too, after a cell step of the copy editor's own as much as alone.
    const replace: EditOperation = { type: 'instance.setProp', owner, nodeId: placed, prop: 'rates', value: RATES };
    expect(copyEdit(state, [replace]).problem).toEqual({ operationIndex: 0, message: 'Only the host can change “Rates”.' });
    expect(copyEdit(state, [setCell(owner, placed, 'row_mon', 'col_open', '10am'), replace]).problem).toEqual({
      operationIndex: 1,
      message: 'Only the host can change “Rates”.'
    });
    // A renamed column always has a name: the engine refuses none, and the host refuses a project left with one.
    expect(() => copyEdit(state, [renameColumn(owner, placed, 'col_open', '   ')])).toThrow(/every column needs a name/);
    const unnamed = structuredClone(applyOperations(state, [renameColumn(owner, placed, 'col_open', 'Doors open')]).state);
    ((unnamed.pages[owner.id].nodes[placed] as InstanceNode).props.rates as TableValue).columns[1].label = '  ';
    expect(copyEditorBatchProblem(state, unnamed, [renameColumn(owner, placed, 'col_open', 'Doors open')])).toMatchObject({
      message: expect.stringMatching(/without a name/)
    });
  });

  it('refuses a forged operation, and a project changed beyond the cells and names its operations name', () => {
    const { state, owner, placed, bare } = rates();
    // A cell step carrying a structural step's fields, a binding, no row, column or words, or more than a cell holds.
    for (const forged of [
      { ...setCell(owner, placed, 'row_mon', 'col_open', '10am'), index: 0 },
      setCell(owner, placed, 'row_mon', '', '10am'),
      setCell(owner, placed, '', 'col_open', '10am'),
      setCell(owner, placed, 'row_mon', 'col_open', undefined),
      setCell(owner, placed, 'row_mon', 'col_open', 7),
      { ...renameColumn(owner, placed, '', 'Opens') },
      { ...renameColumn(owner, placed, 'col_open', 'Opens'), value: ['Opens'] },
      setCell(owner, placed, 'row_mon', 'col_open', ' '.repeat(COPY_EDITOR_CELL_SOURCE + 1)),
      setCell(
        owner,
        placed,
        'row_mon',
        'col_open',
        Array.from({ length: 2000 }, () => ({ text: 'x' }))
      ),
      { ...setCell(owner, placed, 'row_mon', 'col_open', '10am'), cells: ['a', 'b'] },
      { ...setCell(owner, placed, 'row_mon', 'col_open', '10am'), mode: 'replace', rows: [['a']] },
      { ...renameColumn(owner, placed, 'col_open', 'Opens'), rowId: 'row_mon' },
      setCell(owner, placed, 'row_mon', 'col_open', [{ text: 'x', link: { $prop: 'rates' } }]),
      { type: 'instance.editTable', owner, nodeId: placed, prop: 'rates', action: 'setCell', columnId: 'col_open', value: 'x' },
      { type: 'instance.editTable', owner, nodeId: placed, prop: 'rates', action: 'renameColumn', columnId: 'col_open' }
    ] as EditOperation[])
      expect(copyEditorOperationProblem(forged), JSON.stringify(forged)).not.toBeNull();
    // Outside the site's pages.
    expect(
      copyEditorOperationProblem({ ...setCell({ kind: 'component', id: 'x' }, placed, 'row_mon', 'col_open', '10am') })
    ).not.toBeNull();
    // The step itself is a copy editor's to send, as long as the engine would take it.
    expect(copyEditorOperationProblem(setCell(owner, placed, 'row_mon', 'col_open', 'x'.repeat(COPY_EDITOR_CELL_SOURCE)))).toBeNull();
    expect(COPY_EDITOR_CELL_SOURCE).toBe(TABLE_LIMITS.cellSource);
    // Over the wire, a cell step that carries a position is refused before anything runs.
    expect(
      checkEditBatch('copy-editor', {
        operations: [{ ...setCell(owner, placed, 'row_mon', 'col_open', '10am'), index: 0 } as EditOperation]
      })
    ).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });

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
    expect(
      forge((t) => (t.rows[1].cells.col_open = [{ text: 'book', link: { type: 'url', target: 'https://example.net/' } }]))
    ).not.toBeNull();
    expect(forge((t) => (t.columns[0].label = 'Weekday'))).not.toBeNull();
    expect(forge((t) => (t.columns[1].align = 'center'))).not.toBeNull();
    expect(forge((t) => delete t.columns[1].align)).not.toBeNull();
    expect(forge((t) => t.rows.reverse())).not.toBeNull();
    expect(forge((t) => t.rows.push({ id: 'row_sun', cells: { col_day: [{ text: 'Sunday' }], col_open: [] } }))).not.toBeNull();
    expect(forge((t) => (t.rows[0].cells.col_open = [{ text: '10am', link: BOOK }]))).not.toBeNull();
    expect(forge((t) => (t.rows[0].cells.col_open = '10am' as never))).not.toBeNull();
    expect(forge((t) => (t.columns[1].label = 'Doors'))).not.toBeNull();
    expect(forge((t) => t.columns.push({ id: 'col_close', label: 'Closes' }))).not.toBeNull();
    expect(forge((t) => t.columns.reverse())).not.toBeNull();
    expect(forge((t) => Object.assign(t, { caption: 'Hours' }))).not.toBeNull();
    expect(forge((t) => Object.assign(t.rows[0], { note: 'x' }))).not.toBeNull();
    // Words changed in another row's cell of the same column, its link kept.
    expect(forge((t) => (t.rows[1].cells.col_open = [{ text: 'Call to ' }, { text: 'reserve', link: BOOK }]))).not.toBeNull();
    // A link a cell nobody named stores on a span of only spaces, which shows nothing, dropped as the engine writes it again.
    const hidden = structuredClone(state);
    ((hidden.pages[owner.id].nodes[placed] as InstanceNode).props.rates as TableValue).rows[1].cells.col_day = [
      { text: 'Saturday' },
      { text: ' ', link: BOOK }
    ];
    const dropped = copyEdit(hidden, [setCell(owner, placed, 'row_mon', 'col_open', '10am')]);
    expect(JSON.stringify(tableOf(dropped.after, owner, placed).rows[1].cells.col_day)).not.toContain(BOOK.target);
    expect(dropped.problem).toMatchObject({ message: expect.stringMatching(/links/) });
    // A column rename that leaves a cell changed too.
    const rename = renameColumn(owner, placed, 'col_open', 'Doors open');
    const renamed = structuredClone(applyOperations(state, [rename]).state);
    ((renamed.pages[owner.id].nodes[placed] as InstanceNode).props.rates as TableValue).rows[0].cells.col_open = [{ text: '11am' }];
    expect(copyEditorBatchProblem(state, renamed, [rename])).not.toBeNull();
    // A column rename that leaves another column renamed too.
    const both = structuredClone(applyOperations(state, [rename]).state);
    ((both.pages[owner.id].nodes[placed] as InstanceNode).props.rates as TableValue).columns[0].label = 'Weekday';
    expect(copyEditorBatchProblem(state, both, [rename])).not.toBeNull();
    // A table step on a granted property that is not a table, or on a table the placement takes from elsewhere.
    expect(
      copyEditorBatchProblem(state, state, [
        { type: 'instance.editTable', owner, nodeId: placed, prop: 'title', action: 'renameColumn', columnId: 'col_open', value: 'x' }
      ])
    ).toEqual({ operationIndex: 0, message: 'Only the host can change “Title”.' });
    const bound = structuredClone(state);
    (bound.pages[owner.id].nodes[placed] as InstanceNode).props.rates = { $prop: 'rates' };
    expect(copyEditorBatchProblem(bound, bound, [op])).toEqual({
      operationIndex: 0,
      message: 'A copy editor cannot change content that comes from elsewhere.'
    });
    // A cell named on one placement, changed on the other.
    const other = structuredClone(after);
    (other.pages[owner.id].nodes[bare] as InstanceNode).props.rates = {
      ...RATES,
      rows: [{ id: 'row_a', cells: { col_item: [{ text: 'Consultation' }], col_fee: [{ text: '$1' }] } }]
    };
    expect(copyEditorBatchProblem(state, other, [op])).not.toBeNull();
  });

  it('grants nothing on a code component’s table, however it is marked, nor on the Table block placed by itself', () => {
    const { state, owner } = rates();
    // A code component of the project's own, its table marked for Copy Editors.
    const code: ComponentDefinition = {
      ...structuredClone(state.components[BLOCK]),
      id: 'project.prices',
      name: 'Prices',
      owner: 'project',
      provenance: { createdBy: 'user' }
    };
    (code.properties.table as { copyEditable?: true }).copyEditable = true;
    let s: ProjectState = { ...state, components: { ...state.components, [code.id]: code } };
    const placedCode = applyOperations(s, [{ type: 'node.insert', owner, parentId: null, definitionId: code.id }]);
    s = placedCode.state;
    const codeNode = placedCode.results[0].nodeId as string;
    expect(copyEditableLookup(s)(code.id, 'table')).toBe(false);
    expect(copyEditableProps(s)[code.id]).toBeUndefined();
    const cell = (nodeId: string, at: ProjectState): EditOperation => {
      const t = (at.pages[owner.id].nodes[nodeId] as InstanceNode).props.table as TableValue | undefined;
      const table =
        t ?? (at.components[(at.pages[owner.id].nodes[nodeId] as InstanceNode).definitionId].properties.table.default as TableValue);
      return {
        type: 'instance.editTable',
        owner,
        nodeId,
        prop: 'table',
        action: 'setCell',
        rowId: table.rows[0].id,
        columnId: table.columns[0].id,
        value: 'Changed'
      } as EditOperation;
    };
    expect(copyEdit(s, [cell(codeNode, s)]).problem).toMatchObject({
      operationIndex: 0,
      message: expect.stringMatching(/^Only the host can change/)
    });
    // Foundation's own Table block, placed on the page by itself: its code decides what it shows.
    const inserted = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, componentId: 'block.table' }]);
    const after = inserted.state;
    const blockNode = inserted.results[0].nodeId as string;
    expect((after.pages[owner.id].nodes[blockNode] as InstanceNode).definitionId).toBe(BLOCK);
    expect(copyEditableLookup(after)(BLOCK, 'table')).toBe(false);
    expect(copyEdit(after, [cell(blockNode, after)]).problem).toMatchObject({
      operationIndex: 0,
      message: expect.stringMatching(/^Only the host can change/)
    });
  });

  it('grants nothing when the design’s block is not exactly the one Foundation ships, or the table is used for anything else', () => {
    const { state, owner, design, block } = rates();
    const withDef = (def: ComponentDefinition) => ({ ...state, components: { ...state.components, [def.id]: def } });
    /** The project with the design's tree changed, as no operation made it. */
    const withTree = (change: (nodes: Record<string, unknown>) => void) => {
      const s = structuredClone(state);
      change(s.components[design].tree!.nodes as Record<string, unknown>);
      return copyEditableLookup(s)(design, 'rates');
    };
    expect(withTree(() => undefined)).toBe(true);
    // Passed to Foundation's Data table, shipped as it is, rather than its Table block.
    const data = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, componentId: 'data.table' }]).state;
    const dataId = Object.keys(data.components).find((id) => data.components[id].componentId === 'data.table')!;
    const asData = structuredClone(data);
    (asData.components[design].tree!.nodes[block] as InstanceNode).definitionId = dataId;
    expect(copyEditableLookup(data)(design, 'rates')).toBe(true);
    expect(copyEditableLookup(asData)(design, 'rates')).toBe(false);
    // Passed to the block's caption too, or one field of it, or the block shown once for each item of a list.
    expect(withTree((nodes) => Object.assign((nodes[block] as InstanceNode).props, { caption: { $prop: 'rates' } }))).toBe(false);
    expect(withTree((nodes) => ((nodes[block] as InstanceNode).props.table = { $prop: 'rates', field: 'rows' }))).toBe(false);
    expect(
      withTree((nodes) => {
        for (const n of Object.values(nodes) as { children?: string[] }[])
          if (n.children?.includes(block)) n.children = n.children.map((id) => (id === block ? 'repeat_rows' : id));
        nodes.repeat_rows = { id: 'repeat_rows', kind: 'repeat', list: { $prop: 'items' }, children: [block] };
      })
    ).toBe(false);
    // The block's code changed in the project.
    const changed = { ...state.components[BLOCK], source: `${state.components[BLOCK].source}\n<p>{table}</p>` } as ComponentDefinition;
    expect(copyEditableLookup(withDef(changed))(design, 'rates')).toBe(false);
    // The design passes its table to the block and also tests whether it is set.
    const comp: OwnerRef = { kind: 'component', id: design };
    const tested = applyOperations(state, [
      { type: 'node.setBinding', owner: comp, nodeId: block, field: 'when', binding: { $prop: 'rates' } }
    ] as EditOperation[]);
    expect(copyEditableLookup(tested.state)(design, 'rates')).toBe(false);
    // The design marks a table it never shows.
    const unused = applyOperations(state, [
      { type: 'node.setBinding', owner: comp, nodeId: block, field: 'prop', prop: 'table', binding: null }
    ] as EditOperation[]);
    expect(copyEditableLookup(unused.state)(design, 'rates')).toBe(false);
  });
});

describe('a Copy Editor’s editor and a granted table (#3458)', () => {
  it('sends the host a granted table’s cell and column steps, and holds the rest as the host would', () => {
    const { state, owner, design, placed, bare } = rates();
    const grant = { props: copyEditableProps(state), paused: false };
    expect(grant.props[design]).toEqual(['rates', 'title']);
    const at = (nodeId: string) => ({ owner, instancePath: [], nodeId });
    // The table is not offered as a whole value to replace; its cells and names are, one at a time.
    expect(copyEditablePropsOf(state, grant, at(placed))).toEqual(['title']);
    expect(copyEditableTablesOf(state, grant, at(placed))).toEqual(['rates']);
    expect(copyEditableTablesOf(state, grant, at(bare))).toEqual(['rates']);
    const allowed = [
      setCell(owner, placed, 'row_mon', 'col_open', '10am'),
      renameColumn(owner, placed, 'col_open', 'Doors open'),
      setCell(owner, bare, 'row_a', 'col_fee', '$375'),
      // A linked cell's words, its link kept, in either form.
      setCell(owner, placed, 'row_sat', 'col_open', [{ text: 'Please ' }, { text: 'book online', link: BOOK }]),
      setCell(owner, placed, 'row_sat', 'col_open', `Phone or [book here](${BOOK.target})`),
      // Its words cleared: the row stays.
      setCell(owner, placed, 'row_mon', 'col_open', '')
    ];
    for (const op of allowed) {
      expect(copyBatchProblem(state, grant, [op]), JSON.stringify(op)).toBeNull();
      // And the host agrees.
      expect(copyEdit(state, [op]).problem, JSON.stringify(op)).toBeNull();
    }
    // What the host refuses against the project, held before it is sent, with the host's own words.
    const links = 'A copy editor rewords a table’s cells but does not add, remove or change its links.';
    expect(copyBatchProblem(state, grant, [setCell(owner, placed, 'row_sat', 'col_open', 'Call to book')])).toEqual({
      operationIndex: 0,
      message: links
    });
    expect(copyBatchProblem(state, grant, [setCell(owner, placed, 'row_mon', 'col_open', '[9am](https://example.com/hours)')])).toEqual({
      operationIndex: 0,
      message: links
    });
    expect(
      copyBatchProblem(state, grant, [setCell(owner, placed, 'row_sat', 'col_open', 'Call to [book](https://evil.example/book)')])
    ).toEqual({ operationIndex: 0, message: links });
    expect(copyBatchProblem(state, grant, [renameColumn(owner, placed, 'col_open', '   ')])).toEqual({
      operationIndex: 0,
      message: 'A copy editor renames a table’s columns but does not leave one without a name.'
    });
    // Too long for the engine, here as at the host: never sent.
    const long = renameColumn(owner, placed, 'col_open', 'x'.repeat(TABLE_LIMITS.label + 1));
    expect(copyBatchProblem(state, grant, [long])).toMatchObject({ operationIndex: 0, message: expect.stringMatching(/longer than 80/) });
    expect(() => copyEdit(state, [long])).toThrow(/longer than 80/);
    const wordy = setCell(owner, placed, 'row_mon', 'col_open', 'x'.repeat(TABLE_LIMITS.cell + 1));
    expect(copyBatchProblem(state, grant, [wordy])).toMatchObject({ operationIndex: 0, message: expect.stringMatching(/longer than 300/) });
    expect(() => copyEdit(state, [wordy])).toThrow(/longer than 300/);
    expect(
      copyBatchProblem(state, grant, [
        setCell(owner, placed, 'row_mon', 'col_open', '10am'),
        { type: 'instance.editTable', owner, nodeId: placed, prop: 'rates', action: 'removeRow', rowId: 'row_mon' }
      ])
    ).toMatchObject({ operationIndex: 1 });
    expect(copyBatchProblem(state, grant, [{ type: 'instance.setProp', owner, nodeId: placed, prop: 'rates', value: PLACED }])).toEqual({
      operationIndex: 0,
      message: 'Only the host can change that.'
    });
    // A table the design does not mark is not offered, and its steps are held.
    const unmarked = rates({ copyEditable: false });
    const none = { props: copyEditableProps(unmarked.state), paused: false };
    expect(copyEditableTablesOf(unmarked.state, none, { owner: unmarked.owner, instancePath: [], nodeId: unmarked.placed })).toEqual([]);
    expect(copyBatchProblem(unmarked.state, none, [setCell(unmarked.owner, unmarked.placed, 'row_mon', 'col_open', '10am')])).toEqual({
      operationIndex: 0,
      message: 'Only the host can change that.'
    });
    // The role lets a copy editor send a cell step, never a structural one.
    expect(checkEditBatch('copy-editor', { operations: [setCell(owner, placed, 'row_mon', 'col_open', '10am')] }).ok).toBe(true);
    expect(
      checkEditBatch('copy-editor', {
        operations: [{ type: 'instance.editTable', owner, nodeId: placed, prop: 'rates', action: 'removeRow', rowId: 'row_mon' }]
      }).ok
    ).toBe(false);
  });
});

describe('a Copy Editor’s cell edit beside the host’s (#3458)', () => {
  /** A cell the guest began typing in on `base`, checked against the project as it is now, as the editor checks it before sending. */
  const typedOn = (base: ProjectState, now: ProjectState, op: EditOperation) => {
    const reads = readFields(base, [op]);
    expect(reads?.every((r) => r.found)).toBe(true);
    return checkHeld(
      now,
      [op],
      reads!.map((r) => (r.found ? r.value : undefined))
    );
  };

  it('holds a stale cell, edited after the host changed it, and never writes over the host’s change', () => {
    const { state: base, owner, placed } = rates();
    const mine = setCell(owner, placed, 'row_mon', 'col_open', '10am');
    // The host rewords the same cell while the guest types: the guest's words are held beside the host's.
    const reworded = applyOperations(base, [setCell(owner, placed, 'row_mon', 'col_open', '9:30am')]).state;
    expect(typedOn(base, reworded, mine)).toMatchObject({ kind: 'changed' });
    // The host links the cell's words: held too, and sent anyway it is refused here and by the host, the link kept.
    const linked = applyOperations(base, [setCell(owner, placed, 'row_mon', 'col_open', '[9am](https://example.com/hours)')]).state;
    expect(typedOn(base, linked, mine)).toMatchObject({ kind: 'changed' });
    const grant = { props: copyEditableProps(linked), paused: false };
    expect(copyBatchProblem(linked, grant, [mine])).toMatchObject({ message: expect.stringMatching(/links/) });
    expect(copyEdit(linked, [mine]).problem).toMatchObject({ message: expect.stringMatching(/links/) });
    // The host removes the row, or the column: the guest's cell is gone, and nothing is sent.
    expect(
      typedOn(
        base,
        applyOperations(base, [{ type: 'instance.editTable', owner, nodeId: placed, prop: 'rates', action: 'removeRow', rowId: 'row_mon' }])
          .state,
        mine
      )
    ).toMatchObject({ kind: 'gone' });
    expect(
      typedOn(
        base,
        applyOperations(base, [
          { type: 'instance.editTable', owner, nodeId: placed, prop: 'rates', action: 'removeColumn', columnId: 'col_open' }
        ]).state,
        mine
      )
    ).toMatchObject({ kind: 'gone' });
  });

  it('saves a cell typed while the host edited elsewhere in the table, keeping both edits', () => {
    const { state: base, owner, placed } = rates();
    const mine = setCell(owner, placed, 'row_sat', 'col_open', `Phone or [book](${BOOK.target})`);
    // The host rewords another row, renames the guest's column and realigns it while the guest types.
    const host = [
      setCell(owner, placed, 'row_mon', 'col_open', '8am'),
      renameColumn(owner, placed, 'col_open', 'Doors'),
      {
        type: 'instance.editTable',
        owner,
        nodeId: placed,
        prop: 'rates',
        action: 'alignColumn',
        columnId: 'col_open',
        value: 'center'
      } as EditOperation
    ];
    const now = applyOperations(base, host).state;
    expect(typedOn(base, now, mine)).toEqual({ kind: 'apply' });
    const grant = { props: copyEditableProps(now), paused: false };
    expect(copyBatchProblem(now, grant, [mine])).toBeNull();
    const { problem, after } = copyEdit(now, [mine]);
    expect(problem).toBeNull();
    const table = tableOf(after, owner, placed);
    expect(table.columns[1]).toEqual({ id: 'col_open', label: 'Doors', align: 'center' });
    expect(table.rows[0].cells.col_open).toEqual([{ text: '8am' }]);
    expect(table.rows[1].cells.col_open).toEqual([{ text: 'Phone or ' }, { text: 'book', link: BOOK }]);
  });
});

describe('a Copy Editor’s Find and replace in a granted table (#3458)', () => {
  it('finds and replaces a granted table’s cell words and column names, and holds its links and an ungranted table’s', () => {
    const { state, owner, placed, bare } = rates({ published: true });
    const grant = { props: copyEditableProps(state), paused: false };
    const ms = guestMatches(state, findContent(state, 'book'), 'copy-editor', grant);
    const cell = ms.find((m) => m.field.nodeId === placed && m.field.source?.kind === 'tableCell' && m.kind === 'text');
    expect(cell, JSON.stringify(ms.map((m) => [m.field.source, m.kind, m.blocked]))).toBeDefined();
    expect(cell!.blocked).toBeUndefined();
    // Where its link goes is the host's.
    const address = ms.find((m) => m.field.nodeId === placed && m.field.source?.kind === 'tableCell' && m.kind === 'link');
    expect(address?.blocked).toBe(COPY_LINKS);
    // Replaced, the words change and the link stays: the editor and the host both let it through.
    const plan = planReplace(
      state,
      ms.filter((m) => !m.blocked && m.field.nodeId === placed),
      'reserve'
    );
    expect(plan.error).toBeUndefined();
    expect(plan.operations).toEqual([
      setCell(owner, placed, 'row_sat', 'col_open', [{ text: 'Call to ' }, { text: 'reserve', link: BOOK }])
    ]);
    expect(guestBatchProblem(state, plan, 'copy-editor', grant)).toBeNull();
    const { problem, after } = copyEdit(state, plan.operations);
    expect(problem).toBeNull();
    expect(tableOf(after, owner, placed).rows[1].cells.col_open).toEqual([{ text: 'Call to ' }, { text: 'reserve', link: BOOK }]);

    // A column's name, on the placement showing its design's table (the other's own table has no such column).
    const names = guestMatches(state, findContent(state, 'Fee'), 'copy-editor', grant).filter(
      (m) => m.field.source?.kind === 'tableColumn'
    );
    expect(names.map((m) => [m.field.nodeId, m.blocked])).toEqual([[bare, undefined]]);
    const renamed = planReplace(state, names, 'Price');
    expect(renamed.operations).toEqual([renameColumn(owner, bare, 'col_fee', 'Price')]);
    expect(guestBatchProblem(state, renamed, 'copy-editor', grant)).toBeNull();
    expect(copyEdit(state, renamed.operations).problem).toBeNull();

    // Open lands on the cell in the placement's Inspector: its table, row and column.
    expect(contentTarget(state, cell!.field, owner.id)).toMatchObject({
      pageId: owner.id,
      selection: { owner, nodeId: placed },
      table: { prop: 'rates', rowId: 'row_sat', columnId: 'col_open' }
    });
    expect(contentTarget(state, names[0].field, owner.id)).toMatchObject({
      selection: { owner, nodeId: bare },
      table: { prop: 'rates', columnId: 'col_fee' }
    });

    // A table the design does not offer is the host's, its words held.
    const unmarked = rates({ copyEditable: false, published: true });
    const none = { props: copyEditableProps(unmarked.state), paused: false };
    const held = guestMatches(unmarked.state, findContent(unmarked.state, 'Monday'), 'copy-editor', none).filter(
      (m) => m.field.source?.kind === 'tableCell'
    );
    expect(held.length).toBeGreaterThan(0);
    for (const m of held) expect(m.blocked).toBe(HOST_ONLY);
  });
});

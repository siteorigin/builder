import { useId, useMemo, useState } from 'react';
import { ClipboardPaste, TriangleAlert } from 'lucide-react';
import type { TableProp, TableValue } from '@shared/types';
import { editTable, tableSeen, type TableEdit } from '@engine/table';
import { cellText, columnAlignment, columnTitle } from '@shared/table-editor';
import { Modal } from '../components/ui';
import { previewCell } from './TableImportDialog';
import './TableImportDialog.css';

/** Rows of the table shown around the pasted cells before the rest are counted. */
const PREVIEW_ROWS = 8;

const alignClass = (align: string) => (align === 'start' ? '' : `is-${align}`);
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * Cells pasted into one cell of a table as a block (issue #4127), spread from that cell rightwards and downwards as a
 * spreadsheet does. What changes is shown first: the cells written, those whose words it replaces, and the rows and
 * columns it adds. Pasting is one step, and the dialog stays open if it is refused. The words can still go into the
 * one cell as they would have before.
 */
export function TablePasteDialog({
  schema,
  table,
  rowId,
  columnId,
  block,
  refused,
  onPaste,
  onOneCell,
  onClose
}: {
  schema: TableProp;
  table: TableValue;
  /** The cell the block was pasted into: its top left. */
  rowId: string;
  columnId: string;
  block: string[][];
  /** Why the project refused the paste, once it has. */
  refused?: string;
  /** Paste the cells; false when the project refused. */
  onPaste: (edit: TableEdit) => Promise<boolean>;
  /** Put the pasted text into the cell it was pasted into, on one line. */
  onOneCell: () => void;
  onClose: () => void;
}) {
  const uid = useId();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  // Worked out on the table as it stands, so what is sent is what is shown (`seen` refuses it once that differs).
  const plan = useMemo((): { edit: TableEdit; top: number; left: number; result: TableValue } | { problem: string } => {
    const edit: TableEdit = { action: 'pasteCells', rowId, columnId, rows: block, seen: tableSeen(table, 'replace') };
    const top = table.rows.findIndex((r) => r.id === rowId);
    const left = table.columns.findIndex((c) => c.id === columnId);
    if (top < 0 || left < 0) return { problem: 'The cell the cells were pasted into has been removed.' };
    try {
      return { edit, top, left, result: editTable(table, edit, schema.label, previewCell).value };
    } catch (e) {
      // Said without the table's name, which the dialog's title already gives.
      const message = (e as Error).message;
      return { problem: message.startsWith(`${schema.label}: `) ? message.slice(schema.label.length + 2) : message };
    }
  }, [table, rowId, columnId, block, schema.label]);

  const ready = 'edit' in plan ? plan : null;
  const cellThere = table.rows.some((r) => r.id === rowId) && table.columns.some((c) => c.id === columnId);
  const width = block.reduce((n, r) => Math.max(n, r.length), 0);
  const written = block.reduce((n, r) => n + r.length, 0);
  /** Whether the cell at this place in the result is one the block writes. */
  const pasted = (row: number, column: number) =>
    !!ready &&
    row >= ready.top &&
    row < ready.top + block.length &&
    column >= ready.left &&
    column - ready.left < block[row - ready.top].length;
  // Cells with words in them now that the block writes over.
  const replaced = ready
    ? table.rows.reduce((n, r, i) => n + table.columns.filter((c, j) => pasted(i, j) && !!cellText(r, c.id).trim()).length, 0)
    : 0;
  const addedRows = ready ? ready.result.rows.length - table.rows.length : 0;
  const addedColumns = ready ? ready.result.columns.slice(table.columns.length) : [];
  const start = ready ? ready.top : 0;
  const shown = ready ? ready.result.rows.slice(start, start + Math.max(block.length, 1)).slice(0, PREVIEW_ROWS) : [];
  const corner = ready ? `the “${columnTitle(table.columns[ready.left], ready.left)}” cell of row ${ready.top + 1}` : '';

  const outcome = ready
    ? [
        `Fills ${written === 1 ? 'a cell' : `${written} cells`}, ${plural(block.length, 'row')} by ${plural(width, 'column')}, from ${corner}.`,
        addedRows > 0 && `Adds ${addedRows === 1 ? 'a row' : `${addedRows} rows`}.`,
        addedColumns.length > 0 &&
          `Adds ${addedColumns.length === 1 ? 'the column' : 'the columns'} ${addedColumns
            .map((c) => `“${c.label}”`)
            .join(addedColumns.length === 2 ? ' and ' : ', ')}.`
      ]
        .filter(Boolean)
        .join(' ')
    : '';

  const run = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setFailed(false);
    if (await onPaste(ready.edit)) return;
    setBusy(false);
    setFailed(true);
  };

  const problem = 'problem' in plan ? plan.problem : failed ? (refused ?? 'The cells weren’t pasted.') : '';

  return (
    <Modal
      title={`Paste cells into ${schema.label}`}
      icon={<ClipboardPaste />}
      onClose={onClose}
      busy={busy}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          {/* Gone with the cell it was pasted into. */}
          <button className="btn" data-testid="table-paste-one" onClick={onOneCell} disabled={busy || !cellThere}>
            Paste into this cell only
          </button>
          <button
            className="btn btn-primary"
            data-testid="table-paste-confirm"
            disabled={busy}
            aria-disabled={!ready || undefined}
            aria-describedby={problem ? `${uid}-problem` : `${uid}-outcome${replaced ? ` ${uid}-replaces` : ''}`}
            onClick={() => void run()}
          >
            {`Paste ${written === 1 ? 'a cell' : `${written} cells`}`}
          </button>
        </>
      }
    >
      <div className="table-import">
        {problem && (
          <div className="field-error" role="alert" id={`${uid}-problem`} data-testid="table-paste-problem">
            {problem}
          </div>
        )}
        {ready && (
          <div className="table-import-preview">
            <p className="insp-note" id={`${uid}-outcome`} data-testid="table-paste-outcome">
              {outcome}
            </p>
            {replaced > 0 && (
              <p className="table-import-replaces" id={`${uid}-replaces`}>
                <TriangleAlert aria-hidden="true" />
                <span>{`Replaces the words in ${replaced === 1 ? 'a cell' : `${replaced} cells`}. Undo puts them back.`}</span>
              </p>
            )}
            <div className="table-import-preview-head">
              <span>Preview</span>
              {block.length > PREVIEW_ROWS && (
                <span className="table-import-shown">
                  First {PREVIEW_ROWS} of {block.length} rows
                </span>
              )}
            </div>
            <div className="table-import-scroll" role="region" aria-label="Preview" tabIndex={0}>
              <table>
                <thead>
                  <tr>
                    {ready.result.columns.map((c, i) => (
                      <th key={c.id} scope="col" className={alignClass(columnAlignment(c)) || undefined}>
                        {columnTitle(c, i)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r, k) => (
                    <tr key={r.id}>
                      {ready.result.columns.map((c, j) => (
                        <td
                          key={c.id}
                          className={
                            [alignClass(columnAlignment(c)), pasted(start + k, j) && 'is-pasted'].filter(Boolean).join(' ') || undefined
                          }
                        >
                          <span>{cellText(r, c.id)}</span>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

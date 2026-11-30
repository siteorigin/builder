import { useId, useMemo, useRef, useState } from 'react';
import { FileUp, TableProperties } from 'lucide-react';
import type { TableProp, TableValue } from '@shared/types';
import { editTable, tableSeen, TABLE_LIMITS, type CellReader, type TableEdit } from '@engine/table';
import { fail } from '@engine/tree';
import { cellSpans } from '@shared/table-cells';
import { csvFileFormat, PASTE_FORMATS, readPastedRows, type PasteFormat } from '@shared/table-paste';
import { Modal } from '../components/ui';
import { api } from '../store';
import { cellText, columnTitle, importButtonLabel, namesColumns } from '../lib/table-editor';
import './TableImportDialog.css';

/** Rows shown before the rest are counted. */
const PREVIEW_ROWS = 5;

/** The engine's reading of a cell, as far as it can be checked here: its words, within what a cell holds. */
const previewCell: CellReader = (raw, what) => {
  const spans = cellSpans(raw);
  if (spans.reduce((n, s) => n + s.text.length, 0) > TABLE_LIMITS.cell) fail(`${what}: text is longer than ${TABLE_LIMITS.cell} characters.`);
  return spans;
};

/**
 * Rows brought into a table at once: pasted from a spreadsheet or read from a file, with where they will land shown
 * before anything changes. Importing is one step, and the dialog stays open, its rows still in it, if it is refused.
 */
export function TableImportDialog({
  schema,
  table,
  refused,
  onImport,
  onClose
}: {
  schema: TableProp;
  table: TableValue;
  /** Why the project refused the import, once it has. */
  refused?: string;
  /** Import the rows; false when the project refused. */
  onImport: (edit: TableEdit, count: number) => Promise<boolean>;
  onClose: () => void;
}) {
  const uid = useId();
  const [text, setText] = useState('');
  const [format, setFormat] = useState<PasteFormat | null>(null);
  const [headersChoice, setHeaders] = useState<boolean | null>(null);
  const [mode, setMode] = useState<'append' | 'replace'>('append');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [fileProblem, setFileProblem] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);

  // One row past the most a table holds (and its header) is enough to tell there are too many.
  const read = useMemo(() => (text.trim() ? readPastedRows(text, format ?? undefined, TABLE_LIMITS.rows + 2) : null), [text, format]);
  const first = read?.ok ? read.rows[0] : undefined;
  // A Markdown table's first row is its header, and so is one that names this table's columns.
  const headers = headersChoice ?? (!!first && (read!.format === 'markdown' || namesColumns(first, table)));
  const body = read?.ok ? read.rows.slice(headers ? 1 : 0) : [];

  const plan = useMemo((): { edit: TableEdit; result: TableValue } | { problem: string } | null => {
    if (!read) return null;
    if (!read.ok) return { problem: read.message };
    if (!body.length) return { problem: headers ? 'There are no rows under the header.' : 'There are no rows here.' };
    if (body.length > TABLE_LIMITS.rows) return { problem: `That is more than ${TABLE_LIMITS.rows} rows, the most a table holds.` };
    const edit: TableEdit = { action: 'importRows', mode, rows: body, ...(headers ? { headers: first } : {}), seen: tableSeen(table, mode) };
    try {
      return { edit, result: editTable(table, edit, schema.label, previewCell).value };
    } catch (e) {
      return { problem: (e as Error).message };
    }
  }, [read, headers, mode, table, schema.label]); // eslint-disable-line react-hooks/exhaustive-deps

  const ready = plan && 'edit' in plan ? plan : null;
  const count = ready ? body.length : 0;
  const added = ready ? ready.result.rows.slice(-count) : [];
  const removed = ready && mode === 'replace' ? table.columns.filter((c) => !ready.result.columns.some((x) => x.id === c.id)) : [];

  const choose = async () => {
    setFileProblem('');
    const file = await api.dialogs.chooseTableFile().catch((e: unknown) => ({ ok: false as const, message: e instanceof Error ? e.message : String(e) }));
    if (!file.ok) return void setFileProblem(file.message ?? '');
    setText(file.text);
    // A file's name says what parts its cells; a .csv may be parted by semicolons, which the text itself shows.
    setFormat(/\.tsv$/i.test(file.name) ? 'tab' : /\.csv$/i.test(file.name) ? csvFileFormat(file.text) : null);
    setHeaders(null);
    setFailed(false);
    area.current?.focus();
  };

  const run = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setFailed(false);
    const ok = await onImport(ready.edit, count);
    if (ok) return;
    setBusy(false);
    setFailed(true);
  };

  const problem = plan && 'problem' in plan ? plan.problem : failed ? (refused ?? 'The rows weren’t imported.') : fileProblem;

  return (
    <Modal
      title={`Import rows into ${schema.label}`}
      icon={<TableProperties />}
      onClose={onClose}
      busy={busy}
      wide
      dismissOnBackdrop={!text}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn btn-primary" data-testid="table-import-confirm" disabled={busy || !ready} onClick={() => void run()}>
            {importButtonLabel(count, mode === 'replace')}
          </button>
        </>
      }
    >
      <div className="table-import">
        <div className="table-import-source">
          <label htmlFor={`${uid}-text`}>Paste cells from a spreadsheet, CSV text or a Markdown table</label>
          <button className="btn btn-sm" disabled={busy} onClick={() => void choose()}>
            <FileUp /> Choose file…
          </button>
        </div>
        <textarea
          ref={area}
          id={`${uid}-text`}
          className="textarea table-import-text"
          data-testid="table-import-text"
          autoFocus
          wrap="off"
          spellCheck={false}
          value={text}
          disabled={busy}
          onChange={(e) => {
            setText(e.target.value);
            setFailed(false);
            setFileProblem('');
            // Nothing left of what the choices were made about.
            if (!e.target.value) (setFormat(null), setHeaders(null));
          }}
        />
        <div className="table-import-options">
          <label>
            Read as
            <select className="select sm" data-testid="table-import-format" value={format ?? ''} disabled={busy} onChange={(e) => setFormat((e.target.value || null) as PasteFormat | null)}>
              <option value="">{read && !format ? `Automatic: ${PASTE_FORMATS.find((f) => f.value === read.format)!.label}` : 'Automatic'}</option>
              {PASTE_FORMATS.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          <label className="table-import-check">
            <input type="checkbox" data-testid="table-import-headers" checked={headers} disabled={busy} onChange={(e) => setHeaders(e.target.checked)} /> First row is headers
          </label>
          <span className="table-import-mode" role="radiogroup" aria-label="Where the rows go">
            <label>
              <input type="radio" name={`${uid}-mode`} checked={mode === 'append'} disabled={busy} onChange={() => setMode('append')} /> Add after the rows here
            </label>
            <label>
              <input type="radio" name={`${uid}-mode`} data-testid="table-import-replace" checked={mode === 'replace'} disabled={busy} onChange={() => setMode('replace')} /> Replace all rows
            </label>
          </span>
        </div>
        {problem && (
          <div className="field-error" role="alert" data-testid="table-import-problem">
            {problem}
          </div>
        )}
        {ready && (
          <div className="table-import-preview">
            {mode === 'replace' && table.rows.length > 0 && (
              <p className="insp-note">
                Replaces the {table.rows.length === 1 ? 'row' : `${table.rows.length} rows`} in the table now.
                {removed.length > 0 && ` Removes ${removed.length === 1 ? 'the column' : 'the columns'} ${removed.map((c, i) => `“${columnTitle(c, i)}”`).join(', ')}.`}
              </p>
            )}
            <div className="table-import-scroll" role="region" aria-label="Preview" tabIndex={0}>
              <table>
                <thead>
                  <tr>
                    {ready.result.columns.map((c, i) => (
                      <th key={c.id} scope="col">
                        {columnTitle(c, i)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {added.slice(0, PREVIEW_ROWS).map((r) => (
                    <tr key={r.id}>
                      {ready.result.columns.map((c) => (
                        <td key={c.id}>{cellText(r, c.id)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {count > PREVIEW_ROWS && <p className="insp-note">And {count - PREVIEW_ROWS === 1 ? '1 more row' : `${count - PREVIEW_ROWS} more rows`}.</p>}
          </div>
        )}
      </div>
    </Modal>
  );
}

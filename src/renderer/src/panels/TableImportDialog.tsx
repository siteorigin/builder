import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CircleAlert, FileUp, TableProperties, TriangleAlert } from 'lucide-react';
import type { TableProp, TableValue } from '@shared/types';
import { editTable, tableSeen, TABLE_LIMITS, type CellReader, type TableEdit } from '@engine/table';
import { fail } from '@engine/tree';
import { cellSpans } from '@shared/table-cells';
import { csvFileFormat, PASTE_FORMATS, readPastedRows, type PasteFormat } from '@shared/table-paste';
import { Modal } from '../components/ui';
import { api } from '../store';
import { cellText, columnAlignment, columnTitle, importButtonLabel, importProblem, namesColumns, rowsByName } from '@shared/table-editor';
import './TableImportDialog.css';

/** Rows shown before the rest are counted. */
const PREVIEW_ROWS = 5;

/** What the empty paste box shows: the kind of text it takes (cells copied from a sheet, a tab between them). */
const EXAMPLE = 'Paste here, for example:\nPlan\tPrice\nStarter\t$19\nStudio\t$49';

/** A column's values in the preview, sitting where the site puts them. */
const alignClass = (align: string) => (align === 'start' ? undefined : `is-${align}`);

/** The engine's reading of a cell, as far as it can be checked here: its words, within what a cell holds. */
export const previewCell: CellReader = (raw, what) => {
  const spans = cellSpans(raw);
  if (spans.reduce((n, s) => n + s.text.length, 0) > TABLE_LIMITS.cell)
    fail(`${what}: text is longer than ${TABLE_LIMITS.cell} characters.`);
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
  const preview = useRef<HTMLDivElement>(null);
  // The preview is a tab stop only while it has more to scroll to.
  const [previewScrolls, setPreviewScrolls] = useState(false);
  // Whether a value in the preview is cut at its two lines, and whether the author asked to see each one whole.
  const [clamped, setClamped] = useState(false);
  const [whole, setWhole] = useState(false);

  // One row past the most a table holds (and its header) is enough to tell there are too many.
  const read = useMemo(() => {
    if (!text.trim()) return null;
    const max = TABLE_LIMITS.rows + 2;
    const auto = readPastedRows(text, format ?? undefined, max);
    // Text read as one column, going into a table of several, may be a single row (or rows of uneven lengths) split by
    // commas or semicolons. Read it that way when every row then has just this table's columns, or its first row names
    // them. Failing that, when some lines split and others don't, read them split all the same, so a short row is
    // short and a long one too long rather than all of them one long cell, and say it was a guess (`guessed`): one
    // column stays a choice under Read as.
    if (format || auto.format !== 'lines' || table.columns.length < 2) return auto;
    const splits = (['comma', 'semicolon'] as const).map((f) => readPastedRows(text, f, max)).filter((split) => split.ok);
    const several = (split: (typeof splits)[number]) => split.rows.filter((r) => r.length > 1).length;
    const sure =
      splits.find((split) => split.rows.every((r) => r.length === table.columns.length)) ??
      splits.find((split) => namesColumns(split.rows[0], table)) ??
      splits.find((split) => several(split) === split.rows.length);
    if (sure) return sure;
    const some = splits.filter((split) => several(split) > 0).sort((a, b) => several(b) - several(a))[0];
    return some ? { ...some, guessed: true } : auto;
  }, [text, format, table]);
  const first = read?.ok ? read.rows[0] : undefined;
  // A Markdown table's first row is its header, and so is one that names this table's columns.
  const headers = headersChoice ?? (!!first && (read!.format === 'markdown' || namesColumns(first, table)));
  const body = read?.ok ? read.rows.slice(headers ? 1 : 0) : [];
  // Added under a header naming the columns in another order: each value goes to the column its header names.
  const byName = headers && first && mode === 'append' ? rowsByName(first, body, table) : null;
  const mapped = byName && 'rows' in byName ? byName : null;
  const overNames = byName && 'row' in byName ? byName : null;
  // A pasted row's line in the text, counting the header, blank lines and a Markdown table's line under its header.
  const lineOf = (row: number) => (read?.ok ? read.lines[row - 1 + (headers ? 1 : 0)] : undefined) ?? row + (headers ? 1 : 0);
  const guessed = !!read && 'guessed' in read && read.guessed;

  const plan = useMemo((): { edit: TableEdit; result: TableValue } | { problem: string; row?: number } | null => {
    if (!read) return null;
    if (!read.ok) return { problem: read.message };
    if (!body.length) return { problem: headers ? 'There are no rows under the header.' : 'There are no rows here.' };
    if (body.length > TABLE_LIMITS.rows) return { problem: `That is more than ${TABLE_LIMITS.rows} rows, the most a table holds.` };
    // A header with a gap names no column for the cells under it.
    const gap = headers && first ? first.findIndex((n) => !n.trim()) : -1;
    if (gap >= 0)
      return {
        problem: `Cell ${gap + 1} of the first row has no name. Give it the name of a column, or turn off “First row is column names” if that row holds values.`
      };
    if (overNames && first) {
      // Columns the first row leaves out could take them, if there are enough of them; otherwise only new ones could.
      const fix =
        overNames.cells <= table.columns.length
          ? 'name the columns they go under in the first row'
          : 'add their columns to the table and name them in the first row';
      return {
        problem: `Line ${lineOf(overNames.row)} has ${overNames.cells} cells, but the first row names ${first.length === 1 ? '1 column' : `${first.length} columns`}. Remove the extra cells, or ${fix}.`,
        row: overNames.row
      };
    }
    const edit: TableEdit = {
      action: 'importRows',
      mode,
      rows: mapped?.rows ?? body,
      ...(headers ? { headers: mapped?.headers ?? first } : {}),
      seen: tableSeen(table, mode)
    };
    try {
      return { edit, result: editTable(table, edit, schema.label, previewCell).value };
    } catch (e) {
      const message = (e as Error).message;
      const row = / → imported row (\d+)/.exec(message);
      return { problem: importProblem(message, schema.label, lineOf, headers ? mode : 'none'), row: row ? Number(row[1]) : undefined };
    }
  }, [read, headers, mode, table, schema.label]); // eslint-disable-line react-hooks/exhaustive-deps

  const ready = plan && 'edit' in plan ? plan : null;
  const count = ready ? body.length : 0;
  const added = ready ? ready.result.rows.slice(-count) : [];
  const removed = ready && mode === 'replace' ? table.columns.filter((c) => !ready.result.columns.some((x) => x.id === c.id)) : [];
  const created = ready ? ready.result.columns.filter((c) => !table.columns.some((x) => x.id === c.id)) : [];
  // Replacing takes away what is in the table now: rows, or columns the new rows don't name.
  const destroys = mode === 'replace' && (table.rows.length > 0 || removed.length > 0);
  const readRows = mapped?.rows ?? body;
  // A preview that can't be built shows the cells under the first row's own names, as they were pasted.
  const ownNames = headers && !mapped && first;
  // Columns nothing goes into: those a header naming only some of them leaves out, or past every row's last cell.
  const widest = Math.max(0, ...readRows.map((r) => r.length));
  const left =
    mapped && first
      ? table.columns.filter((c) => !first.some((n) => n.trim().toLowerCase() === String(c.label).trim().toLowerCase()))
      : ready
        ? ready.result.columns.slice(Math.max(1, widest))
        : [];
  // A row shorter than the rest leaves its last columns empty, which may mean its values have moved left.
  const shortAt = ready && !mapped && widest > 1 ? readRows.findIndex((r) => r.length < widest) : -1;
  // Replacing under names keeps the columns it names, in the first row's order.
  const keptOrder =
    ready && mode === 'replace' ? ready.result.columns.filter((c) => table.columns.some((x) => x.id === c.id)).map((c) => c.id) : [];
  const reordered =
    keptOrder.join() !==
    table.columns
      .filter((c) => keptOrder.includes(c.id))
      .map((c) => c.id)
      .join();

  // Rows that can't go in as they are: what was read, around the row at fault and with it marked, so the fix is plain
  // to see.
  const failing = plan && 'problem' in plan && read?.ok && readRows.length > 0 ? plan : null;
  const faulty = failing?.row ?? 0;
  const faultCols = failing
    ? ownNames
      ? ownNames.map((n, i) => n.trim() || `Column ${i + 1}`)
      : table.columns.map((c, i) => columnTitle(c, i))
    : [];
  const faultWidth = failing ? Math.max(faultCols.length, widest) : 0;
  const faultStart = faulty ? Math.max(0, Math.min(faulty - 3, readRows.length - PREVIEW_ROWS)) : 0;
  const known = (name: string) => table.columns.find((c) => String(c.label).trim().toLowerCase() === name.trim().toLowerCase());
  const faultColumn = (i: number) => (ownNames ? known(ownNames[i] ?? '') : table.columns[i]);
  const faultAlign = (i: number) => {
    const c = faultColumn(i);
    return c ? alignClass(columnAlignment(c)) : undefined;
  };
  // Adding under names, a name the table lacks has no column to go to, like a cell past the last one.
  const strange = (i: number) => !!ownNames && mode === 'append' && !faultColumn(i);

  const choose = async () => {
    setFileProblem('');
    const file = await api.dialogs
      .chooseTableFile()
      .catch((e: unknown) => ({ ok: false as const, message: e instanceof Error ? e.message : String(e) }));
    if (!file.ok) return void setFileProblem(file.message ?? '');
    setText(file.text);
    // A file's name says what parts its cells; a .csv may be parted by semicolons, which the text itself shows.
    setFormat(/\.tsv$/i.test(file.name) ? 'tab' : /\.csv$/i.test(file.name) ? csvFileFormat(file.text) : null);
    setHeaders(null);
    setFailed(false);
    setWhole(false);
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
  const said = (n: number, one: string) => (n === 1 ? `the ${one}` : `the ${n} ${one}s`);
  const named = (list: typeof created, all: typeof created) => {
    const words = list.map((c) => `“${columnTitle(c, all.indexOf(c))}”`);
    return words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}` : words.join('');
  };
  // What else the import does, said plainly beside its outcome: the columns it brings, how the first row was read.
  const also = [
    created.length > 0 && `Adds ${created.length === 1 ? 'the column' : 'the columns'} ${named(created, ready?.result.columns ?? [])}.`,
    headers &&
      (mapped
        ? 'The first row names the columns, so it isn’t added; each value goes under the column it names.'
        : 'The first row names the columns, so it isn’t added.'),
    reordered && 'Puts the columns in the first row’s order.',
    left.length > 0 &&
      `${named(left, mapped ? table.columns : (ready?.result.columns ?? []))} ${left.length === 1 ? 'is' : 'are'} left empty.`,
    shortAt >= 0 &&
      ready &&
      `Line ${lineOf(shortAt + 1)} has ${readRows[shortAt].length === 1 ? '1 cell' : `${readRows[shortAt].length} cells`} where others have ${widest}, so ${named(ready.result.columns.slice(readRows[shortAt].length, widest), ready.result.columns)} ${widest - readRows[shortAt].length === 1 ? 'is' : 'are'} left empty in it: check its values sit in the right columns.`
  ].filter(Boolean);
  const outcome = !ready
    ? ''
    : mode === 'replace'
      ? table.rows.length
        ? ''
        : `Puts ${count === 1 ? 'this row' : `these ${count} rows`} in the table.`
      : table.rows.length
        ? `Adds ${count === 1 ? 'this row' : `these ${count} rows`} after the ${table.rows.length === 1 ? 'row' : `${table.rows.length} rows`} in the table.`
        : `Adds ${count === 1 ? 'this row' : `these ${count} rows`} to the table.`;
  // Measured after every change of what the preview shows, and as its size changes.
  const measure = () => {
    const el = preview.current;
    setPreviewScrolls(!!el && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1));
    setClamped(!!el && [...el.querySelectorAll('td > span')].some((s) => s.scrollHeight > s.clientHeight + 1));
  };
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    const el = preview.current;
    if (!el) return;
    const seen = new ResizeObserver(() => measure());
    seen.observe(el);
    if (el.firstElementChild) seen.observe(el.firstElementChild);
    return () => seen.disconnect();
  }, [!!ready, !!failing]); // eslint-disable-line react-hooks/exhaustive-deps
  // Values cut short in the preview can be read whole there, rather than back in the pasted text.
  const wholeToggle = (clamped || whole) && (
    <button className="btn btn-sm btn-ghost table-import-whole" aria-pressed={whole} onClick={() => setWhole((w) => !w)}>
      Show whole values
    </button>
  );
  const sep = read?.format === 'semicolon' ? 'semicolon' : 'comma';

  return (
    <Modal
      title={`Import rows into ${schema.label}`}
      icon={<TableProperties />}
      onClose={onClose}
      busy={busy}
      wide
      dismissOnBackdrop={!text.trim()}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          {/* Kept focusable while there is nothing to import, so the reason it gives can be read from it. */}
          <button
            className={`btn ${destroys ? 'btn-danger-fill' : 'btn-primary'}`}
            data-testid="table-import-confirm"
            disabled={busy}
            aria-disabled={!ready || undefined}
            aria-describedby={
              problem
                ? `${uid}-problem`
                : !ready
                  ? `${uid}-source`
                  : [destroys && `${uid}-replaces`, (outcome || also.length > 0) && `${uid}-outcome`].filter(Boolean).join(' ') || undefined
            }
            onClick={() => void run()}
          >
            {importButtonLabel(count, mode === 'replace')}
          </button>
        </>
      }
    >
      <div className="table-import">
        <div className="table-import-source">
          <label htmlFor={`${uid}-text`} id={`${uid}-source`}>
            Paste cells from a spreadsheet, CSV text or a Markdown table
          </label>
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
          placeholder={EXAMPLE}
          value={text}
          disabled={busy}
          aria-invalid={(!!plan && 'problem' in plan) || undefined}
          aria-describedby={problem ? `${uid}-problem` : undefined}
          onPaste={(e) => {
            // Pasting over the whole text starts again: how it is read is worked out afresh.
            const t = e.currentTarget;
            if (t.value.trim() && t.selectionStart === 0 && t.selectionEnd === t.value.length) (setFormat(null), setHeaders(null));
          }}
          onChange={(e) => {
            setText(e.target.value);
            setFailed(false);
            setWhole(false);
            setFileProblem('');
            // Nothing left of what the choices were made about.
            if (!e.target.value.trim()) (setFormat(null), setHeaders(null));
          }}
        />
        <div className="table-import-options">
          <label>
            Read as
            <select
              className="select sm"
              data-testid="table-import-format"
              value={format ?? ''}
              disabled={busy}
              onChange={(e) => (setFormat((e.target.value || null) as PasteFormat | null), setFailed(false))}
            >
              <option value="">
                {read && !format ? `Automatic: ${PASTE_FORMATS.find((f) => f.value === read.format)!.label}` : 'Automatic'}
              </option>
              {PASTE_FORMATS.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          <label className="table-import-check">
            <input
              type="checkbox"
              data-testid="table-import-headers"
              checked={headers}
              disabled={busy}
              onChange={(e) => (setHeaders(e.target.checked), setFailed(false))}
            />{' '}
            First row is column names
          </label>
          <span className="table-import-mode" role="radiogroup" aria-label="Where the rows go">
            <label>
              <input
                type="radio"
                name={`${uid}-mode`}
                checked={mode === 'append'}
                disabled={busy}
                onChange={() => (setMode('append'), setFailed(false))}
              />{' '}
              Add after the existing rows
            </label>
            <label>
              <input
                type="radio"
                name={`${uid}-mode`}
                data-testid="table-import-replace"
                checked={mode === 'replace'}
                disabled={busy}
                onChange={() => (setMode('replace'), setFailed(false))}
              />{' '}
              Replace all rows
            </label>
          </span>
        </div>
        {guessed && (
          <p className="insp-note table-import-guess">
            Read as {sep}-separated, though some lines have no {sep}. If each line is one value, choose “One column, a row per line” under
            Read as.
          </p>
        )}
        {problem && (
          <div className="field-error" role="alert" id={`${uid}-problem`} data-testid="table-import-problem">
            {problem}
          </div>
        )}
        {failing && (
          <div className={`table-import-preview${whole ? ' is-whole' : ''}`}>
            <div className="table-import-preview-head">
              <span>Preview</span>
              <span className="table-import-head-end">
                {wholeToggle}
                {readRows.length > PREVIEW_ROWS && (
                  <span className="table-import-shown">
                    Lines {lineOf(faultStart + 1)}–{lineOf(Math.min(faultStart + PREVIEW_ROWS, readRows.length))}
                  </span>
                )}
              </span>
            </div>
            <div
              ref={preview}
              className="table-import-scroll"
              role={previewScrolls ? 'region' : undefined}
              aria-label={previewScrolls ? 'Preview' : undefined}
              tabIndex={previewScrolls ? 0 : undefined}
            >
              <table>
                <thead>
                  <tr>
                    <th scope="col" className="table-import-line">
                      Line
                    </th>
                    {Array.from({ length: faultWidth }, (_, i) =>
                      i < faultCols.length ? (
                        <th key={i} scope="col" className={strange(i) ? 'is-extra' : faultAlign(i)}>
                          {faultCols[i]}
                        </th>
                      ) : (
                        <th key={i} scope="col" className="is-extra">
                          No column
                        </th>
                      )
                    )}
                  </tr>
                </thead>
                <tbody>
                  {readRows.slice(faultStart, faultStart + PREVIEW_ROWS).map((r, k) => {
                    const n = faultStart + k + 1;
                    return (
                      <tr key={n} className={n === faulty ? 'is-problem' : undefined}>
                        <th scope="row" className="table-import-line">
                          {n === faulty && <CircleAlert aria-hidden="true" />}
                          {lineOf(n)}
                        </th>
                        {Array.from({ length: faultWidth }, (_, i) => (
                          <td key={i} className={i >= faultCols.length || strange(i) ? (r[i] ? 'is-extra' : undefined) : faultAlign(i)}>
                            <span>{r[i] ?? ''}</span>
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {ready && (
          <div className={`table-import-preview${whole ? ' is-whole' : ''}`}>
            <div className="table-import-preview-head">
              <span>Preview</span>
              <span className="table-import-head-end">
                {wholeToggle}
                {count > PREVIEW_ROWS && (
                  <span className="table-import-shown">
                    First {PREVIEW_ROWS} of {count} rows
                  </span>
                )}
              </span>
            </div>
            {/* What the import does to the table, said before it is done: what replacing takes away in danger ink. */}
            {destroys && (
              <p className="table-import-replaces" id={`${uid}-replaces`}>
                <TriangleAlert aria-hidden="true" />
                <span>
                  {[
                    table.rows.length > 0 &&
                      `Replaces ${said(table.rows.length, 'row')} in the table with ${count === 1 ? 'this one' : `these ${count}`}.`,
                    removed.length > 0 && `Removes ${removed.length === 1 ? 'the column' : 'the columns'} ${named(removed, table.columns)}.`
                  ]
                    .filter(Boolean)
                    .join(' ')}
                </span>
              </p>
            )}
            {(outcome || also.length > 0) && (
              <p className="insp-note" id={`${uid}-outcome`}>
                {[outcome, ...also].filter(Boolean).join(' ')}
              </p>
            )}
            <div
              ref={preview}
              className="table-import-scroll"
              role={previewScrolls ? 'region' : undefined}
              aria-label={previewScrolls ? 'Preview' : undefined}
              tabIndex={previewScrolls ? 0 : undefined}
            >
              <table>
                <thead>
                  <tr>
                    {ready.result.columns.map((c, i) => (
                      <th key={c.id} scope="col" className={alignClass(columnAlignment(c))}>
                        {columnTitle(c, i)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {added.slice(0, PREVIEW_ROWS).map((r) => (
                    <tr key={r.id}>
                      {ready.result.columns.map((c) => (
                        <td key={c.id} className={alignClass(columnAlignment(c))}>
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

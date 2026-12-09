import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronRight,
  ChevronsDown,
  ClipboardPaste,
  Copy,
  Plus,
  TextAlignCenter,
  TextAlignEnd,
  TextAlignStart,
  Trash2
} from 'lucide-react';
import type { TableProp } from '@shared/types';
import type { TableEdit } from '@engine/table';
import type { RichPages } from '@shared/richtext';
import { Tooltip, untruncated } from '../components/Tooltip';
import { DraftInput, Field, missingNote, RequiredMark, useFieldHome } from '../components/ui';
import { announcementText } from '../lib/announce';
import './TableEditor.css';
import { TableImportDialog } from './TableImportDialog';
import { TablePasteDialog } from './TablePasteDialog';
import { oneLine } from '../lib/one-line';
import { readPastedBlock } from '@shared/table-paste';
import {
  addColumnNote,
  addRowNote,
  ALIGN_OPTIONS,
  cellSource,
  cellText,
  columnAlignment,
  columnTitle,
  focusAfterRemove,
  groupColumn,
  groupRowNote,
  importedAnnouncement,
  readTable,
  removeColumnNote,
  rowTitle,
  tableCount,
  tableMoveAnnouncement,
  tableMoveFocus,
  type TableMove
} from '@shared/table-editor';

/** A cell's full text for its tooltip, never a page of it. */
const clip = (text: string) => (text.length > 320 ? `${text.slice(0, 319)}…` : text);

/** How long a step may take to land before it is treated as refused or overtaken (as in the list editor). */
const PENDING_MS = 3000;
/** How long focus asked for after a step waits for its control to appear. */
const FOCUS_MS = 1000;

/** A step on its way: what it was, when, and the control that took it (`from`, a focus key). */
type After = { at: number; from: string } & (
  | { kind: 'addedRow'; before: string[]; announce?: string }
  | { kind: 'addedColumn'; before: string[] }
  | { kind: 'removed'; axis: 'row' | 'column'; id: string; order: string[] }
  | { kind: 'moved'; axis: 'row' | 'column'; id: string; direction: TableMove; index: number; start: number; title: string }
);

/** A column's values as the grid shows them, sitting where the site puts them. */
const alignClass = (align: string) => (align === 'start' ? '' : ` is-${align}`);

/** The face of a column's alignment menu: where its values sit, drawn. */
const ALIGN_ICONS = { start: TextAlignStart, center: TextAlignCenter, end: TextAlignEnd } as const;

/**
 * A table property, shown as the table it is: a header over its values, each row a disclosure that opens one field
 * per column in place, and below it the columns, named, aligned, reordered, added and removed. A cell's field edits
 * its text form (**bold**, *italic*, [label](/route/)); the grid shows its words. Every change is one step naming its
 * row and column by ID (`onTable`), so a step taken right after typing in a cell never puts back what the cell held
 * before. For a live session's copy editor (`copyOnly`, #3458) it offers only the cells' words and the columns' names:
 * the rows, columns and their alignment are shown as they are, with nothing to add, import, move or remove them.
 */
export function TableEditor({
  name,
  schema,
  value,
  pages,
  onTable,
  refused,
  openRow,
  copyOnly
}: {
  name: string;
  schema: TableProp;
  value: unknown;
  /** The site's pages, by ID: a cell's link to one is written with its address. */
  pages: RichPages;
  onTable: (edit: TableEdit) => Promise<boolean>;
  /** Why its last edit was refused, said here in place of a toast. */ refused?: string;
  /** A row to open, asked for from outside ("Open in inspector"): each new `seq` opens it once. */
  openRow?: { seq: number; itemId: string };
  /** For a live session's copy editor (#3458): the cells' words and the columns' names, and nothing of the table's shape. */
  copyOnly?: boolean;
}) {
  const table = readTable(value, schema.default);
  const { columns, rows } = table;
  // The table's place (see FieldHome): a cell's or a column name's text not saved yet is kept by it, by row and column,
  // for a crash (lib/draft-copies.ts).
  const home = useFieldHome();
  const [open, setOpen] = useState<string | null>(null);
  const [said, setSaid] = useState({ text: '', count: 0 });
  const after = useRef<After | null>(null);
  const wantFocus = useRef<{ key: string; from: string; until: number; owner?: Element | null } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const recheck = useRef<(() => void) | null>(null);
  // A row opened or closed by hand stays where it was on screen, though the table grows or shrinks around it.
  const anchor = useRef<{ id: string; top: number } | null>(null);
  const [importing, setImporting] = useState(false);
  // Cells pasted into a cell as a block (#4127), waiting on the author to see where they go: where they were pasted,
  // and the field, its selection and the text, for putting them in that one cell instead.
  const [pasting, setPasting] = useState<{
    rowId: string;
    columnId: string;
    block: string[][];
    text: string;
    field: HTMLInputElement | HTMLTextAreaElement;
    /** What the field held, which its selection is a part of. */
    value: string;
    start: number;
    end: number;
  } | null>(null);
  // An accepted import may be shown before or after its answer comes, so the answer asks for another look.
  const [accepted, setAccepted] = useState(0);
  // The table is a tab stop of its own only while it has something to scroll to. While it is wider than the panel,
  // its first column stays put beside the disclosures, and each side that has more to see is shaded.
  const [scrolls, setScrolls] = useState(false);
  const [edges, setEdges] = useState({ wide: false, long: false, left: false, right: false });
  const uid = useId();
  const key = (k: string) => `${uid}${k}`;
  const find = (k: string) => document.getElementById(key(k));
  const focusSoon = (k: string, from: string) => (wantFocus.current = { key: k, from, until: Date.now() + FOCUS_MS });
  const shape = `${columns.map((c) => c.id).join(',')}|${rows.map((r) => r.id).join(',')}`;
  useEffect(() => {
    const a = after.current;
    if (!a) return;
    // A step that has not landed by now was refused or overtaken: it never claims a later change, such as Undo.
    if (Date.now() - a.at > PENDING_MS) return void (after.current = null);
    // Focus follows a step only from where the step left it: the control that took it, or the page body (that
    // control was removed, moved or disabled). Someone typing or working elsewhere keeps their place.
    const active = document.activeElement;
    const steer = !active || active === document.body || active === find(a.from);
    if (a.kind === 'addedRow' || a.kind === 'addedColumn') {
      const list: Array<{ id: string }> = a.kind === 'addedRow' ? rows : columns;
      const added = list.find((x) => !a.before.includes(x.id));
      if (!added) return;
      after.current = null;
      const announce = a.kind === 'addedRow' ? a.announce : undefined;
      if (announce) setSaid((p) => announcementText(announce, p.count) ?? p);
      if (!steer) return;
      if (a.kind === 'addedColumn') return void focusSoon(`colname-${added.id}`, a.from);
      setOpen(added.id);
      // A group heading's one field is its heading's column, wherever that column is.
      const first = (a.kind === 'addedRow' && groupColumn(table, added as (typeof rows)[number])) || columns[0]?.id;
      focusSoon(first ? `cell-${added.id}-${first}` : `rowhead-${added.id}`, a.from);
    } else if (a.kind === 'removed') {
      const list: Array<{ id: string }> = a.axis === 'row' ? rows : columns;
      if (list.some((x) => x.id === a.id)) return;
      after.current = null;
      if (!steer) return;
      const next = focusAfterRemove(a.order, a.id, new Set(list.map((x) => x.id)));
      focusSoon(next ? (a.axis === 'row' ? `rowhead-${next}` : `colname-${next}`) : a.axis === 'row' ? 'addrow' : 'addcol', a.from);
    } else {
      // A move lands with a later revision; until then the entry is still where it was.
      const list: Array<{ id: string }> = a.axis === 'row' ? rows : columns;
      const at = list.findIndex((x) => x.id === a.id);
      if (at !== a.index && at !== a.start) return void (after.current = null);
      if (at !== a.index) return;
      after.current = null;
      const prefix = a.axis === 'row' ? 'row' : 'col';
      const target = tableMoveFocus(a.direction, a.index, list.length);
      if (steer)
        focusSoon(target === 'head' ? (a.axis === 'row' ? `rowhead-${a.id}` : `colname-${a.id}`) : `${prefix}${target}-${a.id}`, a.from);
      setSaid((p) => announcementText(tableMoveAnnouncement(a.axis, a.title, a.index, list.length), p.count) ?? p);
    }
  }, [shape, accepted]); // eslint-disable-line react-hooks/exhaustive-deps
  // After the effect above, so a row asked for from outside wins over one a step just added. A row that has gone
  // since it was asked for leaves the open row as it is.
  useEffect(() => {
    if (openRow && rows.some((r) => r.id === openRow.itemId)) setOpen(openRow.itemId);
  }, [openRow?.seq]); // eslint-disable-line react-hooks/exhaustive-deps
  // Focus asked for above lands as soon as its control is on the page (a new row's first cell, once it opens).
  useEffect(() => {
    const want = wantFocus.current;
    if (!want) return;
    if (Date.now() >= want.until) return void (wantFocus.current = null);
    // Still only from where the step left focus: the author may have moved on before the control appeared.
    const active = document.activeElement;
    if (active && active !== document.body && active !== find(want.from) && active !== want.owner) return void (wantFocus.current = null);
    const el = find(want.key);
    if (!el) return;
    wantFocus.current = null;
    // Already focused after a move, so focusing it again wouldn't bring it back into view where the move took it.
    el.scrollIntoView({ block: 'nearest' });
    el.focus({ preventScroll: true });
    if (want.key.startsWith('colname-') && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) el.select();
  });
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const check = (scrolled?: unknown) => {
      // What is visible of the table, scrollbars aside: an open row's fields are this wide however far it scrolls.
      el.style.setProperty('--table-view', `${el.clientWidth}px`);
      // The sticky header's real height (a long column name wraps), so a focused control never scrolls under it.
      // On the frame, whose background carries the header's band on behind a vertical scrollbar.
      el.parentElement?.style.setProperty('--table-head', `${el.querySelector('thead')?.getBoundingClientRect().height ?? 28}px`);
      // The sideways scrollbar's height, so the shade for more columns stops above it.
      el.parentElement?.style.setProperty('--table-bar', `${el.offsetHeight - el.clientHeight}px`);
      // And the upright one's width, so that shade stops beside it.
      el.parentElement?.style.setProperty('--table-side', `${el.offsetWidth - el.clientWidth}px`);
      // Where the first column ends, from the table's start, for the shade over what scrolls under it: the table's
      // start is its right as the editor reads right to left (#4564).
      const name = el.querySelector('thead th:nth-child(2)')?.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      const rtl = el.matches(':dir(rtl)');
      el.parentElement?.style.setProperty('--table-first', `${name ? (rtl ? box.right - name.left : name.right - box.left) : 24}px`);
      // Measured without the room a wide table's sticky column takes, which would otherwise keep a table that fits
      // wide. A scroll changes no widths, so it measures as it stands.
      const frame = el.parentElement;
      const was = scrolled !== true && !!frame?.classList.contains('is-wide');
      if (was) frame?.classList.remove('is-wide');
      const wide = el.scrollWidth > el.clientWidth + 1;
      if (was) frame?.classList.add('is-wide');
      setScrolls(wide || el.scrollHeight > el.clientHeight + 1);
      // Longer than the frame holds with every row closed: its columns are far below, whether or not a row is open
      // (the open row's fields don't count, so opening one in a short table doesn't bring the way to them).
      const fields = el.querySelector('.table-grid-body:not([hidden])')?.getBoundingClientRect().height ?? 0;
      const long = el.scrollHeight - fields > Math.min(520, window.innerHeight * 0.6) + 1;
      // How far it is scrolled from its start: right to left, scrollLeft runs from 0 down (#4564). `left` and `right` are
      // more columns before its start and past its end.
      const along = Math.abs(el.scrollLeft);
      const next = { wide, long, left: wide && along > 1, right: wide && along + el.clientWidth < el.scrollWidth - 1 };
      setEdges((p) => (p.wide === next.wide && p.long === next.long && p.left === next.left && p.right === next.right ? p : next));
    };
    check();
    recheck.current = check;
    const seen = new ResizeObserver(check);
    seen.observe(el);
    if (el.firstElementChild) seen.observe(el.firstElementChild);
    const scrolled = () => check(true);
    el.addEventListener('scroll', scrolled, { passive: true });
    return () => {
      seen.disconnect();
      el.removeEventListener('scroll', scrolled);
    };
  }, []);
  // The row just opened or closed keeps its place on screen: first by scrolling the table (a long one scrolls in its
  // own frame while every row is closed), then the Inspector around it.
  useLayoutEffect(() => {
    const a = anchor.current;
    anchor.current = null;
    const row = a && find(`rowhead-${a.id}`)?.closest('tr');
    if (!a || !row) return;
    const el = scroller.current;
    if (el && el.scrollHeight > el.clientHeight + 1) {
      el.scrollTop += row.getBoundingClientRect().top - a.top;
      // The frame may now end above where the row was (a row closed far down a long table): the row stays inside it.
      const box = el.getBoundingClientRect();
      const at = row.getBoundingClientRect();
      const head = el.querySelector('thead')?.getBoundingClientRect().height ?? 0;
      if (at.bottom > box.bottom) el.scrollTop += at.bottom - box.bottom;
      else if (at.top < box.top + head) el.scrollTop -= box.top + head - at.top;
    }
    let shift = row.getBoundingClientRect().top - a.top;
    for (let box: HTMLElement | null = el?.parentElement ?? null; box && Math.abs(shift) > 1; box = box.parentElement) {
      if (box.scrollHeight <= box.clientHeight + 1 || !/auto|scroll/.test(getComputedStyle(box).overflowY)) continue;
      const before = box.scrollTop;
      box.scrollTop += shift;
      shift -= box.scrollTop - before;
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Open (or close) a row by hand, keeping it where it is on screen. */
  const toggle = (id: string | null, at: string) => {
    const row = find(`rowhead-${at}`)?.closest('tr');
    anchor.current = row ? { id: at, top: row.getBoundingClientRect().top } : null;
    setOpen(id);
  };
  // A renamed column can change the first column's width, or the header's height, without the table changing size.
  const names = columns.map((c, i) => columnTitle(c, i)).join('\n');
  useLayoutEffect(() => recheck.current?.(), [names]);
  /** Send a step, remembering it until it lands; a step the project refuses is forgotten at once. */
  const step = (pending: After, edit: TableEdit) => {
    after.current = pending;
    void onTable(edit).then((ok) => {
      if (!ok && after.current === pending) after.current = null;
    });
  };

  /** Import rows as one step. Once accepted the dialog closes, and focus goes on to the first row it added. */
  const importRows = async (edit: TableEdit, count: number) => {
    const before = rows.map((r) => r.id);
    if (!(await onTable(edit))) return false;
    after.current = {
      kind: 'addedRow',
      before,
      announce: importedAnnouncement(count, edit.mode === 'replace'),
      at: Date.now(),
      from: 'import'
    };
    setImporting(false);
    setAccepted((n) => n + 1);
    return true;
  };

  /** Paste a block of cells as one step. Once accepted the dialog closes and focus goes back to the cell. */
  const pasteCells = async (edit: TableEdit) => {
    if (!(await onTable(edit))) return false;
    const count = (edit.rows ?? []).reduce((n, r) => n + r.length, 0);
    setPasting(null);
    setSaid((p) => announcementText(`Pasted ${count} cells`, p.count) ?? p);
    return true;
  };
  /** The pasted text in the one cell it was pasted into, on one line, as a paste there always went. */
  const pasteInCell = () => {
    const p = pasting;
    setPasting(null);
    if (!p) return;
    // After the dialog has handed focus back.
    setTimeout(() => {
      if (!p.field.isConnected) return;
      p.field.focus();
      // Saved since in another form (its spaces tidied, or someone else's change): the words go at its end.
      if (p.field.value === p.value) p.field.setSelectionRange(p.start, p.end);
      else p.field.setSelectionRange(p.field.value.length, p.field.value.length);
      document.execCommand('insertText', false, oneLine(p.text));
    }, 0);
  };

  const addRowBlocked = addRowNote(rows.length);
  const addColumnBlocked = addColumnNote(columns.length);
  const removeColumnBlocked = removeColumnNote(columns.length);
  const move = (axis: 'row' | 'column', id: string, start: number, direction: TableMove, title: string) => {
    const index = direction === 'up' || direction === 'left' ? start - 1 : start + 1;
    const from = `${axis === 'row' ? 'row' : 'col'}${direction}-${id}`;
    step(
      { kind: 'moved', axis, id, direction, index, start, title, at: Date.now(), from },
      axis === 'row' ? { action: 'moveRow', rowId: id, index } : { action: 'moveColumn', columnId: id, index }
    );
  };
  /** A click on a value opens its row with that value's field ready to type in. */
  const editCell = (rowId: string, columnId: string) => {
    if (open === rowId) return void find(`cell-${rowId}-${columnId}`)?.focus();
    // The press may have focused the scrolling frame: that is where the step left focus, so it may move on from there.
    wantFocus.current = {
      key: `cell-${rowId}-${columnId}`,
      from: `rowhead-${rowId}`,
      until: Date.now() + FOCUS_MS,
      owner: document.activeElement
    };
    toggle(rowId, rowId);
  };
  /** A click on a column's name in the header goes to its name in Columns, to rename, align or move it. */
  const editColumn = (columnId: string) => {
    const el = find(`colname-${columnId}`);
    el?.scrollIntoView({ block: 'nearest' });
    el?.focus({ preventScroll: true });
  };
  const hasOpen = rows.some((r) => r.id === open);
  const frame = `table-grid-frame${edges.wide ? ' is-wide' : ''}${edges.long ? ' is-long' : ''}${edges.left ? ' more-left' : ''}${edges.right ? ' more-right' : ''}${hasOpen ? ' has-open' : ''}`;
  return (
    <div
      className="field table-editor"
      role="group"
      aria-labelledby={`${key('label')} ${key('count')}`}
      aria-describedby={(refused ?? missingNote(schema, table)) ? key('error') : undefined}
      data-table={name}
    >
      <div className="field-label">
        <span className="grow" id={key('label')}>
          {schema.label}
          {schema.required && <RequiredMark />}
        </span>
        {/* A long table puts its columns far below: a way straight to them, past every row, landing on the first of
            their controls. On the title line, which has room for its words at every width. */}
        {edges.long && (
          <button
            className="btn btn-sm btn-ghost table-jump"
            aria-label="Go to columns"
            onClick={() => {
              find('columns')?.closest('.table-editor-part')?.scrollIntoView({ block: 'start' });
              // A copy editor has no Add column: its first control there is the first column's name.
              (copyOnly ? (columns[0] ? find(`colname-${columns[0].id}`) : null) : find('addcol'))?.focus({ preventScroll: true });
            }}
          >
            <ChevronsDown aria-hidden="true" /> Columns
          </button>
        )}
        <span className="insp-count" id={key('count')}>
          {tableCount(table)}
        </span>
      </div>
      {(refused ?? missingNote(schema, table)) && (
        <div className="field-error" id={key('error')}>
          {refused ?? missingNote(schema, table)}
        </div>
      )}

      <div className="table-editor-part" role="group" aria-labelledby={key('rows')}>
        <div className="table-editor-heading">
          <span id={key('rows')}>Rows</span>
          {/* The heading's actions keep their places, so Add row is always at the end of this line. */}
          {!copyOnly && (
            <span className="table-editor-actions">
              {/* Open at the row limit too: replacing the rows needs no room. */}
              <Tooltip state="Paste rows from a spreadsheet, or read them from a file">
                <button
                  className="btn btn-sm btn-ghost table-import-open"
                  id={key('import')}
                  aria-haspopup="dialog"
                  aria-label="Import rows…"
                  onClick={() => setImporting(true)}
                >
                  <ClipboardPaste /> Import…
                </button>
              </Tooltip>
              <button
                className="btn btn-sm insp-add"
                id={key('addrow')}
                aria-disabled={addRowBlocked ? true : undefined}
                aria-describedby={addRowBlocked ? key('addrow-note') : undefined}
                onClick={() => {
                  if (addRowBlocked) return;
                  step({ kind: 'addedRow', before: rows.map((x) => x.id), at: Date.now(), from: 'addrow' }, { action: 'insertRow' });
                }}
              >
                <Plus /> Add row
              </button>
            </span>
          )}
        </div>
        {copyOnly && (
          <p className="insp-note table-editor-note" id={key('copy-note')}>
            Only the host can add, remove, move or align its rows and columns.
          </p>
        )}
        {addRowBlocked && !copyOnly && (
          <p className="insp-note table-editor-note" id={key('addrow-note')}>
            {addRowBlocked}
          </p>
        )}
        <div className={frame}>
          <div
            ref={scroller}
            className="table-grid-scroll"
            role={scrolls ? 'region' : undefined}
            tabIndex={scrolls ? 0 : undefined}
            aria-labelledby={scrolls ? key('rows') : undefined}
          >
            {/* Six or more columns never fit the panel, so each keeps room for a short name or value on one line. */}
            <table className={`table-grid${columns.length === 1 ? ' is-single' : ''}${columns.length >= 6 ? ' is-many' : ''}`}>
              <thead>
                <tr>
                  {/* Kept when there are no rows too, so the columns start where they always do. */}
                  <th scope="col" className="table-grid-toggle">
                    <span className="sr-only">Row</span>
                  </th>
                  {columns.map((c, ci) => (
                    <Tooltip key={c.id} label={clip(columnTitle(c, ci))} skip={untruncated}>
                      {/* A pointer's way to the column's own controls below; the keyboard reaches them in Columns. */}
                      <th scope="col" className={alignClass(columnAlignment(c)).trim() || undefined} onClick={() => editColumn(c.id)}>
                        <span className="table-grid-text">{columnTitle(c, ci)}</span>
                      </th>
                    </Tooltip>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr>
                    <td className="table-grid-span" colSpan={columns.length + 1}>
                      <p className="table-grid-empty">
                        {copyOnly
                          ? 'No rows yet. Only the host can add them.'
                          : 'No rows yet. Add a row, or import them from a spreadsheet.'}
                      </p>
                    </td>
                  </tr>
                )}
                {rows.map((r, i) => {
                  const title = rowTitle(table, r, i);
                  const isOpen = open === r.id;
                  // A group heading shows its words in the first column and has one field, its heading's cell.
                  const group = groupColumn(table, r);
                  const groupBlocked = groupRowNote(table, r);
                  const fields = group ? columns.filter((c) => c.id === group) : columns;
                  const removeRow = () =>
                    step(
                      { kind: 'removed', axis: 'row', id: r.id, order: rows.map((x) => x.id), at: Date.now(), from: `rowdel-${r.id}` },
                      { action: 'removeRow', rowId: r.id }
                    );
                  return (
                    <Fragment key={r.id}>
                      <tr className={`table-grid-row${isOpen ? ' is-open' : ''}${group ? ' is-group' : ''}`}>
                        <th
                          scope="row"
                          className="list-editor-head table-grid-toggle"
                          onClick={(e) => {
                            if (e.target !== e.currentTarget) return;
                            find(`rowhead-${r.id}`)?.focus({ preventScroll: true });
                            toggle(isOpen ? null : r.id, r.id);
                          }}
                        >
                          <Tooltip label={isOpen ? 'Close row' : 'Edit row'}>
                            <button
                              className="title"
                              id={key(`rowhead-${r.id}`)}
                              aria-expanded={isOpen}
                              aria-controls={key(`rowbody-${r.id}`)}
                              onClick={() => toggle(isOpen ? null : r.id, r.id)}
                            >
                              <ChevronRight size={14} aria-hidden="true" />
                              <span className="sr-only">{group ? `Group heading ${title}` : title}</span>
                            </button>
                          </Tooltip>
                        </th>
                        {columns.map((c, ci) => {
                          // A group heading's words sit in the first column, whichever cell holds them.
                          const at = group ? (ci === 0 ? group : null) : c.id;
                          const text = at ? cellText(r, at) : '';
                          // A row with nothing in its first column still has a name there: its position.
                          const unnamed = ci === 0 && !text.trim();
                          return (
                            <Tooltip key={c.id} label={clip(text)} skip={untruncated}>
                              <td
                                className={(group ? '' : alignClass(columnAlignment(c)).trim()) || undefined}
                                data-cell={at ? `${r.id} ${at}` : undefined}
                                data-bold={ci === 0 ? (unnamed ? `Row ${i + 1}` : text) : undefined}
                                onClick={() => editCell(r.id, group ?? c.id)}
                              >
                                <span className={`table-grid-text${unnamed ? ' table-grid-blank' : ''}`}>
                                  {unnamed ? `Row ${i + 1}` : text}
                                </span>
                              </td>
                            </Tooltip>
                          );
                        })}
                      </tr>
                      {/* The controlled region always exists, so aria-controls resolves while the row is closed. */}
                      <tr id={key(`rowbody-${r.id}`)} className="table-grid-body" hidden={!isOpen} data-row={r.id}>
                        <td className="table-grid-span" colSpan={columns.length + 1}>
                          {isOpen && (
                            <div className="list-editor-body table-grid-form">
                              {fields.map((c, ci) => (
                                <div key={c.id} className="table-wrap" data-cell-field={c.id}>
                                  <Field label={group ? 'Group heading' : columnTitle(c, ci)}>
                                    <DraftInput
                                      prose="auto"
                                      recover={home ? `${home.key}|cell:${r.id}:${c.id}` : undefined}
                                      id={key(`cell-${r.id}-${c.id}`)}
                                      wrap
                                      className="textarea table-text"
                                      value={cellSource(r, c.id, pages)}
                                      aria-describedby={ci === 0 ? key(`cellhint-${r.id}`) : undefined}
                                      onCommit={(v) => void onTable({ action: 'setCell', rowId: r.id, columnId: c.id, value: v })}
                                      onPaste={
                                        copyOnly
                                          ? undefined
                                          : (e) => {
                                              // Several cells (tabs, or lines) spread over the table from here, once seen.
                                              const text = e.clipboardData.getData('text/plain');
                                              const block = readPastedBlock(text);
                                              if (!block) return;
                                              e.preventDefault();
                                              const field = e.currentTarget;
                                              setPasting({
                                                rowId: r.id,
                                                columnId: c.id,
                                                block,
                                                text,
                                                field,
                                                value: field.value,
                                                start: field.selectionStart ?? field.value.length,
                                                end: field.selectionEnd ?? field.value.length
                                              });
                                            }
                                      }
                                    />
                                  </Field>
                                </div>
                              ))}
                              <p className="insp-note table-cell-hint" id={key(`cellhint-${r.id}`)}>
                                {copyOnly ? (
                                  <>
                                    Type <code>**bold**</code> or <code>*italic*</code>. A link keeps where it goes: change only the words
                                    in its <code>[brackets]</code>.
                                  </>
                                ) : (
                                  <>
                                    Type <code>**bold**</code>, <code>*italic*</code> or <code>[words](/page/)</code> for a link.
                                  </>
                                )}
                              </p>
                              {!copyOnly && (
                                // A heading names the rows below it on the site, so a screen reader says it with each of them.
                                <label className="table-row-group">
                                  <Tooltip state={groupBlocked ?? 'Head the rows below it, up to the next group heading'}>
                                    <input
                                      type="checkbox"
                                      id={key(`rowgroup-${r.id}`)}
                                      checked={!!group}
                                      aria-disabled={groupBlocked ? true : undefined}
                                      onChange={(e) => {
                                        if (groupBlocked) return;
                                        void onTable({ action: 'setRowKind', rowId: r.id, value: e.target.checked ? 'heading' : 'row' });
                                      }}
                                    />
                                  </Tooltip>
                                  Group heading
                                </label>
                              )}
                              {!copyOnly && (
                                <div className="table-row-tools">
                                  <span className="table-row-move">
                                    <span className="table-move">
                                      <Tooltip label={i === 0 ? 'Already first' : 'Move up'}>
                                        <button
                                          className="icon-btn md"
                                          id={key(`rowup-${r.id}`)}
                                          aria-label={`Move row ${title} up`}
                                          aria-disabled={i === 0 || undefined}
                                          onClick={() => i > 0 && move('row', r.id, i, 'up', title)}
                                        >
                                          <ArrowUp />
                                        </button>
                                      </Tooltip>
                                      <Tooltip label={i === rows.length - 1 ? 'Already last' : 'Move down'}>
                                        <button
                                          className="icon-btn md"
                                          id={key(`rowdown-${r.id}`)}
                                          aria-label={`Move row ${title} down`}
                                          aria-disabled={i === rows.length - 1 || undefined}
                                          onClick={() => i < rows.length - 1 && move('row', r.id, i, 'down', title)}
                                        >
                                          <ArrowDown />
                                        </button>
                                      </Tooltip>
                                    </span>
                                  </span>
                                  <span className="table-row-actions">
                                    <Tooltip state={addRowBlocked ?? 'Add a copy of this row below it'}>
                                      <button
                                        className="btn btn-sm table-duplicate"
                                        id={key(`rowdup-${r.id}`)}
                                        aria-label={`Duplicate row ${title}`}
                                        aria-disabled={addRowBlocked ? true : undefined}
                                        aria-describedby={addRowBlocked ? key('addrow-note') : undefined}
                                        onClick={() => {
                                          if (addRowBlocked) return;
                                          step(
                                            {
                                              kind: 'addedRow',
                                              before: rows.map((x) => x.id),
                                              announce: `Row ${title} duplicated`,
                                              at: Date.now(),
                                              from: `rowdup-${r.id}`
                                            },
                                            { action: 'duplicateRow', rowId: r.id }
                                          );
                                        }}
                                      >
                                        <Copy /> Duplicate
                                      </button>
                                    </Tooltip>
                                    <button
                                      className="btn btn-sm table-remove"
                                      id={key(`rowdel-${r.id}`)}
                                      aria-label={`Remove row ${title}`}
                                      onClick={removeRow}
                                    >
                                      <Trash2 /> Remove
                                    </button>
                                  </span>
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div className="table-editor-part" role="group" aria-labelledby={key('columns')}>
        <div className="table-editor-heading">
          <span id={key('columns')}>Columns</span>
          {!copyOnly && (
            <button
              className="btn btn-sm insp-add"
              id={key('addcol')}
              aria-disabled={addColumnBlocked ? true : undefined}
              aria-describedby={addColumnBlocked ? key('addcol-note') : undefined}
              onClick={() => {
                if (addColumnBlocked) return;
                step({ kind: 'addedColumn', before: columns.map((x) => x.id), at: Date.now(), from: 'addcol' }, { action: 'insertColumn' });
              }}
            >
              <Plus /> Add column
            </button>
          )}
        </div>
        {addColumnBlocked && !copyOnly && (
          <p className="insp-note table-editor-note" id={key('addcol-note')}>
            {addColumnBlocked}
          </p>
        )}
        {/* What each control in a column's row sets, named once over all the rows (each control keeps its own name). */}
        {columns.length > 0 && (
          <div className="table-cols-head" aria-hidden="true">
            <span className="table-cols-name">Name</span>
            {!copyOnly && <span className="table-cols-align">Align</span>}
          </div>
        )}
        {/* Numbered in the order the site shows them, left to right. */}
        <ol className="table-cols">
          {columns.map((c, i) => {
            const title = columnTitle(c, i);
            return (
              <li key={c.id} className="table-col" data-column={c.id}>
                <span className="table-col-num" aria-hidden="true">
                  {i + 1}
                </span>
                <div className="table-wrap">
                  <DraftInput
                    prose
                    recover={home ? `${home.key}|column:${c.id}` : undefined}
                    id={key(`colname-${c.id}`)}
                    wrap
                    className="textarea table-text sm"
                    value={typeof c.label === 'string' ? c.label : ''}
                    placeholder={`Column ${i + 1}`}
                    ariaLabel={`Column ${i + 1} name`}
                    onCommit={(v) => void onTable({ action: 'renameColumn', columnId: c.id, value: v })}
                  />
                </div>
                {!copyOnly && (
                  <Tooltip label="Alignment" state="Where the column’s values sit. End lines up prices, times and other figures.">
                    {/* A menu drawn as the alignment it holds, so the name beside it keeps the row's room; its choices are words. */}
                    <span className="table-col-align">
                      {(() => {
                        const Icon = ALIGN_ICONS[columnAlignment(c)];
                        return <Icon aria-hidden="true" />;
                      })()}
                      <select
                        id={key(`colalign-${c.id}`)}
                        className="select sm"
                        aria-label={`Column ${title} alignment`}
                        value={columnAlignment(c)}
                        onChange={(e) => void onTable({ action: 'alignColumn', columnId: c.id, value: e.target.value })}
                      >
                        {ALIGN_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </span>
                  </Tooltip>
                )}
                {!copyOnly && (
                  <span className="table-move">
                    {/* At either end the move there is off but keeps its Tab stop, as a list's moves do. */}
                    <Tooltip label={i === 0 ? 'Already first' : 'Move left'}>
                      <button
                        className="icon-btn md"
                        id={key(`colleft-${c.id}`)}
                        aria-label={`Move column ${title} left`}
                        aria-disabled={i === 0 || undefined}
                        onClick={() => i > 0 && move('column', c.id, i, 'left', title)}
                      >
                        <ArrowLeft />
                      </button>
                    </Tooltip>
                    <Tooltip label={i === columns.length - 1 ? 'Already last' : 'Move right'}>
                      <button
                        className="icon-btn md"
                        id={key(`colright-${c.id}`)}
                        aria-label={`Move column ${title} right`}
                        aria-disabled={i === columns.length - 1 || undefined}
                        onClick={() => i < columns.length - 1 && move('column', c.id, i, 'right', title)}
                      >
                        <ArrowRight />
                      </button>
                    </Tooltip>
                  </span>
                )}
                {!copyOnly && (
                  <Tooltip label="Remove column" state={removeColumnBlocked ?? 'Its cells go with it'}>
                    <button
                      className="icon-btn md table-remove"
                      id={key(`coldel-${c.id}`)}
                      aria-label={`Remove column ${title}`}
                      aria-disabled={removeColumnBlocked ? true : undefined}
                      aria-describedby={removeColumnBlocked ? key('removecol-note') : undefined}
                      onClick={() => {
                        if (removeColumnBlocked) return;
                        step(
                          {
                            kind: 'removed',
                            axis: 'column',
                            id: c.id,
                            order: columns.map((x) => x.id),
                            at: Date.now(),
                            from: `coldel-${c.id}`
                          },
                          { action: 'removeColumn', columnId: c.id }
                        );
                      }}
                    >
                      <Trash2 />
                    </button>
                  </Tooltip>
                )}
              </li>
            );
          })}
        </ol>
        {removeColumnBlocked && !copyOnly && (
          <p className="insp-note table-editor-note" id={key('removecol-note')}>
            {removeColumnBlocked}
          </p>
        )}
      </div>
      {pasting && !copyOnly && (
        <TablePasteDialog
          schema={schema}
          table={table}
          rowId={pasting.rowId}
          columnId={pasting.columnId}
          block={pasting.block}
          refused={refused}
          onPaste={pasteCells}
          onOneCell={pasteInCell}
          onClose={() => setPasting(null)}
        />
      )}
      {importing && !copyOnly && (
        <TableImportDialog schema={schema} table={table} refused={refused} onImport={importRows} onClose={() => setImporting(false)} />
      )}
      <span className="sr-only" role="status">
        {said.text}
      </span>
    </div>
  );
}

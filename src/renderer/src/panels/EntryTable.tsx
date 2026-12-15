import {
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type Ref,
  type RefObject
} from 'react';
import { ArrowDown, ArrowUp, ChevronRight, Pencil } from 'lucide-react';
import type { Collection, ProjectState } from '@shared/types';
import { instantMs, todayDate } from '@shared/dates';
import { commitOps, confirmDialog, copyTextAction, dismissToast, getState, markDraft, toast, toastWithId } from '../store';
import { WindowedRows, type RowBlock, type WindowedRowsApi } from '../components/WindowedRows';
import { Marked } from '../components/ListText';
import { isImeComposing } from '../lib/ime';
import { formatScheduledTime, publishReview, type PostRow } from '../lib/posts';
import { MISSING_PICTURE } from '@shared/sources';
import { boundSite } from '../lib/publish-changes';
import { isSettling, registerFlush, registerUnsent, reportRefused, retainRefused, trackApply } from '../lib/pending';
import {
  cellEditable,
  cellPlan,
  cellStored,
  cellText,
  cellValue,
  entryColumns,
  nextSort,
  releaseAhead,
  statusChoices,
  type CellEditor,
  type EntryColumn,
  type EntrySort,
  type TableAccess
} from '../lib/entry-table';
import { useTickAt } from '../lib/schedule-tick';

/** What the list asks of the table: the cell keyboard focus goes to for an entry's row, put in the page first. */
export interface EntryTableApi {
  cell(entryId: string): HTMLElement | null;
  /** An entry's row, put in the page first, for where the table is scrolled to; focus stays where it is. */
  row(entryId: string): HTMLElement | null;
  /** Bring the cell keyboard focus last sat on in an entry's row into view, clear of the pinned columns, when it is not. */
  show(entryId: string): void;
}

/** What a save that did not go through says beside its cell, its value kept there to try again. */
const NOT_SAVED = 'It wasn’t saved. Press Enter to try again, or Escape to put it back.';
const KIND_CHANGED = 'Its field became another kind meanwhile.';
/** An open cell holds something unsaved: a change, a refusal, or a value the author has been told changed meanwhile. */
const unsaved = (ed: { value: string; initial: string; error?: string; conflicted?: boolean }) =>
  ed.value !== ed.initial || !!ed.error || !!ed.conflicted;
/**
 * What a cell's value is written as: its editor, and for the date column which date it is (a collection made articles
 * turns Updated into Published under the same column).
 */
const writtenAs = (c: Pick<EntryColumn, 'kind' | 'editor' | 'label'>) => (c.kind === 'date' ? `${c.editor}:${c.label}` : `${c.editor}`);

/**
 * The cells with a save on its way, by collection, entry and column, across every table drawn meanwhile (the view
 * switched away and back): not opened again on what they held before it, until it ends.
 */
const SAVING = new Set<string>();
const savingKey = (collectionId: string, entryId: string, column: string) => `${collectionId}\n${entryId}\n${column}`;
/**
 * The "wasn't saved" notice standing for each cell (by `savingKey`), kept beyond the table so one left behind by a view
 * switch is still retired when the cell is later saved: a notice about a cell that now holds the author's value is stale.
 */
const LOST_NOTICES = new Map<string, number[]>();
const retireLost = (key: string) => {
  const ids = LOST_NOTICES.get(key);
  if (!ids) return;
  LOST_NOTICES.delete(key);
  for (const id of ids) dismissToast(id);
};

/** The header row's key among the grid's rows. */
const HEAD = '';
/** The first column: each row's way into its entry. */
const OPEN = 0;
/** The title's column, after the way in: the two stay in view as the table scrolls across (#5723). */
const TITLE = 1;
/** The way in's and the title's widths, pinned together; and the least room beside them for the title to be pinned. */
const PINNED = 44 + 260;
const ROOM = 100;

/** An entry's row as the windowed table lays it out. */
interface RowShape {
  key: string;
  kind: string;
  r: PostRow;
  i: number;
}

/** A cell being changed: what its editor holds, and why the last try was refused, said beside it. */
interface Editing {
  entryId: string;
  column: string;
  value: string;
  /** What the editor opened with: left as it was, nothing is saved. */
  initial: string;
  /** What the cell held as stored when its editing began (cellStored): changed meanwhile, the save is refused. */
  from: unknown;
  /** Refused as changed meanwhile: only saving again on purpose (Enter, Tab) replaces it, never a blur. */
  conflicted?: boolean;
  error?: string;
  busy?: boolean;
  /** Each edit's own, so an answer to an earlier one never closes a later. */
  token: number;
  /** The column's name, editor and the entry's title as editing began: said and offered to copy by them should the
   *  column or the entry go meanwhile. */
  label: string;
  editor: CellEditor | null;
  title: string;
}

/** How wide each kind of column starts, in pixels: a fixed layout, so drawing rows as they scroll in never moves it. */
function widthOf(c: EntryColumn, scheduling: boolean): number {
  if (c.kind === 'title') return 260;
  // With a time beside its Scheduled badge (#6009), the status takes the room for both, and for the choice that says
  // the time while it is changed (#6105).
  if (c.kind === 'status') return scheduling ? 330 : 120;
  if (c.kind === 'date') return 150;
  switch (c.editor) {
    case 'number':
      return 110;
    case 'boolean':
      return 96;
    case 'date':
      return 150;
    case 'datetime':
      return 190;
    case 'select':
      return 160;
    case 'multiline':
      return 260;
    default:
      return 200;
  }
}

/**
 * A collection's entries as a table (#5202), in Content's main area in the list's place: the title, status, date and
 * every field, a row each, under the list's find and status filter. A heading sorts by its column. Arrow keys move
 * between cells (one tab stop, the WAI-ARIA grid), Enter or F2 changes a scalar cell in place (typing starts it too),
 * Enter again saves it and moves down, Escape puts it back; each save is one `entry.update`, so Undo, the project's
 * checks and a live session's grants hold as in the entry's editor. A cell only read here, or Enter on the first column,
 * opens the entry.
 */
export function EntryTable({
  state,
  collection,
  columns,
  rows,
  access,
  sort,
  onSort,
  words,
  scroller,
  opening,
  noun,
  onOpen,
  onFocusRow,
  onUp,
  onEscape,
  initial,
  initialColumn = null,
  api
}: {
  state: ProjectState;
  collection: Collection;
  columns: readonly EntryColumn[];
  /** The rows the find and filter leave, in the sort's order. */
  rows: readonly PostRow[];
  access: TableAccess;
  sort: EntrySort | null;
  onSort: (sort: EntrySort | null) => void;
  words: string[];
  scroller: RefObject<HTMLDivElement | null>;
  opening: string;
  noun: string;
  onOpen: (entryId: string) => void;
  /** A cell of an entry's row took keyboard focus: its row and place, and its column's key (null for the way in). */
  onFocusRow: (entryId: string, i: number, column: string | null) => void;
  /** Up from the headings: back to the find. */
  onUp: () => void;
  /** Escape in a cell (not one being changed): true when it did something (cleared the find). */
  onEscape: () => boolean;
  /** The row to start on (back from its entry): its way in, or the cell of `initialColumn`. */
  initial: string | null;
  /** The column, by key, of the cell to start on in `initial`'s row (back from an entry opened from it, #5723). */
  initialColumn?: string | null;
  api: Ref<EntryTableApi | null>;
}) {
  const collectionId = collection.settings.id;
  const language = state.site.language;
  const rowsApi = useRef<WindowedRowsApi | null>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  /** The cell keyboard focus last sat on: its row (HEAD for the headings) and column (0 the way in). */
  const [active, setActive] = useState<{ row: string; col: number }>(() => ({
    row: initial ?? rows[0]?.id ?? HEAD,
    col: initial && initialColumn ? Math.max(OPEN, columns.findIndex((c) => c.key === initialColumn) + 1) : OPEN
  }));
  const [editing, setEditingState] = useState<Editing | null>(null);
  const editingRef = useRef(editing);
  /**
   * The table's open draft (lib/pending), while a cell holds a value it has not saved: changed from what it opened
   * with, or refused (its reason the draft's note). Saving the project (Cmd+S) and leaving it settle it as they do any
   * field: the blur saves it, and one refused then stays open, said as not saved, Close Project asking first.
   */
  const draftKey = `entry-table:${useId()}`;
  /** Change the cell being edited, marking the draft with it, at once: a settle checks drafts right after a save lands. */
  const setEditing = (next: Editing | null) => {
    editingRef.current = next;
    setEditingState(next);
    const open = !!next && unsaved(next);
    markDraft(draftKey, open, open ? (next.error ?? null) : undefined);
    // A refusal kept after the cell was left (see putAside) holds only while it is still said beside the cell.
    if (!next?.error) retainRefused(draftKey, null);
  };
  const entryOf = (id: string) => (Object.hasOwn(collection.entries, id) ? collection.entries[id] : undefined);
  // An open Status says the release time (#6105) only while it is ahead. The list's own tick follows entries out of
  // drafts, so a draft's time coming is waited for here.
  useTickAt(editing?.column === 'status' ? instantMs(entryOf(editing.entryId)?.publishAt) : undefined);
  /** A cell's text as a live session reads it unsent: one key for the open cell and its save, so it is offered once. */
  const unsentKey = (entryId: string, column: string) => `${draftKey}:${entryId}:${column}`;
  const tokens = useRef(0);
  /** The edits Escape put back: a save of one still trying again stops. */
  const putBack = useRef(new Set<number>());
  const live = useRef(true);
  /** A change the author made that the table let go of unsaved, said with why: nothing typed goes without a word. */
  const lost = (ed: Editing, reason?: string) => {
    const title = entryOf(ed.entryId)?.title ?? ed.title;
    const what = `Your change to ${ed.label} for “${title}” wasn’t saved`;
    const why = reason && reason !== NOT_SAVED ? reason.split(/(?<=\.)\s/)[0] : '';
    const said = why ? `${what}: ${why}` : `${what}.`;
    // Words typed are offered back to copy, as any field's going away offers them (a live session ending keeps them too).
    const typed = ed.editor !== 'select' && ed.editor !== 'status' && ed.editor !== 'boolean' && ed.value.trim();
    const key = savingKey(collectionId, ed.entryId, ed.column);
    LOST_NOTICES.set(key, [
      ...(LOST_NOTICES.get(key) ?? []),
      toastWithId(said, 'error', typed ? copyTextAction(ed.value, `Edit ${ed.label} of ${title}`) : undefined)
    ]);
    // Saving the project or leaving it meanwhile: it hears so, rather than saying all is saved or leaving without asking.
    if (isSettling()) reportRefused(said);
  };
  const inputOf = (ed: Editing) => (grid.find((c) => c?.key === ed.column)?.editor === 'boolean' ? ed.value === 'true' : ed.value);
  // Gone with a change open (another's change left the find no rows, the list closed meanwhile): said, with a copy.
  useEffect(
    () => () => {
      live.current = false;
      markDraft(draftKey, false);
      retainRefused(draftKey, null);
      const ed = editingRef.current;
      if (!ed || ed.busy || !unsaved(ed)) return;
      // The project itself gone (closed, a live session ended): its leaving asked about the cell, or offered its text back.
      if (getState().snapshot?.workspaceKey !== opening) return;
      // Gone without the author leaving the cell (leaving it saves it first): what was typed may be half done, so it is
      // not saved but offered back to copy.
      latest.current.lost(ed, ed.error);
    },
    [draftKey]
  );
  const grid = useMemo(() => [null, ...columns] as const, [columns]);
  /**
   * The rows shown: the find's and filter's, with the row whose cell is being changed kept where it was while they would
   * drop it (another's change, or this one, moved it out of the find), until the edit ends, so nothing typed goes unseen.
   */
  const shownRef = useRef<readonly PostRow[]>(rows);
  const shownRows = useMemo(() => {
    const id = editing?.entryId;
    const e = id ? entryOf(id) : undefined;
    if (!id || !e || rows.some((r) => r.id === id)) return rows;
    const was = shownRef.current.findIndex((r) => r.id === id);
    if (was < 0) return rows;
    const at = Math.min(was, rows.length);
    return [...rows.slice(0, at), { ...shownRef.current[was], title: e.title, draft: e.draft !== false }, ...rows.slice(at)];
  }, [rows, editing?.entryId, collection]);
  shownRef.current = shownRows;
  /** Each row's place in the find's and filter's rows, the list's own (a row kept while changed has the next one's). */
  const listAt = useMemo(() => new Map(rows.map((r, i) => [r.id, i])), [rows]);
  const ids = useMemo(() => shownRows.map((r) => r.id), [shownRows]);
  /** The rows as shown now, for what runs after a save has landed and the table has drawn again. */
  const idsRef = useRef(ids);
  idsRef.current = ids;
  // The row it was on gone (a find, a filter, a delete): the one now in its place, or the headings.
  const activeRow = active.row === HEAD || ids.includes(active.row) ? active.row : (ids[0] ?? HEAD);
  const activeCol = Math.min(active.col, grid.length - 1);
  // A cell being changed whose entry has gone (deleted) is let go of: nothing is written to another. So is one no longer
  // this author's to change (a live session paused, the collection synced, the entry published), said when it held a change.
  // So is one whose field became another kind meanwhile (text made a yes/no): what was typed is never saved as that.
  useEffect(() => {
    const col = editing ? (columns.find((c) => c.key === editing.column) ?? null) : null;
    if (!editing) return;
    const same = !!col && writtenAs(col) === writtenAs({ kind: col.kind, editor: editing.editor, label: editing.label });
    if (canEdit(editing.entryId, col) && same) return;
    if (!editing.busy && unsaved(editing)) lost(editing, col && !same ? KIND_CHANGED : undefined);
    setEditing(null);
  });

  const canEdit = (id: string, col: EntryColumn | null) => {
    const e = entryOf(id);
    return !!col && !!e && cellEditable(access, col, e);
  };

  /**
   * Whether the title is pinned beside the way in: while the sheet leaves room beside them for a column to show (a
   * narrow window, a large zoom), else it scrolls with the rest, so every column can still be scrolled to (#5723). Said
   * to the sheet (`loose`), whose scroll padding keeps cells clear of what is pinned.
   */
  const [pinTitle, setPinTitle] = useState(true);
  useLayoutEffect(() => {
    // The sheet the table is put in: its scroller, whose ref is not yet set while the table's effects first run.
    const box = scroller.current ?? tableRef.current?.parentElement;
    if (!box) return;
    const fit = () => {
      const pin = !box.clientWidth || box.clientWidth >= PINNED + ROOM;
      box.classList.toggle('loose', !pin);
      setPinTitle(pin);
    };
    fit();
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    watch?.observe(box);
    return () => {
      watch?.disconnect();
      box.classList.remove('loose');
    };
  }, []);
  // The title pinned or let go of under the cell with focus (an editor open in it, too): that cell kept in view, from its
  // start.
  /**
   * A press in the table, until the task it is in ends: the focus it gives (a mouse's, a tap's synthesized press) is
   * the press's, never scrolled from under it. Nothing is left set past it, however the press ends.
   */
  const pressing = useRef(false);
  const press = () => {
    pressing.current = true;
    setTimeout(() => (pressing.current = false));
  };
  // A cell's editor opening (Enter, F2, typing, a double-click): its cell clear of the pinned title, from its start, once.
  useLayoutEffect(() => {
    if (!editing) return;
    const el = tableRef.current?.querySelector<HTMLElement>(`tr[data-entry="${CSS.escape(editing.entryId)}"] > .editing [data-editor]`);
    if (el) across(el);
  }, [editing?.token]);
  const pinnedOnce = useRef(pinTitle);
  useLayoutEffect(() => {
    if (pinnedOnce.current === pinTitle) return;
    pinnedOnce.current = pinTitle;
    const at = document.activeElement;
    if (at instanceof HTMLElement && tableRef.current?.contains(at)) across(at);
  }, [pinTitle]);

  /** The element keyboard focus goes to for a cell: its control when it holds one, else the cell. */
  const cellAt = (row: string, col: number): HTMLElement | null => {
    const table = tableRef.current;
    if (!table) return null;
    const tr = row === HEAD ? table.querySelector<HTMLElement>('thead tr') : (rowsApi.current?.reveal(row) ?? null);
    const cell = tr?.querySelector<HTMLElement>(`:scope > [data-col="${col}"]`);
    return cell?.querySelector<HTMLElement>('[data-cell-control]') ?? cell ?? null;
  };
  /**
   * Scroll the sheet across, and only across, so a cell shows beside the way in and the title pinned at its start
   * (#5723): from its start when it is wider than the room beside them (a narrow sheet). With `partly`, such a wide cell
   * some of which shows is left where it is (scrolled across on purpose to read the rest). A pinned cell is always in view.
   */
  const across = (el: HTMLElement, partly = false) => {
    const box = scroller.current;
    const td = el.closest<HTMLElement>('[data-col]');
    const pins = td?.closest('tr')?.querySelectorAll<HTMLElement>(':scope > .entry-table-pin');
    const pinned = pins?.[pins.length - 1];
    if (!box || !td || !pinned || td.classList.contains('entry-table-pin')) return;
    const cell = td.getBoundingClientRect();
    const pin = pinned.getBoundingClientRect();
    const r = box.getBoundingClientRect();
    // Not laid out (a row put away): nothing to measure.
    if (!cell.width || !pin.width || !r.width) return;
    const rtl = getComputedStyle(box).direction === 'rtl';
    // The room beside the pins: from their inner edge to the sheet's other inner edge.
    const start = rtl ? pin.left : pin.right;
    // Inside its borders and scrollbar (clientLeft takes in a scrollbar on the left, as RTL puts it).
    const inner = r.left + box.clientLeft;
    const end = rtl ? inner : inner + box.clientWidth;
    const lead = rtl ? start - cell.right : cell.left - start;
    const trail = rtl ? cell.left - end : end - cell.right;
    // Wider than the room beside the pins and some of it showing: scrolled across on purpose, to read the rest.
    const room = rtl ? start - end : end - start;
    if (partly && cell.width > room && lead > 1 - cell.width && trail > 1 - cell.width) return;
    // How far the cell moves away from the pins: back out from under them, else on until its end shows, never past its start.
    const by = lead < -0.5 ? -lead : trail < -0.5 ? -Math.min(-trail, lead) : 0;
    // Away from the pins is rightward in LTR (scrollLeft falls) and leftward in RTL (it rises toward 0).
    if (by) box.scrollLeft += rtl ? by : -by;
  };
  const focusCell = (row: string, col: number) => {
    setActive({ row, col });
    const el = cellAt(row, col);
    if (!el) return;
    // Scrolled to here, not by focus, which knows nothing of the pinned columns: its row down, the sheet across.
    el.focus({ preventScroll: true });
    const box = scroller.current;
    const was = box?.scrollLeft ?? 0;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (box && (col === OPEN || (col === TITLE && pinTitle))) box.scrollLeft = was;
    across(el);
  };
  useImperativeHandle(api, () => ({
    cell: (entryId) => (setActive({ row: entryId, col: activeCol }), cellAt(entryId, activeCol)),
    row: (entryId) => rowsApi.current?.reveal(entryId) ?? null,
    show: (entryId) => {
      const el = cellAt(entryId, activeCol);
      if (el) across(el, true);
    }
  }));

  /**
   * Save a cell: planned against the project as it is now, asked about first when it publishes a draft dated after
   * today (as Publish does), and sent as one change; planned again once if the project moved on meanwhile. Refused when
   * the cell changed since `expected` (another's change is never written over unseen), and never sent once `wanted`
   * says the edit was put back meanwhile. `reason` is said beside the cell, its value kept; `conflict` is what the cell
   * holds now; `done` when it was saved or needed no change.
   */
  const save = (
    entryId: string,
    column: string,
    input: string | boolean,
    expected?: { value: unknown },
    wanted: () => boolean = () => true
  ) => {
    // Followed as one change, its waits and second try too, so saving the project and leaving it wait for all of it:
    // all but a question being asked, which the author answers (leaving does not wait on it).
    let release = () => {};
    const follow = () => {
      const d = new Promise<void>((r) => (release = r));
      trackApply(
        d.then(() => ({ ok: true })),
        false
      );
    };
    follow();
    // The question held open as a draft of its own while it waits, so leaving asks first, the table gone or not.
    const asking = `${draftKey}:asking`;
    const ask = async (q: Parameters<typeof confirmDialog>[0]) => {
      release();
      markDraft(asking, true, 'A question about publishing is waiting for your answer.');
      try {
        return await confirmDialog(q);
      } finally {
        markDraft(asking, false);
        follow();
      }
    };
    // Its words readable until it ends, the table there or not, so a live session ending meanwhile offers them back to
    // copy: read as the open cell is (the same key and label), so they are offered once.
    const unsent =
      typeof input === 'string' && input.trim()
        ? registerUnsent(() => ({
            key: unsentKey(entryId, column),
            label: latest.current.labelOf(entryId, column),
            text: input,
            uncertain: true
          }))
        : () => {};
    const at = savingKey(collectionId, entryId, column);
    SAVING.add(at);
    // Publishing refused for any reason is tried again only by the author choosing to (never a blur or a project save),
    // so it is asked about again as it is then.
    const publishing = column === 'status' && input === 'published';
    const p = trySave(entryId, column, input, expected, wanted, ask).then((r) => {
      // The cell now holds what the author gave it: a notice that an earlier change to it wasn't saved no longer holds.
      if (r.done) retireLost(at);
      return publishing && !r.done && r.reason ? { ...r, ask: true } : r;
    });
    void p
      .finally(() => {
        SAVING.delete(at);
        release();
        unsent();
      })
      .catch(() => {});
    return p;
  };
  const trySave = async (
    entryId: string,
    column: string,
    input: string | boolean,
    expected: { value: unknown } | undefined,
    wanted: () => boolean,
    ask: typeof confirmDialog
  ): Promise<{ done: boolean; reason?: string; conflict?: { now: unknown }; gone?: boolean; ask?: boolean }> => {
    // A draft dated after today is asked about, as Publish asks, whichever try finds it so; asking is no try.
    let asked: string | null = null;
    let askedAt = -1;
    // The kind of field it was typed for, as the first try finds it: a later try finding another never writes it as that.
    let kind: string | null | undefined;
    for (let tries = 0; tries < 2;) {
      // Gone with the table, a save still goes on (the author left the cell to save it); put back, it stops.
      if (!wanted()) return { done: false };
      const s = getState().snapshot;
      // The project closed or changed meanwhile (a live session ended): not saved, and said so.
      if (!s || s.workspaceKey !== opening) return { done: false, reason: NOT_SAVED };
      const into = Object.hasOwn(s.state.collections, collectionId) ? s.state.collections[collectionId] : undefined;
      const found = into ? entryColumns(into).find((c) => c.key === column) : undefined;
      const now = into ? (found ? writtenAs(found) : null) : undefined;
      if (kind === undefined) kind = now;
      else if (now !== undefined && now !== kind) return { done: false, gone: true, reason: KIND_CHANGED };
      const plan = cellPlan(s.state, collectionId, entryId, column, input, expected);
      if (!plan.ok) {
        // The entry or its column gone (deleted, synced): `gone`, its words said with a copy by whoever let them go.
        return { done: false, reason: plan.reason, conflict: plan.conflict, gone: plan.gone };
      }
      if (!plan.ops.length) return { done: true };
      if (column === 'status' && input === 'published') {
        // What the entry editor's Publish reviews first (#3032): a date ahead, and pictures with no alt text and the like.
        const from = s.state.collections[collectionId];
        const e = from?.entries[entryId];
        const q = from && e ? publishReview(s.state, from, e, noun, language, todayDate(), boundSite(getState())) : null;
        if (q && asked === null) {
          asked = q.subject ?? '';
          askedAt = s.revision;
          if ((await ask(q)) !== true) return { done: false };
          continue;
        }
        // Published only as it was when asked, as the entry editor's Publish does (#3032): changed since, asked again.
        if (asked !== null && s.revision !== askedAt && (q?.subject ?? '') === asked)
          return {
            done: false,
            ask: true,
            reason: `The project changed meanwhile, so the ${noun} stays a draft. Press Enter on it to check it again as it is now.`
          };
        // Dated otherwise since it was asked about: asked again rather than published on an old answer.
        if (asked !== null && (q?.subject ?? '') !== asked)
          return {
            done: false,
            ask: true,
            reason: `The ${noun}’s date changed meanwhile, so it stays a draft. Press Enter on it to check it again.`
          };
      }
      tries++;
      const r = await commitOps(plan.ops, plan.label, undefined, s.revision, { replanStale: true });
      // Refused by the project (said in its own words, in a toast): the value stays to try again. Unless it landed all the
      // same (written, with what follows from it failing): the cell holds it, so nothing is left to save.
      if (!r) {
        const now = getState().snapshot;
        const again = now?.workspaceKey === opening ? cellPlan(now.state, collectionId, entryId, column, input) : null;
        return again?.ok && !again.ops.length ? { done: true } : { done: false, reason: NOT_SAVED };
      }
      if (r.ok) return { done: true };
      // The renderer's copy of the project may trail the one that refused: planned again once it has moved on.
      for (let wait = 0; wait < 20 && getState().snapshot?.revision === s.revision; wait++)
        await new Promise((res) => setTimeout(res, 100));
    }
    return { done: false, reason: NOT_SAVED };
  };

  const startEdit = (entryId: string, col: number, seed?: string) => {
    const c = grid[col];
    if (!c || !canEdit(entryId, c) || SAVING.has(savingKey(collectionId, entryId, c.key))) return;
    const e = entryOf(entryId)!;
    const from = cellStored(collection, e, c);
    // A choice opens on what it shows (its default when the entry has none); anything else on what the entry holds,
    // so a field left to its default opens empty, with the default as its placeholder.
    const v = c.editor === 'select' || c.editor === 'status' ? cellValue(collection, e, c) : from;
    const initial = v === undefined || v === null || typeof v === 'object' ? '' : String(v);
    // Another cell still holding a value it couldn't save (left for somewhere that takes no focus) is let go of, and said.
    const prev = editingRef.current;
    if (prev && !prev.busy && unsaved(prev)) lost(prev, prev.error);
    setActive({ row: entryId, col });
    setEditing({
      entryId,
      column: c.key,
      value: seed ?? initial,
      initial,
      from,
      token: ++tokens.current,
      label: c.label,
      editor: c.editor,
      title: e.title
    });
  };

  /** Where focus goes after a cell is saved, worked out before it is: the row after it now, whatever the save moves. */
  const after = (entryId: string, col: number, move: 'down' | 'right' | 'left' | 'stay') => {
    if (move === 'stay') return { row: entryId, col };
    if (move === 'right') return { row: entryId, col: Math.min(grid.length - 1, col + 1) };
    if (move === 'left') return { row: entryId, col: Math.max(OPEN, col - 1) };
    const i = ids.indexOf(entryId);
    return { row: ids[Math.min(ids.length - 1, i + 1)] ?? entryId, col };
  };

  /** Focus on a cell after a save, or on what took its row's place when that row has gone meanwhile. */
  const land = (row: string, col: number, fallback: string) => {
    const now = new Set(idsRef.current);
    // The row asked for, else the one saved; both gone, the nearest still shown after it in the order it had, else before.
    const was = ids.indexOf(row);
    const at = now.has(row)
      ? row
      : now.has(fallback)
        ? fallback
        : (ids.slice(was + 1).find((id) => now.has(id)) ?? [...ids.slice(0, Math.max(0, was))].reverse().find((id) => now.has(id)));
    if (at) focusCell(at, col);
  };

  /**
   * Save the cell being changed, then move on: on Enter down, on Tab across. A blur saves it where it is and leaves focus
   * wherever it went. Left as it opened, nothing is sent.
   */
  /** This drawing's words, for what outlives it (its unmount, a save still on its way), which only the first drawing sees. */
  /** What a cell's change is for, as the session's offer to copy names it: "Edit Role of Member 3". */
  const labelOf = (entryId: string, column: string) => {
    const title = entryOf(entryId)?.title;
    return `Edit ${columns.find((c) => c.key === column)?.label ?? 'a cell'}${title ? ` of ${title}` : ''}`;
  };
  const latest = useRef({ lost, labelOf });
  latest.current = { lost, labelOf };
  // A live session the host ends reads what the cell holds unsaved, to offer it back to copy, as any field's text.
  useEffect(
    () =>
      registerUnsent(() => {
        const ed = editingRef.current;
        if (!ed || !unsaved(ed)) return null;
        const label = latest.current.labelOf(ed.entryId, ed.column);
        return { key: unsentKey(ed.entryId, ed.column), label, text: ed.value, ...(ed.busy ? { uncertain: true } : {}) };
      }),
    [draftKey]
  );

  const commit = async (move: 'down' | 'right' | 'left' | 'stay' | 'none') => {
    const ed = editingRef.current;
    if (!ed || ed.busy) return;
    const away = move === 'none';
    // Left after being told it changed meanwhile: the other change is kept, never saved over by a blur.
    if (away && ed.conflicted) return putAside(ed, ed.error);
    const col = grid.findIndex((c) => c?.key === ed.column);
    const to = away ? null : after(ed.entryId, col, move);
    // Told it changed meanwhile, the value saved again is the author's choice over that, even the one it first held.
    const unchanged = !unsaved(ed);
    if (!unchanged) {
      setEditing({ ...ed, busy: true, error: undefined });
      const r = await save(ed.entryId, ed.column, inputOf(ed), { value: ed.from }, () => !putBack.current.has(ed.token));
      // Its editor gone meanwhile (another cell taken up, the table closed): a refusal is said, as nowhere keeps it.
      if (!live.current || editingRef.current?.token !== ed.token) return void (r.reason && lost(ed, r.reason));
      // Its entry gone meanwhile: nowhere to keep it, so it is let go of with a copy.
      if (r.gone) {
        setEditing(null);
        return lost(ed, r.reason);
      }
      if (r.reason) {
        // Refused, its value kept to correct; changed meanwhile, saving again (Enter, Tab) replaces what it holds now. Left
        // for somewhere else while it was saving, it is put aside as a blur would (not for a question asked meanwhile, or
        // focus on its way back from one).
        const at = document.activeElement;
        const gone = away || (!!at && at !== document.body && !at.closest('[data-editor], [role="dialog"], [role="alertdialog"]'));
        const kept = {
          ...ed,
          busy: false,
          error: r.reason,
          from: r.conflict ? r.conflict.now : ed.from,
          // Changed meanwhile, or a publish asked about that changed since: only the author saving it again (and asked
          // again) sends it, never a blur or a project save.
          conflicted: !!r.conflict || !!r.ask || ed.conflicted
        };
        return gone ? putAside(kept, r.reason) : setEditing(kept);
      }
    }
    // Focus moves on only from a key pressed in the editor, and only while it is still there: never after a blur, or once
    // the author has gone on to another cell while it saved.
    const at = document.activeElement;
    const stayed = !at || at === document.body || !!at.closest('[data-editor]');
    setEditing(null);
    if (!to || !stayed) return;
    requestAnimationFrame(() => {
      // The editor gone leaves focus on the page: anywhere else, the author put it there meanwhile.
      const now = document.activeElement;
      if (now && now !== document.body && !now.closest('[data-editor]')) return;
      land(to.row, to.col, ed.entryId);
    });
  };
  /** Saving the project or leaving it saves the cell being changed, as leaving it would: a choice has no blur to do it. */
  const flush = () => {
    const ed = editingRef.current;
    const had = !!document.activeElement?.closest('[data-editor]');
    // Saved where it is; the keyboard back on its cell if the editor had it, as Enter would leave it.
    void commit('none').then(() => {
      if (!ed || !had) return;
      // Once the page has drawn the editor away, which leaves focus on the page (a few frames at most).
      const after = (frames: number) =>
        requestAnimationFrame(() => {
          const now = document.activeElement;
          if (!live.current || editingRef.current) return;
          if (now?.closest('[data-editor]') && frames < 10) return after(frames + 1);
          if (now && now !== document.body) return;
          land(
            ed.entryId,
            grid.findIndex((c) => c?.key === ed.column),
            ed.entryId
          );
        });
      after(0);
    });
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => registerFlush(() => flushRef.current()), []);
  /**
   * A cell left with a value it could not save keeps it, as any field keeps text it refused (lib/pending retainRefused):
   * open with its reason, an unsaved draft the toolbar, Save and leaving the project say and return to, until the author
   * saves it or puts it back. Never saved over another's change by leaving it.
   */
  const putAside = (ed: Editing, reason = NOT_SAVED) => {
    setEditing({ ...ed, busy: false, error: reason });
    const field = {
      // Its row's open editor, wherever its column is now (the columns may have moved since), else the row.
      focus: () => {
        const tr = rowsApi.current?.reveal(ed.entryId);
        const el = tr?.querySelector<HTMLElement>('[data-editor]') ?? tr?.querySelector<HTMLElement>('[data-col]');
        el?.focus();
        // Clear of the pinned title, as an editor opening is.
        if (el) across(el);
      },
      get isConnected() {
        return live.current && editingRef.current?.token === ed.token;
      }
    };
    // Said to a save or leave of the project running now; kept for one started later, which returns here.
    if (isSettling()) reportRefused(reason, draftKey, field);
    retainRefused(draftKey, reason, field);
  };
  const cancel = () => {
    const ed = editingRef.current;
    if (!ed) return;
    putBack.current.add(ed.token);
    setEditing(null);
    const col = grid.findIndex((c) => c?.key === ed.column);
    requestAnimationFrame(() => land(ed.entryId, col, ed.entryId));
  };

  /** A yes/no is changed at once: Space, Enter or a click on its box. */
  const toggle = (entryId: string, col: number) => {
    const c = grid[col];
    const e = entryOf(entryId);
    if (!c || !e || !canEdit(entryId, c)) return;
    void save(entryId, c.key, cellValue(collection, e, c) !== true, { value: cellStored(collection, e, c) }).then((r) => {
      if (!r.reason) return;
      const said = r.conflict ? `${c.label} changed meanwhile, so it was left as it is.` : r.reason;
      toast(said, 'error');
      // Saving the project or leaving it meanwhile: it hears so, rather than saying all is saved.
      if (isSettling()) reportRefused(said);
    });
  };

  /** Keys over the grid's cells (not a cell being changed, whose editor has them). */
  const onKey = (e: ReactKeyboardEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest('[data-editor]') || isImeComposing(e)) return;
    const cell = (e.target as HTMLElement).closest<HTMLElement>('[data-col]');
    if (!cell) return;
    const col = Number(cell.dataset.col);
    const row = cell.closest<HTMLElement>('tr')?.dataset.entry ?? HEAD;
    const i = row === HEAD ? -1 : ids.indexOf(row);
    // A key held down that changes or opens something does so once; only moving repeats.
    if (e.repeat && (e.key === 'Enter' || e.key === ' ' || e.key === 'F2')) return e.preventDefault();
    const mod = e.metaKey || e.ctrlKey;
    const plain = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
    const go = (r: string, c: number) => (e.preventDefault(), focusCell(r, c));
    switch (e.key) {
      case 'ArrowDown':
        if (!plain) return;
        if (i < ids.length - 1) go(ids[i + 1], col);
        else e.preventDefault();
        return;
      case 'ArrowUp':
        if (!plain) return;
        if (row === HEAD) return (e.preventDefault(), onUp());
        return go(i === 0 ? HEAD : ids[i - 1], col);
      case 'ArrowRight':
        if (!plain) return;
        if (col < grid.length - 1) go(row, col + 1);
        else e.preventDefault();
        return;
      case 'ArrowLeft':
        if (!plain) return;
        if (col > OPEN) go(row, col - 1);
        else e.preventDefault();
        return;
      case 'Home':
        if (e.altKey || e.shiftKey) return;
        return mod ? go(ids[0] ?? HEAD, col) : go(row, OPEN);
      case 'End':
        if (e.altKey || e.shiftKey) return;
        return mod ? go(ids[ids.length - 1] ?? HEAD, col) : go(row, grid.length - 1);
      case 'Escape':
        if (onEscape()) (e.preventDefault(), e.stopPropagation());
        return;
    }
    if (row === HEAD || col === OPEN) return;
    const c = grid[col]!;
    const editable = canEdit(row, c);
    if (e.key === 'Enter' || e.key === 'F2') {
      if (!plain) return;
      e.preventDefault();
      if (!editable) return void (e.key === 'Enter' && onOpen(row));
      if (c.editor === 'boolean') return toggle(row, col);
      return startEdit(row, col);
    }
    if (!editable) return;
    if (e.key === ' ' && c.editor === 'boolean') return (e.preventDefault(), toggle(row, col));
    // Typing over a cell starts changing it with what is typed, as a spreadsheet does.
    if (
      e.key.length === 1 &&
      e.key !== ' ' &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      (c.editor === 'text' || c.editor === 'multiline' || c.editor === 'number' || c.editor === 'date' || c.editor === 'datetime')
    ) {
      e.preventDefault();
      startEdit(row, col, e.key);
    }
  };

  /** The editor of the cell being changed: its control, keys and what it says when a value is refused. */
  const editor = (r: PostRow, c: EntryColumn, ed: Editing) => {
    const errorId = `entry-cell-error-${r.id}-${c.key}`;
    const common = {
      'data-editor': '',
      'aria-label': `${c.label} of ${r.title}`,
      'aria-invalid': ed.error ? true : undefined,
      'aria-describedby': ed.error ? errorId : undefined,
      // Kept focused while it saves, so a refusal finds the caret where it was.
      'aria-busy': ed.busy || undefined,
      autoFocus: true,
      onBlur: (e: React.FocusEvent) => {
        if (e.relatedTarget && (e.currentTarget.closest('td')?.contains(e.relatedTarget as Node) ?? false)) return;
        if (editingRef.current?.token === ed.token && !editingRef.current.busy) void commit('none');
      }
    };
    const set = (value: string) => {
      const now = editingRef.current;
      if (now && now.token === ed.token) setEditing({ ...now, value, error: undefined });
    };
    const keys = (e: ReactKeyboardEvent<HTMLElement>) => {
      if (isImeComposing(e)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        // Already on its way, it is not put back here (Undo takes it back once it lands); a key held down puts nothing back.
        if (editingRef.current?.busy || e.repeat) return;
        return cancel();
      }
      if (e.key === 'Enter' && !(c.editor === 'multiline' && e.shiftKey) && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        // A key held down saves once: its repeats never save again over a change just reported.
        if (e.repeat) return;
        return void commit(e.shiftKey ? 'stay' : 'down');
      }
      if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        if (e.repeat) return;
        return void commit(e.shiftKey ? 'left' : 'right');
      }
    };
    const control =
      c.editor === 'select' || c.editor === 'status' ? (
        <select
          {...common}
          className="select entry-cell-input"
          value={ed.value}
          onChange={(e) => {
            // Chosen, it is saved as typing is, with Enter, Tab or leaving it: an arrow key over a closed choice never
            // saves (publishes) by itself.
            if (!ed.busy) set(e.target.value);
          }}
          onKeyDown={keys}
        >
          {(c.editor === 'status' ? statusChoices(entryOf(r.id) ?? r, language) : (c.options ?? [])).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : c.editor === 'multiline' ? (
        <textarea
          {...common}
          className="input entry-cell-input"
          rows={3}
          readOnly={ed.busy}
          value={ed.value}
          onChange={(e) => set(e.target.value)}
          onKeyDown={keys}
        />
      ) : (
        <input
          {...common}
          className="input entry-cell-input"
          type="text"
          readOnly={ed.busy}
          inputMode={c.editor === 'number' ? 'decimal' : undefined}
          placeholder={
            c.editor === 'date'
              ? 'YYYY-MM-DD'
              : c.editor === 'datetime'
                ? 'YYYY-MM-DD HH:MM'
                : ed.from === undefined && (typeof c.schema?.default === 'string' || typeof c.schema?.default === 'number')
                  ? String(c.schema.default)
                  : undefined
          }
          spellCheck={c.editor === 'text'}
          value={ed.value}
          onChange={(e) => set(e.target.value)}
          onKeyDown={keys}
          onFocus={(e) => {
            // A value typed over starts after what was typed; one opened with Enter is all chosen, to replace or keep.
            const el = e.currentTarget;
            if (el.value.length === 1) el.setSelectionRange(1, 1);
            else el.select();
          }}
        />
      );
    return (
      <>
        {control}
        {ed.error && (
          <span id={errorId} className="entry-cell-error" role="alert">
            {ed.error}
          </span>
        )}
      </>
    );
  };

  const shown = (r: PostRow, c: EntryColumn) => {
    const e = entryOf(r.id);
    if (!e) return null;
    if (c.kind === 'title')
      // A draft says so beside its title, which stays in view as the Status column scrolls away (#5723).
      return (
        <>
          {r.missingPicture && <span className="badge amber entry-cell-flag">{MISSING_PICTURE}</span>}
          {/* For the eye: Status says it to a screen reader, as the row is read across. */}
          {e.draft !== false && (
            <span className="badge entry-table-draft" aria-hidden="true">
              Draft
            </span>
          )}
          <Marked text={r.title} words={words} />
        </>
      );
    if (c.kind === 'status')
      // Draft is the neutral badge the sidebar draws: a status, not a warning. Out of drafts is Ready, as the picker
      // and the posts filter say it: on the website is only what the post bar's status can confirm.
      return e.draft !== false ? (
        <span className="badge">Draft</span>
      ) : r.scheduled ? (
        // Out of drafts, but left out of the website until its time (#5504), said with it (#6009).
        <>
          <span className="badge">Scheduled</span>{' '}
          {instantMs(e.publishAt) !== undefined && (
            <time className="entry-cell-quiet" dateTime={e.publishAt}>
              {formatScheduledTime(e.publishAt, language, true)}
            </time>
          )}
        </>
      ) : (
        <span className="entry-cell-quiet">Ready</span>
      );
    if (c.editor === 'boolean') {
      const on = cellValue(collection, e, c) === true;
      // The box is drawn for the eye; the cell says Yes or No to a screen reader, as it changes with Space.
      return (
        <>
          <input
            type="checkbox"
            tabIndex={-1}
            className="entry-cell-check"
            aria-hidden="true"
            checked={on}
            disabled={!canEdit(r.id, c)}
            onChange={() => toggle(r.id, grid.indexOf(c))}
          />
          <span className="sr-only">{on ? 'Yes' : 'No'}</span>
        </>
      );
    }
    return cellText(state, collection, e, c);
  };

  const drawRow = ({ r, i }: RowShape) => {
    const ed = editing && editing.entryId === r.id ? editing : null;
    const focusAt = (col: number) => (r.id === activeRow && col === activeCol ? 0 : -1);
    return (
      <tr
        key={r.id}
        data-row={r.id}
        data-entry={r.id}
        aria-rowindex={i + 2}
        // The row of the cell worked on is marked across the sheet, its pinned title too, so the cell has its entry beside it.
        className={`entry-table-row${r.draft ? ' draft' : ''}${r.id === activeRow ? ' current' : ''}`}
        onFocus={(e) => {
          const col = Number((e.target as HTMLElement).closest<HTMLElement>('[data-col]')?.dataset.col ?? OPEN);
          // Focus not from a press (Tab, the find's Down, an editor opening): its cell clear of the pinned title. A press
          // (a mouse, a tap) lands on what shows: scrolled from under it, a click would miss or a caret go astray.
          if (!pressing.current) across(e.target as HTMLElement);
          setActive({ row: r.id, col });
          onFocusRow(r.id, listAt.get(r.id) ?? Math.min(i, rows.length - 1), grid[col]?.key ?? null);
        }}
      >
        <td data-col={OPEN} className="entry-table-open entry-table-pin">
          <button
            type="button"
            className="icon-btn sm"
            data-cell-control=""
            tabIndex={focusAt(OPEN)}
            aria-label={`Open ${r.title}`}
            onClick={() => onOpen(r.id)}
          >
            <ChevronRight aria-hidden="true" />
          </button>
        </td>
        {columns.map((c, k) => {
          const col = k + 1;
          const editingHere = ed?.column === c.key ? ed : null;
          const editable = canEdit(r.id, c);
          return (
            <td
              key={c.key}
              data-col={col}
              tabIndex={editingHere ? undefined : focusAt(col)}
              aria-readonly={editable ? undefined : true}
              className={`entry-table-cell${col === TITLE && pinTitle ? ' entry-table-pin' : ''}${c.numeric ? ' numeric' : ''}${editingHere ? ' editing' : ''}${editable ? ' editable' : ''}`}
              onDoubleClick={(e) => {
                if ((e.target as HTMLElement).closest('[data-editor]')) return;
                if (!editable) return onOpen(r.id);
                if (c.editor !== 'boolean') startEdit(r.id, col);
              }}
            >
              {editingHere ? (
                editor(r, c, editingHere)
              ) : (
                <>
                  <span className="entry-cell-text">{shown(r, c)}</span>
                  {/* Changed in place: said on hover and focus, as a field's pencil is (a yes/no's box is its own cue). */}
                  {editable && c.editor !== 'boolean' && <Pencil className="entry-cell-cue" aria-hidden="true" />}
                </>
              )}
            </td>
          );
        })}
      </tr>
    );
  };

  // A draft with its time ahead too: its Status choices say the time.
  const scheduling = Object.values(collection.entries).some(releaseAhead);
  const total = 44 + columns.reduce((n, c) => n + widthOf(c, scheduling), 0);
  const blocks: Array<RowBlock<RowShape>> = [
    {
      key: 'cols',
      node: (
        <colgroup>
          <col style={{ width: 44 }} />
          {/* The title's column takes what a wide window has spare (the table is at least as wide as its sheet), so titles
              are cut short only when the window is: the other columns keep their widths (#5910). */}
          {columns.map((c) => (
            <col key={c.key} style={c.kind === 'title' ? undefined : { width: widthOf(c, scheduling) }} />
          ))}
        </colgroup>
      )
    },
    {
      key: 'head',
      node: (
        <thead>
          <tr aria-rowindex={1}>
            <th
              data-col={OPEN}
              scope="col"
              className="entry-table-pin"
              tabIndex={activeRow === HEAD && activeCol === OPEN ? 0 : -1}
              onFocus={() => setActive({ row: HEAD, col: OPEN })}
            >
              <span className="sr-only">Open</span>
            </th>
            {columns.map((c, k) => {
              const on = sort?.column === c.key ? sort.dir : null;
              return (
                <th
                  key={c.key}
                  data-col={k + 1}
                  scope="col"
                  aria-sort={on === 'asc' ? 'ascending' : on === 'desc' ? 'descending' : undefined}
                  className={
                    [k + 1 === TITLE && pinTitle && 'entry-table-pin', c.numeric && 'numeric'].filter(Boolean).join(' ') || undefined
                  }
                >
                  <button
                    type="button"
                    className="entry-table-sort"
                    data-cell-control=""
                    tabIndex={activeRow === HEAD && activeCol === k + 1 ? 0 : -1}
                    onFocus={() => setActive({ row: HEAD, col: k + 1 })}
                    onClick={() => onSort(nextSort(sort, c.key))}
                  >
                    <span className="entry-table-sort-label">{c.label}</span>
                    {on === 'asc' ? <ArrowUp aria-hidden="true" /> : on === 'desc' ? <ArrowDown aria-hidden="true" /> : null}
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
      )
    },
    { key: 'rows', rows: shownRows.map((r, i) => ({ key: r.id, kind: 'row', r, i })), props: {} }
  ];

  // Back from an entry: its row's way in, in view.
  useLayoutEffect(() => {
    if (initial) rowsApi.current?.reveal(initial)?.scrollIntoView({ block: 'nearest' });
  }, []);

  return (
    <div
      ref={tableRef}
      className="entry-table-frame"
      onKeyDown={onKey}
      onMouseDownCapture={press}
      // A key pressed (Tab) ends a press at once: the focus it moves is the keyboard's.
      onKeyDownCapture={() => void (pressing.current = false)}
    >
      <WindowedRows
        table
        scroller={scroller}
        role="grid"
        className="entry-table"
        style={{ width: total, minWidth: '100%' }}
        aria-label={`${collection.settings.name}, a row for each ${noun}`}
        aria-rowcount={shownRows.length + 1}
        aria-colcount={grid.length}
        aria-readonly={access === 'none' ? true : undefined}
        keep={[activeRow === HEAD ? null : activeRow, editing?.entryId]}
        api={rowsApi}
        row={drawRow}
        blocks={blocks}
      />
    </div>
  );
}
